import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { CheckCircle2, ExternalLink, ImagePlus, Loader2, Pencil, X } from "lucide-react";
import { t } from "../lib/i18n";
import { pendingPhotoFor, usePendingWritesCount } from "../lib/pendingWrites";
import { IMAGE_ACCEPT, isImageFile, toUsableImage } from "../lib/heic";
import { cellUrl, driveFileId, imageSrc } from "../lib/driveImage";
import {
  COLOR_HEADER,
  DESCRIPTION_HEADER,
  NAME_HEADER,
  OBJECT_HEADER,
  type SuggestInput,
} from "../lib/aiSuggest";
import AiSuggestButton from "./AiSuggestButton";
import RowNavArrows from "./RowNavArrows";
import { useHoverZoom } from "../lib/useHoverZoom";
import {
  getSpreadsheetMetadata,
  readSheetRow,
  savePhotoToRow,
  setCellNumberFormat,
  updateSheetRowCells,
  WorkspaceAuthError,
} from "../lib/workspaceApi";

const PHOTO_HEADER = /foto|imagen|image|photo|portada|cover|vista\s*previa|preview|miniatura/i;
const PHOTO_URL_HEADER = /foto\s*url|^url$|enlace|link/i;
const PREVIEW_HEADER = /vista\s*previa|preview|miniatura/i;

type FieldKey = "nombre" | "descripcion" | "objeto" | "color" | "stock" | "coste" | "pvp";

const FIELDS: Array<{
  key: FieldKey;
  label: string;
  header: RegExp;
  money?: boolean;
  integer?: boolean;
}> = [
  { key: "nombre", label: "Nombre", header: NAME_HEADER },
  { key: "descripcion", label: "Descripción", header: DESCRIPTION_HEADER },
  { key: "objeto", label: "Objeto", header: OBJECT_HEADER },
  { key: "color", label: "Color", header: COLOR_HEADER },
  { key: "stock", label: "Stock", header: /stock|existencias|cantidad|unidades/i, integer: true },
  {
    key: "coste",
    label: "Coste",
    header: /^\s*(coste|costo|cost)\b|precio\s*(de\s*)?compra/i,
    money: true,
  },
  { key: "pvp", label: "PVP", header: /\bp\.?v\.?p\b|precio\s*(de\s*)?venta/i, money: true },
];

interface MatchQuickEditProps {
  token: string;
  spreadsheetId: string;
  tabTitle: string;
  /** Sheet row (header = 1). */
  rowNumber: number;
  title: string;
  /** Photo link already known from the catalog, if any. */
  fotoUrl?: string;
  onAuthExpired: () => void;
  onClose: () => void;
  /** Header → new value of the cells that were saved. */
  onSaved?: (changes: Record<string, string>) => void;
  /** "Editar todos los datos": opens the full editor of this row. */
  onEditAll?: () => void;
  /** Put the cursor in Stock once the row is read (to update it). */
  focusStock?: boolean;
  /** MrSheetsCollector folder in Drive: a new photo goes to its Fotos subfolder. */
  driveFolderId?: string;
  /** Arrows to move to the previous/next row of the table (undefined at the ends). */
  onPrev?: () => void;
  onNext?: () => void;
}

/** Number typed as "11", "11,5" or "11.50" → 11.5 (null if not a number). */
function parseNumber(text: string): number | null {
  const clean = text.trim().replace(/\s|€|\$/g, "").replace(",", ".");
  if (!clean) return null;
  const n = Number(clean);
  return Number.isFinite(n) ? n : null;
}

