import { useEffect, useRef, useState } from "react";
import { AlertCircle, CheckCircle2, Columns3, ImagePlus, ScanText, Link2, Loader2, Pencil, Plus, Save, Sparkles, Trash2, X } from "lucide-react";
import {
  appendSheetRow,
  areDrivePhotosPublic,
  ensureFotosSubfolder,
  savePhotoToRow,
  readSheetRow,
  updateSheetRowCells,
  uploadPhotoToDrive,
} from "../lib/workspaceApi";
import { apiJsonHeaders } from "../lib/apiAuth";
import { OFFLINE_TOKEN, useOnline } from "../lib/offline";
import { usePendingWritesCount } from "../lib/pendingWrites";
import { aiFetch, useAiEnabled } from "../lib/aiProvider";
import { t } from "../lib/i18n";
import { buildImageFormula, cellUrl, driveFileId, driveImageUrl, imageSrc } from "../lib/driveImage";
import ImageLightbox from "./ImageLightbox";
import RowNavArrows from "./RowNavArrows";
import AiSuggestButton from "./AiSuggestButton";
import { useSuppliers } from "../lib/suppliers";
import { NAME_HEADER, suggestTargetFor, type SuggestInput } from "../lib/aiSuggest";
import { readTextFromImage } from "../lib/ocr";
import { IMAGE_ACCEPT, isImageFile, safeClientRasterMime, toUsableImage } from "../lib/heic";

interface RowEditorModalProps {
  token: string;
  spreadsheetId: string;
  tabTitle: string;
  headers: string[];
  /** Sheet row to edit (header = 1), or null to add a new row. */
  rowNumber: number | null;
  /** The row as shown in the table, used until the stored values arrive. */
  displayedRow: string[];
  /** Called after saving; an existing row stays open, a new row closes. */
  onSaved: () => void;
  onClose: () => void;
  onAuthExpired: () => void;
  /** Collection name (sheet file without the internal suffix), helps the image search. */
  collectionName?: string;
  /** MrSheetsCollector folder in Drive; uploaded photos go to its Fotos subfolder. */
  driveFolderId?: string;
  /** New row only: values to start with (one per header). */
  initialValues?: string[];
  /** New row only: columns to add, already filled. */
  initialNewColumns?: Array<{ name: string; value: string }>;
  /** Arrows to move to the previous/next row of the table (undefined at the ends). */
  onPrev?: () => void;
  onNext?: () => void;
}

const PHOTO_HEADER = /foto|imagen|image|photo|portada|cover|vista\s*previa|preview|miniatura/i;
const PHOTO_URL_HEADER = /foto\s*url|^url$|enlace|link/i;
const PREVIEW_HEADER = /vista\s*previa|preview|miniatura/i;

const DATE_HEADER = /fecha|date/i;
const PVP_HEADER = /\bp\.?v\.?p\b|precio\s*(de\s*)?venta/i;
/** "Fecha de última alta" is filled by the user, never automatically. */
const isAutoDate = (h: string) => DATE_HEADER.test(h) && !/[uú]ltim|last/i.test(h);
const OCR_HEADER = /ocr|texto\s*le[ií]do/i;

