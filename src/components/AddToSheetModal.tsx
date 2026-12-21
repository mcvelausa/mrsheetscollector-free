import { useEffect, useState } from "react";
import { AlertCircle, FileSpreadsheet, Loader2, Plus, X } from "lucide-react";
import type { FolderSpreadsheetFile } from "../types/inventory";
import {
  areDrivePhotosPublic,
  displaySheetName,
  ensureFotosSubfolder,
  getSpreadsheetMetadata,
  readSheetRow,
  uploadPhotoToDrive,
} from "../lib/workspaceApi";
import { buildImageFormula } from "../lib/driveImage";
import type { BarcodeFound } from "../lib/ocr";
import { t } from "../lib/i18n";
import RowEditorModal from "./RowEditorModal";

/** What was found on the photo, to fill the new row. */
export interface ProductDraft {
  /** Best name for the product (from the barcode lookup or the photo text). */
  title: string;
  /** Every text line read from the photo. */
  ocrText: string;
  barcodes: BarcodeFound[];
  photo: File | null;
  /** Object type and colour seen on the photo. */
  objeto?: string;
  color?: string;
}

interface AddToSheetModalProps {
  token: string;
  folderFiles: FolderSpreadsheetFile[];
  /** Folder of the Sheets; the photo goes to its Fotos subfolder. */
  driveFolderId?: string;
  draft: ProductDraft;
  onAuthExpired: () => void;
  onClose: () => void;
  onSaved: (where: { file: string; tab: string }) => void;
}

const LAST_TARGET_KEY = "mrsheets:addTarget";

const OCR_HEADER = /ocr|texto\s*le[ií]do/i;
const EAN_HEADER = /ean|isbn|upc|gtin/i;
const CODE128_HEADER = /code\s*-?\s*128|c[oó]digo\s*128/i;
const PREVIEW_HEADER = /vista\s*previa|preview|miniatura/i;
const STOCK_HEADER = /stock|existencias|cantidad|unidades/i;
const OBJECT_HEADER = /^\s*(tipo\s*de\s*)?objeto\b/i;
const COLOR_HEADER = /^\s*colou?r\b/i;
export const PVP_HEADER = /\bp\.?v\.?p\b|precio\s*(de\s*)?venta/i;

/**
 * Price after "Comparable value" / "Compare at" on a shop tag, as "xx.xx".
 * The reader often takes "$" for "S" ("COMPARABLEVALUE S11.00").
 */
export function comparableValue(text: string): string {
  const flat = text.replace(/\s+/g, " ");
  const m = flat.match(
    /compar\w*\s*(?:value|valor|price|precio|at|a)?\s*[:\-]?\s*(?:[$S€]|usd|eur)?\s*(\d{1,5}(?:[.,]\d{1,2})?)/i
  );
  if (!m) return "";
  const n = Number(m[1].replace(",", "."));
  return Number.isFinite(n) && n > 0 ? n.toFixed(2) : "";
}
const TITLE_HEADER = /t[ií]tulo|title|nombre|name|producto|product|obra|serie/i;

/** EAN-13 / UPC / ISBN / ISSN go to the EAN13 column; the rest to CODE128. */
const isEanLike = (b: BarcodeFound) =>
  b.kind !== "other" || /^EAN|^UPC/i.test(b.format);

/**
 * Fills the new row from the photo: text in the OCR column, codes in the
 * EAN13 / CODE128 columns, the photo in Vista Previa and stock 1. Columns
 * that don't exist yet are added (OCR, EAN13, CODE128, Vista Previa).
 */
export function buildRow(
  headers: string[],
  draft: ProductDraft,
  imageFormula: string
): { values: string[]; newColumns: Array<{ name: string; value: string }> } {
  const values = headers.map(() => "");
  const newColumns: Array<{ name: string; value: string }> = [];
  const ean = draft.barcodes.filter(isEanLike).map((b) => b.code);
  const code128 = draft.barcodes.filter((b) => !isEanLike(b)).map((b) => b.code);

  // Most specific first, so "EAN13" isn't taken as a title column, etc.
  const taken = new Set<number>();
  const put = (test: RegExp, value: string, newName?: string) => {
    if (!value) return;
    const col = headers.findIndex((h, i) => !taken.has(i) && test.test(h));
    if (col >= 0) {
      taken.add(col);
      values[col] = value;
    } else if (newName) {
      newColumns.push({ name: newName, value });
    }
  };
  put(CODE128_HEADER, code128.join(" / "), "CODE128");
  put(EAN_HEADER, ean.join(" / "), "EAN13");
  put(OCR_HEADER, draft.ocrText, "OCR");
  put(PREVIEW_HEADER, imageFormula, "Vista Previa");
  put(OBJECT_HEADER, draft.objeto || "", "Objeto");
  put(COLOR_HEADER, draft.color || "", "Color");
  put(STOCK_HEADER, "1");
  put(PVP_HEADER, comparableValue(draft.ocrText));
  put(TITLE_HEADER, draft.title);
  return { values, newColumns };
}

