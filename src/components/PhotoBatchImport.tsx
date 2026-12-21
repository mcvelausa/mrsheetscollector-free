import { useRef, useState } from "react";
import {
  AlertCircle,
  AlertTriangle,
  Camera,
  CheckCircle2,
  Clock,
  Loader2,
  ScanBarcode,
  Trash2,
  XCircle,
} from "lucide-react";
import type { CatalogIndexEntry, FolderSpreadsheetFile } from "../types/inventory";
import {
  addSheetTab,
  appendSheetRow,
  areDrivePhotosPublic,
  displaySheetName,
  ensureFotosSubfolder,
  getSpreadsheetMetadata,
  loadAllCollectionsCatalog,
  readSheetRow,
  setCellNumberFormat,
  updateSheetRowCells,
  uploadPhotoToDrive,
} from "../lib/workspaceApi";
import { buildImageFormula, isSafeImageFormula } from "../lib/driveImage";
import { checkPhotoOwnership, readProductPhoto } from "../lib/photoProduct";
import { t } from "../lib/i18n";
import { IMAGE_ACCEPT, isHeicFile, isImageFile, toUsableImage } from "../lib/heic";
import { buildRow, PVP_HEADER } from "./AddToSheetModal";
import { BeaverMascot } from "./BeaverMascot";
import ImageLightbox from "./ImageLightbox";

interface PhotoBatchImportProps {
  token: string;
  folderFiles: FolderSpreadsheetFile[];
  /** Sheet chosen in "Sheet destino". */
  targetSheet: FolderSpreadsheetFile | null;
  /** Tab typed in "Pestaña"; empty = the first tab of the sheet. */
  tabName: string;
  /** Folder of the Sheets; photos go to its Fotos subfolder. */
  driveFolderId?: string;
  onAuthExpired: () => void;
  /** Called after products were inserted (to refresh the sheets). */
  onInserted: () => void;
}

type Status =
  | "waiting"
  | "reading"
  | "checking"
  | "inserting"
  | "inserted"
  | "owned"
  | "possible"
  | "unreadable"
  | "error";

interface Item {
  id: string;
  file: File;
  preview: string;
  status: Status;
  title?: string;
  codes?: string[];
  /** Where it was inserted, where it already is, or the error. */
  detail?: string;
}

/** Columns of a new, empty tab. */
const DEFAULT_HEADERS = ["Nombre", "Objeto", "Color", "Stock", "EAN13", "CODE128", "OCR", "Vista Previa", "Fecha"];
const DATE_HEADER = /fecha|date/i;
/** "Fecha de última alta" is left empty. */
const isAutoDate = (h: string) => DATE_HEADER.test(h) && !/[uú]ltim|last/i.test(h);