/** The product's photo big, with its stock, cost, colour and PVP to change. */
export default function MatchQuickEdit({
  token,
  spreadsheetId,
  tabTitle,
  rowNumber,
  title,
  fotoUrl,
  onAuthExpired,
  onClose,
  onSaved,
  onEditAll,
  focusStock,
  driveFolderId,
  onPrev,
  onNext,
}: MatchQuickEditProps) {
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    if (!focusStock || loading) return;
    const input = document.getElementById("quick-edit-stock") as HTMLInputElement | null;
    input?.focus();
    input?.select();
  }, [focusStock, loading]);
  const [headers, setHeaders] = useState<string[]>([]);
  const [initial, setInitial] = useState<Record<FieldKey, string>>({
    nombre: "",
    descripcion: "",
    objeto: "",
    stock: "",
    coste: "",
    color: "",
    pvp: "",
  });
  const [values, setValues] = useState<Record<FieldKey, string>>(initial);
  const [photo, setPhoto] = useState(fotoUrl || "");
  const [imgLoaded, setImgLoaded] = useState(false);
  const [imgFailed, setImgFailed] = useState(false);
  /** A photo chosen here (also while it waits to be uploaded without internet). */
  const [localPhoto, setLocalPhoto] = useState<File | null>(null);
  const [uploadingPhoto, setUploadingPhoto] = useState(false);
  const [photoNote, setPhotoNote] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!localPhoto) return;
    const url = URL.createObjectURL(localPhoto);
    setPhoto(url);
    setImgLoaded(false);
    setImgFailed(false);
    return () => URL.revokeObjectURL(url);
  }, [localPhoto]);
  // A photo added without internet that is still waiting: show it.
  useEffect(() => {
    let cancelled = false;
    void pendingPhotoFor(spreadsheetId, tabTitle, rowNumber).then((file) => {
      if (!cancelled && file) {
        setLocalPhoto(file);
        setPhotoNote(t("La foto se subirá a Drive cuando vuelva internet."));
      }
    });
    return () => {
      cancelled = true;
    };
  }, [spreadsheetId, tabTitle, rowNumber]);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const pendingWrites = usePendingWritesCount();
  const [error, setError] = useState<string | null>(null);
  /** The whole row (header → value), sent to the AI to suggest a name. */
  const [rowFields, setRowFields] = useState<Record<string, string>>({});

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose();
      }
    };
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, [onClose]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const [head, row] = await Promise.all([
          readSheetRow(token, spreadsheetId, tabTitle, 1),
          readSheetRow(token, spreadsheetId, tabTitle, rowNumber),
        ]);
        if (cancelled) return;
        setHeaders(head);
        const all: Record<string, string> = {};
        head.forEach((h, i) => {
          const v = String(row[i] ?? "").trim();
          if (h.trim() && v) all[h.trim()] = v;
        });
        setRowFields(all);
        const found = { nombre: "", descripcion: "", objeto: "", stock: "", coste: "", color: "", pvp: "" } as Record<FieldKey, string>;
        for (const f of FIELDS) {
          const col = head.findIndex((h) => f.header.test(h));
          if (col < 0) continue;
          let v = String(row[col] ?? "").trim();
          const n = f.money ? parseNumber(v) : null;
          if (f.money && n !== null) v = n.toFixed(2);
          found[f.key] = v;
        }
        setInitial(found);
        setValues(found);
        if (!fotoUrl) {
          const idx = row.findIndex(
            (v, i) =>
              /^=IMAGE\(/i.test(String(v).trim()) ||
              (PHOTO_HEADER.test(head[i] || "") && /^https?:\/\//i.test(String(v).trim()))
          );
          if (idx >= 0) setPhoto((current) => (current.startsWith("blob:") ? current : cellUrl(String(row[idx]))));
        }
      } catch (err) {
        if (cancelled) return;
        if (err instanceof WorkspaceAuthError) {
          onAuthExpired();
          return;
        }
        setError(err instanceof Error ? err.message : t("No se pudo leer la fila {n}", { n: rowNumber }));
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token, spreadsheetId, tabTitle, rowNumber]);

  const changed = FIELDS.filter((f) => values[f.key].trim() !== initial[f.key].trim());

  const save = async () => {
    setError(null);
    for (const f of changed) {
      const v = values[f.key].trim();
      if ((f.money || f.integer) && v && parseNumber(v) === null) {
        setError(t("«{field}» tiene que ser un número.", { field: t(f.label) }));
        return;
      }
    }
    setSaving(true);
    try {
      const newHeaders = [...headers];
      const headerChanges: Record<number, string> = {};
      const cellChanges: Record<number, string | number> = {};
      const moneyCols: number[] = [];
      const savedByHeader: Record<string, string> = {};
      for (const f of changed) {
        let col = newHeaders.findIndex((h) => f.header.test(h));
        if (col < 0) {
          // The tab has no such column yet: add it at the end.
          col = newHeaders.length;
          newHeaders.push(f.label);
          headerChanges[col] = f.label;
        }
        const v = values[f.key].trim();
        const n = f.money || f.integer ? parseNumber(v) : null;
        cellChanges[col] = n !== null ? n : v;
        if (f.money && n !== null) moneyCols.push(col);
        savedByHeader[newHeaders[col]] = f.money && n !== null ? n.toFixed(2) : v;
      }
      if (Object.keys(headerChanges).length > 0) {
        await updateSheetRowCells(token, spreadsheetId, tabTitle, 1, headerChanges);
        setHeaders(newHeaders);
      }
      await updateSheetRowCells(token, spreadsheetId, tabTitle, rowNumber, cellChanges);
      if (moneyCols.length > 0) {
        // Without internet the tab list may not be in the local copy: skip the format.
        const meta = await getSpreadsheetMetadata(token, spreadsheetId).catch(() => null);
        const sheetId = meta?.sheets.find((s) => s.title === tabTitle)?.sheetId;
        if (sheetId !== undefined) {
          for (const col of moneyCols) {
            await setCellNumberFormat(token, spreadsheetId, sheetId, rowNumber, col, "0.00");
          }
        }
      }
      const normalized = { ...values };
      for (const f of FIELDS) {
        const n = f.money ? parseNumber(values[f.key]) : null;
        if (n !== null) normalized[f.key] = n.toFixed(2);
      }
      setInitial(normalized);
      setValues(normalized);
      setSaved(true);
      onSaved?.(savedByHeader);
    } catch (err) {
      if (err instanceof WorkspaceAuthError) {
        onAuthExpired();
        return;
      }
      setError(
        err instanceof Error ? err.message : t("No se pudo guardar la fila {n} en Google Sheets", { n: rowNumber })
      );
    } finally {
      setSaving(false);
    }
  };

  /** Every field of the row as it is in the form now, and its photo, for the AI. */
  const aiInput = async (current: string): Promise<SuggestInput | null> => {
    let blob: Blob | null = localPhoto;
    const id = !blob && photo ? driveFileId(photo) : null;
    if (id) {
      try {
        const res = await fetch(`https://www.googleapis.com/drive/v3/files/${id}?alt=media`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        if (res.status === 401) {
          onAuthExpired();
          return null;
        }
        if (res.ok) blob = await res.blob();
      } catch {
        // The server tries the link instead.
      }
    }
    const fields: Record<string, string> = { ...rowFields };
    for (const f of FIELDS) {
      const h = headers.find((x) => f.header.test(x))?.trim() || f.label;
      if (values[f.key].trim()) fields[h] = values[f.key].trim();
    }
    return {
      fields,
      current,
      photo: blob,
      photoUrl: photo && /^https?:/i.test(photo) ? imageSrc(photo, 1280) : undefined,
    };
  };

  const link = photo && /^https?:/i.test(photo) ? photo : "";

  /** "Subir foto": uploads it to Drive (Fotos) and puts it in the row's photo column. */
  const uploadPhoto = async (picked: File) => {
    if (!driveFolderId) return;
    if (!isImageFile(picked)) {
      setError(t("Ese archivo no es una imagen."));
      return;
    }
    setUploadingPhoto(true);
    setError(null);
    setPhotoNote(null);
    try {
      const usable = await toUsableImage(picked);
      const baseName = (values.nombre || title || "foto").replace(/[^\p{L}\p{N}]+/gu, "_").slice(0, 60);
      const ext = usable.name.split(".").pop() || "jpg";
      const file = new File([usable], `${baseName}.${ext}`, { type: usable.type });
      // The photo column: "Vista previa", or another photo one (not "Foto URL"),
      // or a new "Foto" column at the end.
      let col = headers.findIndex((h) => PREVIEW_HEADER.test(h));
      if (col < 0) col = headers.findIndex((h) => PHOTO_HEADER.test(h) && !PHOTO_URL_HEADER.test(h));
      if (col < 0) {
        col = headers.length;
        await updateSheetRowCells(token, spreadsheetId, tabTitle, 1, { [col]: "Foto" });
        setHeaders([...headers, "Foto"]);
      }
      setLocalPhoto(file);
      const value = await savePhotoToRow(token, driveFolderId, spreadsheetId, tabTitle, rowNumber, col, file);
      setPhotoNote(
        value
          ? t("Foto subida a Drive y guardada en el Sheet.")
          : t("La foto se subirá a Drive cuando vuelva internet.")
      );
      onSaved?.({});
    } catch (err) {
      if (err instanceof WorkspaceAuthError) {
        onAuthExpired();
        return;
      }
      setLocalPhoto(null);
      setError(err instanceof Error ? err.message : t("Error subiendo foto a Google Drive"));
    } finally {
      setUploadingPhoto(false);
    }
  };

  const zoom = useHoverZoom(imgLoaded);
  const dirty = (Object.keys(values) as FieldKey[]).some((k) => values[k] !== initial[k]);
  /** Moving to another row drops unsaved changes: ask first. */
  const guard = (go?: () => void) =>
    go &&
    (() => {
      if (saving) return;
      if (dirty && !window.confirm(t("Tienes cambios sin guardar en esta fila. ¿Descartarlos y cambiar de fila?"))) return;
      go();
    });

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label={title || t("Foto")}
      onClick={onClose}
      className="fixed inset-0 z-[100] bg-stone-950/85 backdrop-blur-sm flex items-center justify-center p-3 sm:p-8"
    >
      {(onPrev || onNext) && <RowNavArrows onPrev={guard(onPrev)} onNext={guard(onNext)} />}
      <div
        onClick={(e) => e.stopPropagation()}
        className="relative w-full max-w-4xl max-h-full md:h-[min(88vh,640px)] overflow-auto md:overflow-hidden bg-white rounded-2xl shadow-2xl flex flex-col md:flex-row"
      >
        <button
          type="button"
          onClick={onClose}
          aria-label={t("Cerrar")}
          className="absolute top-2 right-2 z-10 w-9 h-9 flex items-center justify-center text-stone-500 hover:text-stone-900 bg-white/90 hover:bg-stone-100 rounded-lg"
        >
          <X className="w-4 h-4" />
        </button>

        <div className="relative md:flex-1 min-w-0 bg-stone-950 flex items-center justify-center h-[38vh] md:h-full shrink-0">
          {photo && !imgFailed ? (
            <>
              {!imgLoaded && <Loader2 className="absolute w-6 h-6 animate-spin text-white/80" />}
              <img
                src={imageSrc(photo, 1600)}
                alt=""
                referrerPolicy="no-referrer"
                onLoad={() => setImgLoaded(true)}
                onError={() => setImgFailed(true)}
                {...zoom}
                className={`max-w-full max-h-full object-contain transition-opacity ${
                  imgLoaded ? "opacity-100" : "opacity-0"
                }`}
              />
            </>
          ) : loading ? (
            <Loader2 className="w-6 h-6 animate-spin text-white/80" />
          ) : (
            <div className="flex flex-col items-center gap-3 px-4 text-center">
              <p className="text-sm text-white/80">
                {imgFailed ? t("No se pudo cargar la foto.") : t("Este producto no tiene foto.")}
              </p>
              {driveFolderId && !imgFailed && (
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  disabled={uploadingPhoto}
                  className="inline-flex items-center gap-1.5 min-h-[40px] px-3.5 text-sm font-medium text-stone-900 bg-white hover:bg-stone-100 rounded-lg disabled:opacity-60"
                >
                  {uploadingPhoto ? <Loader2 className="w-4 h-4 animate-spin" /> : <ImagePlus className="w-4 h-4" />}
                  {uploadingPhoto ? t("Subiendo a Drive...") : t("Subir foto")}
                </button>
              )}
            </div>
          )}
          {uploadingPhoto && photo && (
            <span className="absolute inset-0 flex items-center justify-center bg-black/40">
              <Loader2 className="w-6 h-6 animate-spin text-white" />
            </span>
          )}
          {photoNote && (
            <p className="absolute bottom-2 right-2 left-14 text-right text-[11px] text-white/90 drop-shadow">{photoNote}</p>
          )}
          <input
            ref={fileInputRef}
            type="file"
            accept={IMAGE_ACCEPT}
            className="hidden"
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = "";
              if (file) void uploadPhoto(file);
            }}
          />
          {link && (
            <a
              href={link}
              target="_blank"
              rel="noopener noreferrer"
              title={t("Abrir original")}
              aria-label={t("Abrir original")}
              className="absolute bottom-2 left-2 w-9 h-9 flex items-center justify-center text-white/80 hover:text-white bg-white/10 hover:bg-white/20 rounded-lg"
            >
              <ExternalLink className="w-4 h-4" />
            </a>
          )}
        </div>

        <form
          className="md:w-[21rem] shrink-0 flex flex-col gap-3 p-4 md:overflow-y-auto"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <div className="pr-9">
            {loading ? (
              <h3 className="text-base font-semibold text-stone-900 break-words">{title}</h3>
            ) : (
              <div className="flex items-start gap-1">
                <textarea
                  rows={2}
                  value={values.nombre}
                  aria-label={t("Nombre")}
                  placeholder={t("Nombre")}
                  onChange={(e) => {
                    setSaved(false);
                    setValues((prev) => ({ ...prev, nombre: e.target.value }));
                  }}
                  className="flex-1 min-w-0 -ml-1.5 px-1.5 py-1 text-base font-semibold leading-snug text-stone-900 bg-transparent border border-transparent hover:border-stone-200 rounded-lg resize-none focus:outline-none focus:border-stone-300"
                />
                <AiSuggestButton
                  target="name"
                  getInput={() => aiInput(values.nombre)}
                  onResult={(text) => {
                    setSaved(false);
                    setValues((prev) => ({ ...prev, nombre: text }));
                  }}
                />
              </div>
            )}
            <p className="text-[11px] text-stone-400">
              {tabTitle} · {t("Fila {n}", { n: rowNumber })}
            </p>
          </div>

          {loading ? (
            <div className="flex items-center gap-2 text-xs text-stone-500">
              <Loader2 className="w-4 h-4 animate-spin" />
              {t("Cargando...")}
            </div>
          ) : (
            <>
              <div>
                <div className="flex items-center justify-between">
                  <label htmlFor="quick-edit-description" className="text-[11px] font-medium text-stone-500">
                    {t("Descripción")}
                  </label>
                  <AiSuggestButton
                    target="description"
                    getInput={() => aiInput(values.descripcion)}
                    onResult={(text) => {
                      setSaved(false);
                      setValues((prev) => ({ ...prev, descripcion: text }));
                    }}
                  />
                </div>
                <textarea
                  id="quick-edit-description"
                  rows={4}
                  value={values.descripcion}
                  onChange={(e) => {
                    setSaved(false);
                    setValues((prev) => ({ ...prev, descripcion: e.target.value }));
                  }}
                  className="w-full px-2.5 py-1.5 text-sm leading-snug border border-stone-200 rounded-lg resize-none focus:outline-none focus:border-stone-400"
                />
              </div>

              <div className="grid grid-cols-3 gap-x-2.5 gap-y-2">
                {/* Object and colour aren't shown here (they're still in the row editor). */}
                {FIELDS.filter((f) => !["nombre", "descripcion", "objeto", "color"].includes(f.key)).map((f) => (
                  <div key={f.key}>
                    <div className="flex items-center justify-between h-5 mb-0.5">
                      <label htmlFor={`quick-edit-${f.key}`} className="text-[11px] font-medium text-stone-500">
                        {t(f.label)}
                      </label>
                    </div>
                    <input
                      id={`quick-edit-${f.key}`}
                      type="text"
                      inputMode={f.money ? "decimal" : f.integer ? "numeric" : "text"}
                      value={values[f.key]}
                      placeholder={f.money ? "0.00" : ""}
                      onChange={(e) => {
                        setSaved(false);
                        setValues((prev) => ({ ...prev, [f.key]: e.target.value }));
                      }}
                      className={`w-full h-9 px-2.5 text-sm border border-stone-200 rounded-lg focus:outline-none focus:border-stone-400 ${
                        f.money || f.integer ? "font-mono-tabular" : ""
                      }`}
                    />
                  </div>
                ))}
              </div>
            </>
          )}

          <div className="mt-auto pt-1 space-y-2">
            {error && <p className="text-xs text-red-700">{error}</p>}
            {saved && changed.length === 0 && (
              <p className="inline-flex items-center gap-1.5 text-xs text-emerald-700">
                <CheckCircle2 className="w-3.5 h-3.5" />
                {pendingWrites > 0
                  ? t("Guardado en este equipo: se enviará al Sheet cuando vuelva internet.")
                  : t("Guardado en el Sheet.")}
              </p>
            )}
            <div className="flex items-center gap-2">
              {onEditAll && (
                <button
                  type="button"
                  onClick={onEditAll}
                  className="inline-flex items-center gap-1.5 min-h-[40px] px-1 text-xs font-medium text-stone-600 hover:text-stone-900"
                >
                  <Pencil className="w-3.5 h-3.5" />
                  {t("Editar todos los datos")}
                </button>
              )}
              <button
                type="submit"
                disabled={loading || saving || changed.length === 0}
                className="ml-auto inline-flex items-center justify-center gap-1.5 min-h-[40px] px-5 text-sm font-medium text-white bg-stone-900 rounded-lg hover:bg-stone-800 disabled:opacity-30"
              >
                {saving && <Loader2 className="w-4 h-4 animate-spin" />}
                {t("Guardar")}
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>,
    document.body
  );
}