/** "Not found → add it": choose Sheet and tab, then edit the pre-filled row. */
export default function AddToSheetModal({
  token,
  folderFiles,
  driveFolderId,
  draft,
  onAuthExpired,
  onClose,
  onSaved,
}: AddToSheetModalProps) {
  const last = (() => {
    try {
      return JSON.parse(localStorage.getItem(LAST_TARGET_KEY) || "null") as {
        fileId: string;
        tab: string;
      } | null;
    } catch {
      return null;
    }
  })();

  const [fileId, setFileId] = useState(
    folderFiles.some((f) => f.id === last?.fileId) ? last!.fileId : folderFiles[0]?.id || ""
  );
  const [tabs, setTabs] = useState<string[]>([]);
  const [tab, setTab] = useState("");
  const [loadingTabs, setLoadingTabs] = useState(false);
  const [preparing, setPreparing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [editor, setEditor] = useState<{
    headers: string[];
    values: string[];
    newColumns: Array<{ name: string; value: string }>;
  } | null>(null);

  const handleError = (err: unknown, fallback: string) => {
    if (err instanceof Error && err.name === "WorkspaceAuthError") {
      onAuthExpired();
      return;
    }
    setError(err instanceof Error ? err.message : fallback);
  };

  // Tabs of the chosen Sheet.
  useEffect(() => {
    if (!fileId) return;
    let cancelled = false;
    setLoadingTabs(true);
    setError(null);
    getSpreadsheetMetadata(token, fileId)
      .then((meta) => {
        if (cancelled) return;
        const titles = meta.sheets.map((s) => s.title);
        setTabs(titles);
        setTab((prev) =>
          titles.includes(prev)
            ? prev
            : last?.fileId === fileId && titles.includes(last.tab)
            ? last.tab
            : titles[0] || ""
        );
      })
      .catch((err) => !cancelled && handleError(err, t("No se pudieron leer las pestañas.")))
      .finally(() => !cancelled && setLoadingTabs(false));
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token, fileId]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !preparing && !editor) onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose, preparing, editor]);

  const selectedFile = folderFiles.find((f) => f.id === fileId);

  const handleContinue = async () => {
    if (!fileId || !tab) return;
    setPreparing(true);
    setError(null);
    try {
      localStorage.setItem(LAST_TARGET_KEY, JSON.stringify({ fileId, tab }));
      const headerRow = await readSheetRow(token, fileId, tab, 1);
      const headers = headerRow.map((h) => String(h ?? ""));
      while (headers.length && !headers[headers.length - 1].trim()) headers.pop();

      // The photo goes to the Fotos folder in Drive, shown with =IMAGE(...).
      let imageFormula = "";
      if (draft.photo && driveFolderId) {
        const baseName = (draft.title || "foto").replace(/[^\p{L}\p{N}]+/gu, "_").slice(0, 60);
        const ext = draft.photo.name.split(".").pop() || "jpg";
        const fotos = await ensureFotosSubfolder(token, driveFolderId);
        const uploaded = await uploadPhotoToDrive(
          token,
          new File([draft.photo], `${baseName}.${ext}`, { type: draft.photo.type }),
          fotos.id
        );
        imageFormula = areDrivePhotosPublic()
          ? buildImageFormula(uploaded.directImageUrl)
          : uploaded.viewUrl;
      }
      setEditor({ headers, ...buildRow(headers, draft, imageFormula) });
    } catch (err) {
      handleError(err, t("No se pudo preparar la fila nueva."));
    } finally {
      setPreparing(false);
    }
  };

  if (editor && selectedFile) {
    return (
      <RowEditorModal
        token={token}
        spreadsheetId={fileId}
        tabTitle={tab}
        headers={editor.headers}
        rowNumber={null}
        displayedRow={[]}
        initialValues={editor.values}
        initialNewColumns={editor.newColumns}
        collectionName={displaySheetName(selectedFile.name)}
        driveFolderId={driveFolderId}
        onAuthExpired={onAuthExpired}
        onClose={onClose}
        onSaved={() => onSaved({ file: displaySheetName(selectedFile.name), tab })}
      />
    );
  }

  const selectClass =
    "w-full min-h-[44px] sm:min-h-[40px] px-3 text-sm bg-white border border-stone-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-600 disabled:opacity-60";

  return (
    <div
      className="fixed inset-0 z-50 bg-stone-900/50 flex items-end sm:items-center justify-center p-0 sm:p-4"
      onClick={() => !preparing && onClose()}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="add-to-sheet-title"
        onClick={(e) => e.stopPropagation()}
        className="bg-white border-t sm:border border-stone-200 rounded-t-3xl sm:rounded-xl w-full max-w-md shadow-lg"
      >
        <div className="px-5 py-3.5 border-b border-stone-200 flex items-center justify-between gap-2">
          <h2
            id="add-to-sheet-title"
            className="text-base font-semibold text-stone-900 flex items-center gap-2 font-display"
          >
            <Plus className="w-4 h-4 text-emerald-700" />
            {t("Añadir a un Sheet")}
          </h2>
          <button
            type="button"
            onClick={onClose}
            disabled={preparing}
            className="min-w-[40px] min-h-[40px] flex items-center justify-center text-stone-500 hover:text-stone-900 rounded-lg"
            aria-label={t("Cerrar")}
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="px-5 py-4 space-y-4">
          <div>
            <label htmlFor="add-sheet-file" className="block text-xs font-semibold text-stone-700 mb-1">
              {t("Sheet")}
            </label>
            <select
              id="add-sheet-file"
              value={fileId}
              onChange={(e) => {
                setFileId(e.target.value);
                setTabs([]);
                setTab("");
              }}
              disabled={preparing}
              className={selectClass}
            >
              {folderFiles.map((f) => (
                <option key={f.id} value={f.id}>
                  {displaySheetName(f.name)}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label htmlFor="add-sheet-tab" className="block text-xs font-semibold text-stone-700 mb-1">
              {t("Pestaña")}
            </label>
            <select
              id="add-sheet-tab"
              value={tab}
              onChange={(e) => setTab(e.target.value)}
              disabled={preparing || loadingTabs || tabs.length === 0}
              className={selectClass}
            >
              {loadingTabs && <option value="">{t("Cargando pestañas...")}</option>}
              {tabs.map((title) => (
                <option key={title} value={title}>
                  {title}
                </option>
              ))}
            </select>
          </div>

          <ul className="text-xs text-stone-600 space-y-0.5 bg-stone-50 border border-stone-200 rounded-lg px-3 py-2">
            <li>{t("Se rellenará la fila nueva con:")}</li>
            {draft.title && <li>· {t("Nombre: «{name}»", { name: draft.title })}</li>}
            {draft.ocrText && <li>· {t("OCR: el texto leído de la foto")}</li>}
            {draft.barcodes.length > 0 && (
              <li>
                · {t("Códigos: {codes}", { codes: draft.barcodes.map((b) => b.code).join(", ") })}
              </li>
            )}
            {draft.photo && <li>· {t("Vista Previa: la foto (se guarda en la carpeta Fotos)")}</li>}
            {draft.objeto && <li>· {t("Objeto: {name}", { name: draft.objeto })}</li>}
            {draft.color && <li>· {t("Color: {name}", { name: draft.color })}</li>}
            <li>· {t("Stock: 1")}</li>
            <li className="text-stone-500 pt-1">{t("Podrás revisarlo antes de guardar.")}</li>
          </ul>

          {error && (
            <p className="text-xs text-rose-800 bg-rose-50 border border-rose-200 rounded-lg px-3 py-2 flex items-start gap-1.5">
              <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
              <span>{error}</span>
            </p>
          )}
        </div>

        <div className="px-5 py-3.5 border-t border-stone-200 flex justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            disabled={preparing}
            className="min-h-[44px] sm:min-h-[38px] px-4 text-sm font-medium text-stone-700 border border-stone-300 rounded-lg hover:bg-stone-50"
          >
            {t("Cancelar")}
          </button>
          <button
            type="button"
            onClick={() => void handleContinue()}
            disabled={!fileId || !tab || preparing || loadingTabs}
            className="inline-flex items-center gap-1.5 min-h-[44px] sm:min-h-[38px] px-4 text-sm font-medium text-white bg-stone-900 rounded-lg hover:bg-stone-800 disabled:opacity-50"
          >
            {preparing ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : (
              <FileSpreadsheet className="w-4 h-4" />
            )}
            {preparing
              ? draft.photo
                ? t("Subiendo la foto...")
                : t("Preparando...")
              : t("Continuar")}
          </button>
        </div>
      </div>
    </div>
  );
}