function nowStamp(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** Where rows are written during a run (read once, kept up to date). */
interface Target {
  spreadsheetId: string;
  sheetName: string;
  tab: string;
  /** Id of the tab inside the spreadsheet (for cell formats). */
  sheetId: number | null;
  headers: string[];
  fotosFolderId: string | null;
  catalog: CatalogIndexEntry[];
}

const BUSY: Status[] = ["waiting", "reading", "checking", "inserting"];

/**
 * Several photos at once: each one is read like the photo search (text and
 * barcodes, no AI), looked for in the collections and, if it isn't there,
 * inserted in the chosen Sheet and tab. At the end it lists what wasn't
 * inserted and why.
 */
export default function PhotoBatchImport({
  token,
  folderFiles,
  targetSheet,
  tabName,
  driveFolderId,
  onAuthExpired,
  onInserted,
}: PhotoBatchImportProps) {
  const [items, setItems] = useState<Item[]>([]);
  const [isDragging, setIsDragging] = useState(false);
  const [runError, setRunError] = useState<string | null>(null);
  const [bigPhoto, setBigPhoto] = useState<string | null>(null);
  const queue = useRef<Item[]>([]);
  const running = useRef(false);
  const latest = useRef({ token, folderFiles, targetSheet, tabName, driveFolderId });
  latest.current = { token, folderFiles, targetSheet, tabName, driveFolderId };

  const update = (id: string, patch: Partial<Item>) =>
    setItems((prev) => prev.map((it) => (it.id === id ? { ...it, ...patch } : it)));

  const isAuthError = (err: unknown) => err instanceof Error && err.name === "WorkspaceAuthError";

  /** Sheet, tab and header row where this run writes. */
  const prepareTarget = async (): Promise<Target> => {
    const { token, folderFiles, targetSheet, tabName, driveFolderId } = latest.current;
    if (!targetSheet) throw new Error(t("Elige arriba el Sheet donde se guardarán los productos."));
    const meta = await getSpreadsheetMetadata(token, targetSheet.id);
    let tab = tabName.trim() || meta.sheets[0]?.title || "";
    if (!tab) tab = "Productos";
    let sheetId = meta.sheets.find((s) => s.title === tab)?.sheetId ?? null;
    if (sheetId === null) {
      await addSheetTab(token, targetSheet.id, tab);
      const fresh = await getSpreadsheetMetadata(token, targetSheet.id);
      sheetId = fresh.sheets.find((s) => s.title === tab)?.sheetId ?? null;
    }
    const headers = (await readSheetRow(token, targetSheet.id, tab, 1)).map((h) => String(h ?? ""));
    while (headers.length && !headers[headers.length - 1].trim()) headers.pop();
    if (headers.length === 0) {
      const cells: Record<number, string> = {};
      DEFAULT_HEADERS.forEach((h, i) => (cells[i] = h));
      await updateSheetRowCells(token, targetSheet.id, tab, 1, cells);
      headers.push(...DEFAULT_HEADERS);
    }
    const fotosFolderId = driveFolderId ? (await ensureFotosSubfolder(token, driveFolderId)).id : null;
    const catalog = await loadAllCollectionsCatalog(token, folderFiles);
    return {
      spreadsheetId: targetSheet.id,
      sheetName: displaySheetName(targetSheet.name),
      tab,
      sheetId,
      headers,
      fotosFolderId,
      catalog,
    };
  };

  const processItem = async (item: Item, target: Target): Promise<boolean> => {
    const { token } = latest.current;
    update(item.id, { status: "reading" });
    if (isHeicFile(item.file)) {
      const converted = await toUsableImage(item.file);
      if (converted.size > 10 * 1024 * 1024) {
        throw new Error(t("La imagen supera el tamaño máximo permitido (10 MB)."));
      }
      if (item.preview.startsWith("blob:")) URL.revokeObjectURL(item.preview);
      item.file = converted;
      update(item.id, { file: item.file, preview: URL.createObjectURL(item.file) });
    }
    const read = await readProductPhoto(item.file);
    const codes = read.barcodes.map((b) => b.code);
    if (!read.query && codes.length === 0) {
      update(item.id, {
        status: "unreadable",
        detail: t("No se ha leído texto ni código de barras en la foto."),
      });
      return false;
    }
    update(item.id, { status: "checking", title: read.title || read.query, codes });

    const where = (m: { coleccion: string; fila: number }) =>
      t("{collection}, fila {n}", { collection: m.coleccion, n: m.fila });
    // The server compares codes first: "owned" only when one row has every
    // code read (EAN13 and CODE128). The OCR column is never compared.
    const result = await checkPhotoOwnership(read, target.catalog);
    const match = result.matches[0];
    const matchWhere = match ? where(match) : "";
    if (result.status === "owned") {
      update(item.id, { status: "owned", detail: matchWhere });
      return false;
    }
    // With barcodes, a partial match (one code the same, the other not) is a
    // new product; without codes, a similar text is left for you to check.
    if (result.status === "possible_match" && codes.length === 0) {
      update(item.id, { status: "possible", detail: matchWhere });
      return false;
    }
    const partial = codes.length > 0 && result.status === "possible_match" ? match : null;

    // Not in the collections: insert it.
    update(item.id, { status: "inserting" });
    const title = read.title || read.query;
    let imageFormula = "";
    if (target.fotosFolderId) {
      const baseName = (title || "foto").replace(/[^\p{L}\p{N}]+/gu, "_").slice(0, 60);
      const ext = item.file.name.split(".").pop() || "jpg";
      const uploaded = await uploadPhotoToDrive(
        token,
        new File([item.file], `${baseName}.${ext}`, { type: item.file.type }),
        target.fotosFolderId
      );
      imageFormula = areDrivePhotosPublic()
        ? buildImageFormula(uploaded.directImageUrl)
        : uploaded.viewUrl;
    }
    const { values, newColumns } = buildRow(
      target.headers,
      {
        title,
        ocrText: read.ocrText,
        barcodes: read.barcodes,
        photo: item.file,
        objeto: read.objeto,
        color: read.color,
      },
      imageFormula
    );
    const dateCol = target.headers.findIndex((h) => isAutoDate(h));
    if (dateCol >= 0 && !values[dateCol]) values[dateCol] = nowStamp();

    // Columns the tab doesn't have yet (OCR, EAN13...) are added at the end.
    if (newColumns.length > 0) {
      const headerCells: Record<number, string> = {};
      for (const col of newColumns) {
        const idx = target.headers.length;
        target.headers.push(col.name);
        headerCells[idx] = col.name;
        values[idx] = col.value;
      }
      await updateSheetRowCells(token, target.spreadsheetId, target.tab, 1, headerCells);
    }
    // A code like 0724382310020 is kept as text (Sheets would drop the 0).
    const pvpCol = target.headers.findIndex((h) => PVP_HEADER.test(h));
    const row: Array<string | number> = Array.from({ length: target.headers.length }, (_, i) => {
      // PVP as a real number (shown as xx.xx below).
      if (i === pvpCol && /^\d+\.\d{2}$/.test(values[i] ?? "")) return Number(values[i]);
      const v = values[i] ?? "";
      // ...and read text starting with = + - @ | isn't taken as a formula.
      const keepAsText =
        /^0\d{6,}$/.test(v) ||
        (/^[\s\uFEFF\u200B-\u200D\u2060]*[=+\-@|＝＋－＠]/.test(v) && !isSafeImageFormula(v));
      return keepAsText ? `'${v}` : v;
    });
    const rowNumber = await appendSheetRow(token, target.spreadsheetId, target.tab, row);
    if (pvpCol >= 0 && typeof row[pvpCol] === "number" && rowNumber && target.sheetId !== null) {
      await setCellNumberFormat(token, target.spreadsheetId, target.sheetId, rowNumber, pvpCol).catch(() => {});
    }

    // Later photos of the same product in this batch are found as "owned".
    target.catalog.push({
      id: `batch-${item.id}`,
      coleccion: `${target.sheetName} › ${target.tab}`,
      fila: 0,
      resumen: [title, ...codes, read.ocrText].filter(Boolean).join(" · "),
      campos: Object.fromEntries(
        target.headers.map((h, i) => [h, String(row[i] ?? "")]).filter(([, v]) => v && !String(v).startsWith("=IMAGE"))
      ),
    });

    update(item.id, {
      status: "inserted",
      detail:
        `${target.sheetName} › ${target.tab}` +
        (partial ? ` (${t("parecido a {where}, pero con otro código", { where: matchWhere })})` : ""),
    });
    return true;
  };

  const run = async () => {
    if (running.current) return;
    running.current = true;
    setRunError(null);
    let target: Target | null = null;
    let inserted = 0;
    try {
      target = await prepareTarget();
      while (queue.current.length > 0) {
        const item = queue.current.shift()!;
        try {
          if (await processItem(item, target)) inserted += 1;
        } catch (err) {
          if (isAuthError(err)) {
            onAuthExpired();
            throw err;
          }
          update(item.id, {
            status: "error",
            detail: err instanceof Error ? err.message : t("No se pudo procesar la foto."),
          });
        }
      }
    } catch (err) {
      if (!isAuthError(err)) {
        setRunError(err instanceof Error ? err.message : t("No se pudo preparar el Sheet de destino."));
      }
      // Whatever was left can't be processed now.
      const left = new Set(queue.current.map((i) => i.id));
      queue.current = [];
      setItems((prev) =>
        prev.map((it) =>
          left.has(it.id) || it.status === "waiting"
            ? { ...it, status: "error", detail: t("No se procesó: {msg}", { msg: err instanceof Error ? err.message : "" }) }
            : it
        )
      );
    } finally {
      running.current = false;
      if (inserted > 0) onInserted();
    }
  };

  const addFiles = (files: FileList | File[]) => {
    const MAX_FILE_BYTES = 15 * 1024 * 1024;
    const images = Array.from(files)
      .filter((f) => isImageFile(f) && f.size > 0 && f.size <= MAX_FILE_BYTES)
      .slice(0, 100);
    if (images.length === 0) return;
    const fresh: Item[] = images.map((file, i) => ({
      id: `${Date.now()}-${i}-${Math.random().toString(36).slice(2, 6)}`,
      file,
      // HEIC can't be shown until it's converted (in processItem).
      preview: isHeicFile(file) ? "" : URL.createObjectURL(file),
      status: "waiting",
    }));
    setItems((prev) => [...prev, ...fresh]);
    queue.current.push(...fresh);
    void run();
  };

  const clearDone = () =>
    setItems((prev) => {
      const keep = prev.filter((it) => BUSY.includes(it.status));
      prev.filter((it) => !BUSY.includes(it.status)).forEach((it) => URL.revokeObjectURL(it.preview));
      return keep;
    });

  const busy = items.some((it) => BUSY.includes(it.status));
  const done = items.filter((it) => !BUSY.includes(it.status));
  const insertedItems = done.filter((it) => it.status === "inserted");
  const notInserted = done.filter((it) => it.status !== "inserted");
  const canUpload = Boolean(targetSheet);

  /** Why a photo wasn't inserted, for the summary. */
  const reason = (it: Item) =>
    it.status === "owned"
      ? t("ya lo tienes ({where})", { where: it.detail || "" })
      : it.status === "possible"
      ? t("puede que ya lo tengas ({where})", { where: it.detail || "" })
      : it.detail || "";

  const statusView = (it: Item) => {
    switch (it.status) {
      case "waiting":
        return { icon: <Clock className="w-3.5 h-3.5" />, text: t("En cola"), cls: "text-stone-500" };
      case "reading":
        return { icon: <Loader2 className="w-3.5 h-3.5 animate-spin" />, text: t("Leyendo foto..."), cls: "text-emerald-700" };
      case "checking":
        return { icon: <Loader2 className="w-3.5 h-3.5 animate-spin" />, text: t("Buscando en tus colecciones..."), cls: "text-emerald-700" };
      case "inserting":
        return { icon: <Loader2 className="w-3.5 h-3.5 animate-spin" />, text: t("Insertando..."), cls: "text-emerald-700" };
      case "inserted":
        return { icon: <CheckCircle2 className="w-3.5 h-3.5" />, text: t("Insertado en {where}", { where: it.detail || "" }), cls: "text-emerald-700" };
      case "owned":
        return { icon: <XCircle className="w-3.5 h-3.5" />, text: t("No insertado: {why}", { why: reason(it) }), cls: "text-amber-800" };
      case "possible":
        return { icon: <AlertTriangle className="w-3.5 h-3.5" />, text: t("No insertado: {why}", { why: reason(it) }), cls: "text-amber-800" };
      case "unreadable":
        return { icon: <AlertTriangle className="w-3.5 h-3.5" />, text: t("No insertado: {why}", { why: it.detail || "" }), cls: "text-rose-800" };
      default:
        return { icon: <AlertCircle className="w-3.5 h-3.5" />, text: t("No insertado: {why}", { why: it.detail || "" }), cls: "text-rose-800" };
    }
  };

  return (
    <div className="space-y-3">
      {bigPhoto && <ImageLightbox src={bigPhoto} onClose={() => setBigPhoto(null)} />}
      <div
        onDragOver={(e) => {
          e.preventDefault();
          setIsDragging(true);
        }}
        onDragLeave={() => setIsDragging(false)}
        onDrop={(e) => {
          e.preventDefault();
          setIsDragging(false);
          if (canUpload && e.dataTransfer.files) addFiles(e.dataTransfer.files);
        }}
        className={`bg-white border-2 border-dashed rounded-2xl sm:rounded-xl p-6 sm:p-8 text-center transition-colors ${
          isDragging ? "border-emerald-600 bg-emerald-50/40" : "border-stone-300 hover:border-stone-400"
        }`}
      >
        <div className="flex items-center justify-center gap-3 mb-3">
          <BeaverMascot variant="collector" className="w-16 h-16 rounded-xl border border-stone-200" />
        </div>
        <h2 className="text-base font-semibold text-stone-900 mb-1 font-display">
          {t("Sube o haz fotos de tu lote aquí")}
        </h2>
        <p className="text-xs text-stone-500 mb-4 max-w-lg mx-auto">
          {canUpload
            ? t("De cada foto se lee el texto y el código de barras y se busca en tus colecciones. Si no lo tienes, se inserta en {sheet} › {tab} con Stock 1.", {
                sheet: displaySheetName(targetSheet!.name),
                tab: tabName.trim() || t("primera pestaña"),
              })
            : t("Elige arriba el Sheet donde se guardarán los productos.")}
        </p>
        <label
          className={`inline-flex items-center justify-center gap-2 w-full sm:w-auto min-h-[46px] sm:min-h-[38px] px-5 py-2.5 text-sm sm:text-xs font-medium text-white bg-emerald-600 rounded-xl sm:rounded-lg transition-colors whitespace-nowrap shrink-0 ${
            canUpload ? "hover:bg-emerald-700 cursor-pointer" : "opacity-50 cursor-not-allowed"
          }`}
        >
          <Camera className="w-4 h-4" />
          <span>{t("Seleccionar o hacer fotos")}</span>
          <input
            type="file"
            multiple
            accept={IMAGE_ACCEPT}
            disabled={!canUpload}
            className="hidden"
            onChange={(e) => {
              if (e.target.files) addFiles(e.target.files);
              e.target.value = "";
            }}
          />
        </label>
      </div>

      {runError && (
        <p className="text-xs text-rose-800 bg-rose-50 border border-rose-200 rounded-lg px-3 py-2 flex items-start gap-1.5">
          <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
          <span>{runError}</span>
        </p>
      )}

      {items.length > 0 && !busy && (
        <div
          className={`rounded-xl border px-4 py-3 text-sm space-y-1.5 ${
            notInserted.length === 0 ? "bg-emerald-50 border-emerald-200 text-emerald-900" : "bg-amber-50 border-amber-200 text-amber-900"
          }`}
        >
          <p className="font-semibold">
            {t("Insertados: {a} · No insertados: {b}", { a: insertedItems.length, b: notInserted.length })}
          </p>
          {notInserted.length > 0 && (
            <ul className="text-xs space-y-1">
              {notInserted.map((it) => (
                <li key={it.id}>
                  · <strong>{it.title || it.file.name}</strong>: {reason(it)}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {items.length > 0 && (
        <div className="bg-white border border-stone-200 rounded-xl divide-y divide-stone-100">
          <div className="flex items-center justify-between gap-2 px-4 py-2.5">
            <span className="text-xs font-medium text-stone-700">
              {busy
                ? t("Procesando {a} de {b}...", { a: done.length + 1, b: items.length })
                : t("{n} fotos procesadas", { n: items.length })}
            </span>
            {!busy && (
              <button
                type="button"
                onClick={clearDone}
                className="inline-flex items-center gap-1.5 min-h-[32px] px-2.5 text-xs font-medium text-stone-700 bg-white border border-stone-300 rounded-lg hover:bg-stone-50"
              >
                <Trash2 className="w-3.5 h-3.5 text-stone-500" />
                {t("Limpiar")}
              </button>
            )}
          </div>
          {items.map((it) => {
            const view = statusView(it);
            return (
              <div key={it.id} className="flex items-center gap-3 px-4 py-2.5">
                {it.preview ? (
                  <button
                    type="button"
                    onClick={() => setBigPhoto(it.preview)}
                    title={t("Ver foto en grande")}
                    className="shrink-0 rounded-lg cursor-zoom-in focus:outline-none focus:ring-2 focus:ring-emerald-500/40"
                  >
                    <img src={it.preview} alt="" className="w-12 h-12 object-cover rounded-lg border border-stone-200 bg-stone-50" />
                  </button>
                ) : (
                  <span className="w-12 h-12 flex items-center justify-center rounded-lg border border-stone-200 bg-stone-50 text-[10px] font-semibold text-stone-500 shrink-0">
                    HEIC
                  </span>
                )}
                <div className="min-w-0 flex-1 space-y-0.5">
                  <p className="text-sm font-medium text-stone-900 truncate">{it.title || it.file.name}</p>
                  {it.codes && it.codes.length > 0 && (
                    <p className="flex items-center gap-1 text-[11px] font-mono-tabular text-stone-500 truncate">
                      <ScanBarcode className="w-3 h-3 shrink-0" />
                      {it.codes.join(" · ")}
                    </p>
                  )}
                  <p className={`flex items-start gap-1 text-xs ${view.cls}`}>
                    <span className="shrink-0 mt-px">{view.icon}</span>
                    <span>{view.text}</span>
                  </p>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