/** "2026-12-16 18:05", the format used when products are saved. */
function nowStamp(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

const TITLE_HEADER = /t[ií]tulo|title|nombre|name|producto|product|obra|serie/i;
const NUMBER_HEADER = /n[uú]mero|numero|^n[º°o.]?$|^#$|tomo|vol|issue|edici[oó]n/i;

/** Edits one Google Sheets row; only the cells you change are written. */
export default function RowEditorModal({
  token,
  spreadsheetId,
  tabTitle,
  headers,
  rowNumber,
  displayedRow,
  onSaved,
  onClose,
  onAuthExpired,
  collectionName,
  driveFolderId,
  initialValues,
  onPrev,
  onNext,
  initialNewColumns,
}: RowEditorModalProps) {
  const online = useOnline();
  const aiEnabled = useAiEnabled();
  const suppliers = useSuppliers();
  const [searchingCol, setSearchingCol] = useState<number | null>(null);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [uploadingCol, setUploadingCol] = useState<number | null>(null);
  /** Which photo button is working: copy from the URL or upload a file. */
  const [uploadMode, setUploadMode] = useState<"url" | "file">("url");
  const fileInputRef = useRef<HTMLInputElement>(null);
  const fileTargetCol = useRef<number | null>(null);
  /** Column the "Leer texto de la foto" button is filling. */
  const [ocrCol, setOcrCol] = useState<number | null>(null);
  const [ocrProgress, setOcrProgress] = useState(0);
  const ocrInputRef = useRef<HTMLInputElement>(null);
  /** Photo shown big (clicking a preview). */
  const [bigPhoto, setBigPhoto] = useState<{ src: string; href: string } | null>(null);
  /** Last photo uploaded in this editor, read again without downloading it. */
  const lastPhotoFile = useRef<File | null>(null);
  // Local copy of a just-chosen photo, shown while (and after) it uploads.
  const [localPreview, setLocalPreview] = useState<string | null>(null);
  const [photoQueued, setPhotoQueued] = useState(false);

  useEffect(
    () => () => {
      if (localPreview) URL.revokeObjectURL(localPreview);
    },
    [localPreview]
  );

  const urlCol = headers.findIndex((h) => PHOTO_URL_HEADER.test(h));
  const previewCol = headers.findIndex((h) => PREVIEW_HEADER.test(h));

  const setCell = (col: number, value: string) =>
    setValues((prev) => prev.map((old, i) => (i === col ? value : old)));

  /** Saves the photo in the Fotos folder in Drive and shows it with =IMAGE(...). */
  const savePhotoToDrive = async (col: number, file: File) => {
    if (!driveFolderId) return;
    setLocalPreview(URL.createObjectURL(file));
    lastPhotoFile.current = file;
    if ((!online || offlineSession) && rowNumber !== null) {
      // Without internet: it waits on this device and is uploaded (and put in
      // this cell) when the connection is back.
      await savePhotoToRow(token, driveFolderId, spreadsheetId, tabTitle, rowNumber, col, file);
      setPhotoQueued(true);
      return;
    }
    const fotos = await ensureFotosSubfolder(token, driveFolderId);
    const uploaded = await uploadPhotoToDrive(token, file, fotos.id);
    setCell(
      col,
      areDrivePhotosPublic()
        ? buildImageFormula(uploaded.directImageUrl)
        : uploaded.viewUrl
    );
  };

  const handlePhotoError = (err: unknown) => {
    if (err instanceof Error && err.name === "WorkspaceAuthError") {
      onAuthExpired();
      return;
    }
    setLocalPreview(null);
    setSearchError(err instanceof Error ? err.message : t("Error subiendo foto a Google Drive"));
  };

  /** "Subir foto": a photo from the device (camera or gallery on a phone). */
  const uploadPhotoFile = async (col: number, picked: File) => {
    if (!isImageFile(picked)) {
      setSearchError(t("Ese archivo no es una imagen."));
      return;
    }
    setUploadMode("file");
    setUploadingCol(col);
    setSearchError(null);
    try {
      const file = await toUsableImage(picked);
      const baseName = (imageQuery || "foto").replace(/[^\p{L}\p{N}]+/gu, "_").slice(0, 60);
      const ext = file.name.split(".").pop() || "jpg";
      await savePhotoToDrive(col, new File([file], `${baseName}.${ext}`, { type: file.type }));
    } catch (err) {
      handlePhotoError(err);
    } finally {
      setUploadingCol(null);
    }
  };

  /**
   * "Copiar URL a Drive": downloads the photo of "Foto URL", keeps a copy in
   * the Fotos folder in Drive and shows it in the cell with =IMAGE(...).
   */
  const copyPhotoToDrive = async (col: number, sourceUrl: string) => {
    if (!driveFolderId || !/^https?:\/\//i.test(sourceUrl)) return;
    setUploadMode("url");
    setUploadingCol(col);
    setSearchError(null);
    try {
      const res = await fetch("/api/fetch-image-url", {
        method: "POST",
        headers: apiJsonHeaders(),
        body: JSON.stringify({ url: sourceUrl }),
      });
      const data = (await res.json()) as {
        imageBase64?: string | null;
        mimeType?: string | null;
        error?: string;
      };
      if (!res.ok || !data.imageBase64) {
        throw new Error(data.error || t("No se pudo descargar una imagen de ese enlace."));
      }
      const mimeType = safeClientRasterMime(data.mimeType);
      const bytes = Uint8Array.from(atob(data.imageBase64), (c) => c.charCodeAt(0));
      const ext = mimeType.split("/")[1]?.replace("jpeg", "jpg") || "jpg";
      const baseName = (imageQuery || "foto").replace(/[^\p{L}\p{N}]+/gu, "_").slice(0, 60);
      await savePhotoToDrive(col, new File([bytes], `${baseName}.${ext}`, { type: mimeType }));
    } catch (err) {
      handlePhotoError(err);
    } finally {
      setUploadingCol(null);
    }
  };
  /** The row's photo as a file: the one just uploaded, or the one in its cells. */
  const rowPhotoFile = async (): Promise<File | null> => {
    if (lastPhotoFile.current) return lastPhotoFile.current;
    const photoCols = [
      previewCol,
      ...headers.map((h, i) => (PHOTO_HEADER.test(h) ? i : -1)),
      urlCol,
    ].filter((i) => i >= 0);
    const link = photoCols
      .map((i) => cellUrl(values[i] ?? ""))
      .find((u) => /^https?:\/\//i.test(u));
    if (!link) return null;
    const id = driveFileId(link);
    // The server downloads it (the browser can't read other sites' images).
    try {
      const res = await fetch("/api/fetch-image-url", {
        method: "POST",
        headers: apiJsonHeaders(),
        // Big enough for the barcode reader to see the bars.
        body: JSON.stringify({ url: id ? driveImageUrl(id, 2000) : link }),
      });
      const data = (await res.json()) as { imageBase64?: string | null; mimeType?: string | null };
      if (res.ok && data.imageBase64) {
        const type = safeClientRasterMime(data.mimeType);
        const bytes = Uint8Array.from(atob(data.imageBase64), (c) => c.charCodeAt(0));
        return new File([bytes], "foto", { type });
      }
    } catch {
      // try Drive below
    }
    if (id) {
      const res = await fetch(`https://www.googleapis.com/drive/v3/files/${id}?alt=media`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (res.status === 401) {
        onAuthExpired();
        return null;
      }
      if (res.ok) {
        const blob = await res.blob();
        return new File([blob], "foto", { type: safeClientRasterMime(blob.type) });
      }
    }
    throw new Error(t("No se pudo descargar la foto de la fila."));
  };

  /** Reads the text of a photo and puts it in the OCR column. */
  const readOcrFrom = async (col: number, file: File) => {
    setOcrCol(col);
    setOcrProgress(0);
    setSearchError(null);
    try {
      const result = await readTextFromImage(await toUsableImage(file), (p) => setOcrProgress(p));
      if (!result.text.trim()) {
        setSearchError(t("No se ha leído ningún texto en la foto."));
        return;
      }
      setCell(col, result.text.trim());
    } catch (err) {
      setSearchError(err instanceof Error ? err.message : t("No se pudo leer la foto."));
    } finally {
      setOcrCol(null);
    }
  };

  /** "Leer texto de la foto": uses the row's photo, or asks for one. */
  const readOcr = async (col: number) => {
    setOcrCol(col);
    setSearchError(null);
    let file: File | null = null;
    try {
      file = await rowPhotoFile();
    } catch (err) {
      setSearchError(err instanceof Error ? err.message : t("No se pudo leer la foto."));
    }
    if (!file) {
      setOcrCol(null);
      fileTargetCol.current = col;
      ocrInputRef.current?.click();
      return;
    }
    await readOcrFrom(col, file);
  };

  const width = headers.length;
  const pad = (row: string[]) =>
    Array.from({ length: width }, (_, i) => String(row[i] ?? ""));

  const isNew = rowNumber === null;
  const [original, setOriginal] = useState<string[] | null>(() =>
    isNew ? pad([]) : null
  );
  const [values, setValues] = useState<string[]>(() =>
    isNew
      ? headers.map((h, i) => initialValues?.[i] || (isAutoDate(h) ? nowStamp() : ""))
      : pad(displayedRow)
  );
  const [loading, setLoading] = useState(!isNew);
  /** The name column goes in the header, so it's clear which product is being edited. */
  const nameCol = headers.findIndex((h) => NAME_HEADER.test(h));
  /** Every field as it is in the form now, and the row's photo, for the suggestions. */
  const suggestInput = async (current: string): Promise<SuggestInput> => {
    const fields: Record<string, string> = {};
    headers.forEach((h, i) => {
      const v = (values[i] ?? "").trim();
      if (h.trim() && v) fields[h.trim()] = v;
    });
    let photo: Blob | null = null;
    try {
      photo = await rowPhotoFile();
    } catch {
      photo = null; // Without photo: only the fields.
    }
    return { fields, current, photo };
  };
  // Columns added from this window: they are created in the sheet on save.
  const [newColumns, setNewColumns] = useState<Array<{ name: string; value: string }>>(
    () => (isNew && initialNewColumns ? initialNewColumns : [])
  );
  const [saving, setSaving] = useState(false);
  /** "Guardado en el Sheet." after saving, until the next change. */
  const [savedOk, setSavedOk] = useState(false);
  const pendingWrites = usePendingWritesCount();
  const offlineSession = token === OFFLINE_TOKEN;
  const [error, setError] = useState<string | null>(null);

  // Load the stored row (with formulas), so untouched formulas are kept.
  useEffect(() => {
    if (rowNumber === null) return;
    let cancelled = false;
    readSheetRow(token, spreadsheetId, tabTitle, rowNumber)
      .then((row) => {
        if (cancelled) return;
        const stored = pad(row);
        setOriginal(stored);
        setValues(stored);
      })
      .catch((err) => {
        if (cancelled) return;
        if (err instanceof Error && err.name === "WorkspaceAuthError") {
          onAuthExpired();
          return;
        }
        setError(err instanceof Error ? err.message : t("No se pudo leer la fila {n}", { n: rowNumber }));
      })
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token, spreadsheetId, tabTitle, rowNumber]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !saving) onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose, saving]);

  // Product name for the image search: title + number columns.
  const titleCols = headers.map((h, i) => (TITLE_HEADER.test(h) ? i : -1)).filter((i) => i >= 0);
  const numberCols = headers.map((h, i) => (NUMBER_HEADER.test(h) ? i : -1)).filter((i) => i >= 0);
  const firstText = values.findIndex(
    (v, i) => v.trim() && !PHOTO_HEADER.test(headers[i] ?? "") && !/^(https?:|=)/i.test(v.trim())
  );
  const queryParts = [
    ...(titleCols.length ? titleCols : firstText >= 0 ? [firstText] : []),
    ...numberCols,
  ]
    .map((i) => values[i]?.trim())
    .filter(Boolean);
  const imageQuery = Array.from(new Set(queryParts)).join(" ");

  const findImageUrl = async (col: number) => {
    if (!imageQuery) return;
    setSearchingCol(col);
    setSearchError(null);
    try {
      const res = await aiFetch("/api/find-product-image", {
        body: JSON.stringify({ query: imageQuery, collectionName: collectionName || "" }),
      });
      const data = (await res.json()) as { sourceUrl?: string | null; error?: string };
      if (!res.ok) throw new Error(data.error || t("Error buscando la imagen."));
      if (!data.sourceUrl) {
        setSearchError(t("No se encontró ninguna imagen para «{name}».", { name: imageQuery }));
        return;
      }
      setCell(col, data.sourceUrl);
    } catch (err) {
      setSearchError(err instanceof Error ? err.message : t("Error buscando la imagen."));
    } finally {
      setSearchingCol(null);
    }
  };

  const changes: Record<number, string> = {};
  if (original) {
    values.forEach((v, i) => {
      if (v !== original[i]) changes[i] = v;
    });
  }
  const validNewColumns = newColumns.filter((c) => c.name.trim());
  const changedCount = Object.keys(changes).length + validNewColumns.length;

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!original || changedCount === 0) return;

    const existing = new Set(headers.map((h) => h.trim().toLowerCase()));
    const seen = new Set<string>();
    for (const c of validNewColumns) {
      const key = c.name.trim().toLowerCase();
      if (existing.has(key) || seen.has(key)) {
        setError(t("Ya existe una columna llamada «{name}».", { name: c.name.trim() }));
        return;
      }
      seen.add(key);
    }

    setSaving(true);
    setError(null);
    try {
      // 1. New columns: their titles go in the header row, after the last one.
      const newCells: Record<number, string> = {};
      const headerCells: Record<number, string> = {};
      validNewColumns.forEach((c, k) => {
        headerCells[width + k] = c.name.trim();
        if (c.value) newCells[width + k] = c.value;
      });
      if (validNewColumns.length > 0) {
        await updateSheetRowCells(token, spreadsheetId, tabTitle, 1, headerCells);
      }

      // 2. The row itself.
      if (rowNumber === null) {
        // A PVP like "11.00" is written as a number, not as text.
        const full: Array<string | number> = [...values, ...validNewColumns.map((c) => c.value)].map(
          (v, i) => (i < headers.length && PVP_HEADER.test(headers[i]) && /^\d+\.\d{1,2}$/.test(v.trim()) ? Number(v) : v)
        );
        await appendSheetRow(token, spreadsheetId, tabTitle, full);
      } else {
        await updateSheetRowCells(token, spreadsheetId, tabTitle, rowNumber, {
          ...changes,
          ...newCells,
        });
        // The window stays open: what's saved becomes the new starting point.
        setOriginal([...values]);
        setNewColumns([]);
        setSavedOk(true);
      }
      onSaved();
    } catch (err) {
      if (err instanceof Error && err.name === "WorkspaceAuthError") {
        onAuthExpired();
        return;
      }
      setError(
        err instanceof Error
          ? err.message
          : rowNumber === null
          ? t("No se pudo añadir la fila en Google Sheets")
          : t("No se pudo guardar la fila {n} en Google Sheets", { n: rowNumber })
      );
    } finally {
      setSaving(false);
    }
  };

  /** Moving to another row drops unsaved changes: ask first. */
  const guard = (go?: () => void) =>
    go &&
    (() => {
      if (saving) return;
      if (changedCount > 0 && !window.confirm(t("Tienes cambios sin guardar en esta fila. ¿Descartarlos y cambiar de fila?"))) return;
      go();
    });

  return (
    <div
      className="fixed inset-0 z-50 bg-stone-900/50 flex items-end sm:items-center justify-center p-0 sm:p-4"
      onClick={() => !saving && onClose()}
    >
      {!isNew && !bigPhoto && (onPrev || onNext) && <RowNavArrows onPrev={guard(onPrev)} onNext={guard(onNext)} />}
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="row-editor-title"
        onClick={(e) => e.stopPropagation()}
        className="bg-white border-t sm:border border-stone-200 rounded-t-3xl sm:rounded-xl w-full max-w-xl max-h-[92dvh] flex flex-col overflow-hidden shadow-lg"
      >
        {bigPhoto && (
          <ImageLightbox src={bigPhoto.src} href={bigPhoto.href} onClose={() => setBigPhoto(null)} />
        )}
        <input
          ref={ocrInputRef}
          type="file"
          accept={IMAGE_ACCEPT}
          className="hidden"
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = "";
            const col = fileTargetCol.current;
            if (file && col !== null) void readOcrFrom(col, file);
          }}
        />
        <input
          ref={fileInputRef}
          type="file"
          accept={IMAGE_ACCEPT}
          className="hidden"
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = ""; // the same photo can be chosen again
            const col = fileTargetCol.current;
            if (file && col !== null) void uploadPhotoFile(col, file);
          }}
        />
        <div className="px-5 py-3 border-b border-stone-200 flex items-start justify-between gap-2 shrink-0">
          <div className="min-w-0 flex-1">
          <h2
            id="row-editor-title"
            className={`flex items-center gap-2 min-w-0 ${
              nameCol >= 0
                ? "text-[11px] font-medium text-stone-500"
                : "text-base font-semibold text-stone-900 font-display"
            }`}
          >
            {isNew ? (
              <Plus className={`${nameCol >= 0 ? "w-3.5 h-3.5" : "w-4 h-4"} text-emerald-600 shrink-0`} />
            ) : (
              <Pencil className={`${nameCol >= 0 ? "w-3.5 h-3.5" : "w-4 h-4"} text-emerald-600 shrink-0`} />
            )}
            <span className="truncate">
              {rowNumber === null ? t("Nueva fila") : t("Editar fila {n}", { n: rowNumber })}
              <span className="font-normal text-stone-500"> · {tabTitle}</span>
            </span>
            {nameCol >= 0 && original !== null && (values[nameCol] ?? "") !== original[nameCol] && (
              <span className="text-[10px] font-semibold text-amber-700">{t("modificado")}</span>
            )}
          </h2>
          {nameCol >= 0 && (
            <div className="flex items-start gap-1 mt-0.5">
              <textarea
                id={`row-field-${nameCol}`}
                rows={1}
                value={values[nameCol] ?? ""}
                disabled={loading || saving}
                aria-label={headers[nameCol]}
                placeholder={headers[nameCol]}
                onChange={(e) =>
                  setValues((prev) => prev.map((old, i) => (i === nameCol ? e.target.value : old)))
                }
                onInput={(e) => {
                  const el = e.currentTarget;
                  el.style.height = "auto";
                  el.style.height = `${el.scrollHeight}px`;
                }}
                ref={(el) => {
                  if (el) {
                    el.style.height = "auto";
                    el.style.height = `${el.scrollHeight}px`;
                  }
                }}
                className="flex-1 min-w-0 -ml-1.5 px-1.5 py-1 text-base font-semibold leading-snug text-stone-900 font-display bg-transparent border border-transparent hover:border-stone-200 rounded-lg resize-none overflow-hidden focus:outline-none focus:border-stone-300 focus:ring-2 focus:ring-emerald-500/20 disabled:text-stone-500"
              />
              <AiSuggestButton
                target="name"
                disabled={loading || saving}
                getInput={() => suggestInput(values[nameCol] ?? "")}
                onResult={(text) =>
                  setValues((prev) => prev.map((old, i) => (i === nameCol ? text : old)))
                }
              />
            </div>
          )}
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={saving}
            aria-label={t("Cerrar")}
            className="min-w-[40px] min-h-[40px] flex items-center justify-center text-stone-500 hover:text-stone-900 rounded-lg hover:bg-stone-100 shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSave} className="flex flex-col min-h-0">
          <div className="p-5 overflow-y-auto space-y-3.5">
            {headers.map((header, idx) => {
              if (idx === nameCol) return null; // It's in the header.
              const label = header || t("Columna {n}", { n: idx + 1 });
              const value = values[idx] ?? "";
              const changed = original !== null && value !== original[idx];
              const long = value.length > 60 || value.includes("\n");
              const inputClass = `w-full px-3 py-2 text-base sm:text-sm border rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-500/30 focus:border-emerald-600 disabled:bg-stone-50 disabled:text-stone-500 ${
                changed ? "border-amber-400 bg-amber-50/40" : "border-stone-300"
              }`;
              const onChange = (v: string) =>
                setValues((prev) => prev.map((old, i) => (i === idx ? v : old)));
              const isPhoto = PHOTO_HEADER.test(header) || /^(=IMAGE\(|https?:\/\/)/i.test(value.trim());
              const isPreviewField = isPhoto && (idx === previewCol || PREVIEW_HEADER.test(header));
              const cellLink = isPhoto ? cellUrl(value) : "";
              const previewSrc =
                isPreviewField && localPreview
                  ? localPreview
                  : /^https?:\/\//i.test(cellLink)
                  ? imageSrc(cellLink)
                  : "";
              const searching = searchingCol === idx;
              // Where the preview copies the photo from: "Foto URL", or its own link.
              const copySource = cellUrl(
                isPreviewField && urlCol >= 0 && urlCol !== idx ? values[urlCol] ?? "" : value
              );
              const uploading = uploadingCol === idx;
              const busy = searchingCol !== null || uploadingCol !== null || ocrCol !== null;
              const isOcr = OCR_HEADER.test(header);
              const fieldId = `row-field-${idx}`;
              return (
                <div key={idx}>
                  <div className="flex items-center justify-between gap-2 mb-1 min-h-[20px]">
                    <label
                      htmlFor={fieldId}
                      className="flex items-center gap-1.5 text-xs font-medium text-stone-700"
                    >
                      {label}
                      {changed && (
                        <span className="text-[10px] font-semibold text-amber-700">
                          {t("modificado")}
                        </span>
                      )}
                    </label>
                      {!isPhoto && !isOcr && suggestTargetFor(header) && (
                        <AiSuggestButton
                          target={suggestTargetFor(header)!}
                          disabled={loading || saving || busy}
                          getInput={() => suggestInput(value)}
                          onResult={onChange}
                        />
                      )}
                    {isPhoto && !isPreviewField && (
                      <button
                        type="button"
                        onClick={() => void findImageUrl(idx)}
                        disabled={!aiEnabled || !online || !imageQuery || loading || saving || busy}
                        title={
                          !aiEnabled
                            ? t("La IA está desactivada en Administración.")
                            : !online
                            ? t("Sin conexión")
                            : imageQuery
                            ? t("Buscar URL con IA: «{name}»", { name: imageQuery })
                            : t("Buscar URL con IA")
                        }
                        aria-label={t("Buscar URL con IA")}
                        className={`w-8 h-8 shrink-0 flex items-center justify-center text-violet-600 hover:text-violet-800 hover:bg-violet-50 rounded-lg disabled:opacity-40 ${
                          aiEnabled ? "" : "hidden"
                        }`}
                      >
                        {searching ? <Loader2 className="w-4 h-4 animate-spin" /> : <Sparkles className="w-4 h-4" />}
                      </button>
                    )}
                    {isOcr && (
                      <button
                        type="button"
                        onClick={() => void readOcr(idx)}
                        disabled={loading || saving || busy}
                        title={
                          ocrCol === idx
                            ? t("Leyendo foto... {n}%", { n: ocrProgress })
                            : t("Lee el texto de la foto de la fila (o de una que elijas) y lo pone aquí")
                        }
                        aria-label={t("Leer texto de la foto")}
                        className="inline-flex items-center gap-1 h-8 min-w-[32px] px-2 shrink-0 justify-center text-emerald-700 hover:text-emerald-900 hover:bg-emerald-50 rounded-lg disabled:opacity-40"
                      >
                        {ocrCol === idx ? (
                          <>
                            <Loader2 className="w-4 h-4 animate-spin" />
                            <span className="text-[11px] font-mono-tabular">{ocrProgress}%</span>
                          </>
                        ) : (
                          <ScanText className="w-4 h-4" />
                        )}
                      </button>
                    )}
                  </div>
                  {isPhoto && (
                    <div className="flex items-start gap-2.5 mb-1.5">
                      {previewSrc && (
                        <button
                          type="button"
                          onClick={() =>
                            setBigPhoto({
                              src:
                                isPreviewField && localPreview
                                  ? localPreview
                                  : /^https?:\/\//i.test(cellLink)
                                  ? imageSrc(cellLink, 1600)
                                  : previewSrc,
                              href: /^https?:/i.test(cellLink) ? cellLink : previewSrc,
                            })
                          }
                          className="relative shrink-0 rounded-lg cursor-zoom-in focus:outline-none focus:ring-2 focus:ring-emerald-500/40"
                          title={t("Ver foto en grande")}
                        >
                          <img
                            src={previewSrc}
                            alt=""
                            referrerPolicy="no-referrer"
                            className="w-14 h-14 object-cover rounded-lg border border-stone-200 bg-stone-50"
                          />
                          {uploading && (
                            <span className="absolute inset-0 flex items-center justify-center bg-white/60 rounded-lg">
                              <Loader2 className="w-4 h-4 animate-spin text-emerald-700" />
                            </span>
                          )}
                        </button>
                      )}
                      <div className="min-w-0 space-y-1">
                        {isPreviewField ? (
                          <>
                            <div className="flex flex-wrap gap-1.5">
                            <button
                              type="button"
                              onClick={() => void copyPhotoToDrive(idx, copySource)}
                              disabled={
                                !driveFolderId ||
                                !online ||
                                !/^https?:\/\//i.test(copySource) ||
                                loading ||
                                saving ||
                                busy
                              }
                              title={
                                !online
                                  ? t("Sin conexión")
                                  : !/^https?:\/\//i.test(copySource)
                                  ? t("Primero pon un enlace en «Foto URL».")
                                  : t("Descarga la foto de «Foto URL», guarda una copia en la carpeta Fotos de Google Drive y la muestra en la vista previa")
                              }
                              className="inline-flex items-center gap-1.5 min-h-[34px] px-2.5 text-xs font-medium text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-lg hover:bg-emerald-100 disabled:opacity-50"
                            >
                              {uploading && uploadMode === "url" ? (
                                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                              ) : (
                                <Link2 className="w-3.5 h-3.5" />
                              )}
                              {uploading && uploadMode === "url" ? t("Copiando a Drive...") : t("Copiar URL a Drive")}
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                fileTargetCol.current = idx;
                                fileInputRef.current?.click();
                              }}
                              disabled={!driveFolderId || (!online && isNew) || loading || saving || busy}
                              title={
                                !online && isNew
                                  ? t("Sin conexión")
                                  : !online
                                  ? t("Sin conexión: la foto se sube a Drive cuando vuelva internet")
                                  : t("Sube una foto de tu equipo o del móvil a la carpeta Fotos de Google Drive y la muestra en la vista previa")
                              }
                              className="inline-flex items-center gap-1.5 min-h-[34px] px-2.5 text-xs font-medium text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-lg hover:bg-emerald-100 disabled:opacity-50"
                            >
                              {uploading && uploadMode === "file" ? (
                                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                              ) : (
                                <ImagePlus className="w-3.5 h-3.5" />
                              )}
                              {uploading && uploadMode === "file" ? t("Subiendo a Drive...") : t("Subir foto")}
                            </button>
                            </div>
                            {photoQueued && (
                              <p className="text-[11px] text-sky-800">
                                {t("La foto se subirá a Drive cuando vuelva internet.")}
                              </p>
                            )}
                          </>
                        ) : null}
                      </div>
                    </div>
                  )}
                  {suggestTargetFor(header) === "proveedor" && suppliers.length > 0 ? (
                    // Your suppliers (⚙ Administración). A value that isn't in
                    // the list stays as an extra option, so it isn't lost.
                    <select
                      id={fieldId}
                      value={value}
                      disabled={loading || saving}
                      onChange={(e) => onChange(e.target.value)}
                      className={`${inputClass} min-h-[42px] sm:min-h-[38px] cursor-pointer`}
                    >
                      <option value="">{t("— Sin proveedor —")}</option>
                      {value && !suppliers.includes(value) && <option value={value}>{value}</option>}
                      {suppliers.map((name) => (
                        <option key={name} value={name}>
                          {name}
                        </option>
                      ))}
                    </select>
                  ) : long || suggestTargetFor(header) === "description" ? (
                    <textarea
                      id={fieldId}
                      value={value}
                      rows={3}
                      disabled={loading || saving}
                      onChange={(e) => onChange(e.target.value)}
                      className={inputClass}
                    />
                  ) : (
                    <input
                      id={fieldId}
                      type="text"
                      value={value}
                      disabled={loading || saving}
                      onChange={(e) => onChange(e.target.value)}
                      className={`${inputClass} min-h-[42px] sm:min-h-[38px]`}
                    />
                  )}
                </div>
              );
            })}

            {newColumns.map((col, k) => (
              <div
                key={k}
                className="p-3 space-y-2 border border-dashed border-emerald-300 bg-emerald-50/40 rounded-lg"
              >
                <div className="flex items-center gap-2">
                  <Columns3 className="w-4 h-4 text-emerald-600 shrink-0" />
                  <input
                    type="text"
                    value={col.name}
                    autoFocus={k === newColumns.length - 1 && !col.name}
                    disabled={saving}
                    onChange={(e) =>
                      setNewColumns((prev) =>
                        prev.map((c, i) => (i === k ? { ...c, name: e.target.value } : c))
                      )
                    }
                    placeholder={t("Nombre de la nueva columna")}
                    aria-label={t("Nombre de la nueva columna")}
                    className="flex-1 min-w-0 min-h-[38px] px-3 py-1.5 text-base sm:text-sm font-medium border border-stone-300 rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-emerald-500/30 focus:border-emerald-600"
                  />
                  <button
                    type="button"
                    onClick={() => setNewColumns((prev) => prev.filter((_, i) => i !== k))}
                    disabled={saving}
                    title={t("Quitar columna")}
                    aria-label={t("Quitar columna")}
                    className="min-w-[38px] min-h-[38px] flex items-center justify-center text-stone-400 hover:text-red-600 rounded-lg hover:bg-white shrink-0"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
                {col.value.length > 60 || col.value.includes("\n") ? (
                  <textarea
                    value={col.value}
                    disabled={saving}
                    rows={4}
                    onChange={(e) =>
                      setNewColumns((prev) =>
                        prev.map((c, i) => (i === k ? { ...c, value: e.target.value } : c))
                      )
                    }
                    aria-label={t("Valor en esta fila (opcional)")}
                    className="w-full px-3 py-1.5 text-base sm:text-sm border border-stone-300 rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-emerald-500/30 focus:border-emerald-600"
                  />
                ) : (
                  <input
                    type="text"
                    value={col.value}
                    disabled={saving}
                    onChange={(e) =>
                      setNewColumns((prev) =>
                        prev.map((c, i) => (i === k ? { ...c, value: e.target.value } : c))
                      )
                    }
                    placeholder={t("Valor en esta fila (opcional)")}
                    aria-label={t("Valor en esta fila (opcional)")}
                    className="w-full min-h-[38px] px-3 py-1.5 text-base sm:text-sm border border-stone-300 rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-emerald-500/30 focus:border-emerald-600"
                  />
                )}
              </div>
            ))}

            <button
              type="button"
              onClick={() => setNewColumns((prev) => [...prev, { name: "", value: "" }])}
              disabled={loading || saving}
              className="inline-flex items-center gap-1.5 min-h-[38px] px-3 text-xs font-medium text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-lg hover:bg-emerald-100 disabled:opacity-50"
            >
              <Plus className="w-3.5 h-3.5" />
              {t("Añadir columna")}
            </button>
            {newColumns.length > 0 && (
              <p className="text-[11px] text-stone-500 leading-snug">
                {t("La columna nueva se crea al final de la pestaña «{tab}», para todas las filas.", { tab: tabTitle })}
              </p>
            )}
          </div>

          <div className="px-5 py-3.5 border-t border-stone-200 space-y-2.5 shrink-0">
            {searchError && (
              <p className="flex items-start gap-2 text-xs text-amber-900 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
                <AlertCircle className="w-4 h-4 shrink-0" />
                {searchError}
              </p>
            )}
            {error && (
              <p className="flex items-start gap-2 text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2">
                <AlertCircle className="w-4 h-4 shrink-0" />
                {error}
              </p>
            )}
            {(!online || offlineSession) && (
              <p className="text-xs text-sky-900 bg-sky-50 border border-sky-200 rounded-lg px-3 py-2">
                {t("Sin conexión: los cambios se guardan en este equipo y se envían a Google Sheets cuando vuelva internet.")}
              </p>
            )}
            <div className="flex flex-col-reverse sm:flex-row sm:items-center justify-end gap-2.5">
              {savedOk && changedCount === 0 && (
                <p className="sm:mr-auto inline-flex items-center justify-center gap-1.5 text-xs text-emerald-700">
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  {pendingWrites > 0
                    ? t("Guardado en este equipo: se enviará al Sheet cuando vuelva internet.")
                    : t("Guardado en el Sheet.")}
                </p>
              )}
              <button
                type="button"
                onClick={onClose}
                disabled={saving}
                className="w-full sm:w-auto min-h-[44px] px-4 py-2.5 text-sm font-medium text-stone-700 bg-white border border-stone-300 rounded-lg hover:bg-stone-50"
              >
                {!isNew && changedCount === 0 ? t("Cerrar") : t("Cancelar")}
              </button>
              <button
                type="submit"
                disabled={loading || saving || changedCount === 0}
                className="inline-flex items-center justify-center gap-1.5 w-full sm:w-auto min-h-[44px] px-4 py-2.5 text-sm font-medium text-white bg-emerald-600 rounded-lg hover:bg-emerald-700 disabled:opacity-50"
              >
                {saving || loading ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <Save className="w-4 h-4" />
                )}
                <span>
                  {isNew
                    ? t("Añadir fila al Sheet")
                    : changedCount > 0
                    ? t("Guardar en Google Sheets ({n})", { n: changedCount })
                    : t("Guardar en Google Sheets")}
                </span>
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}
