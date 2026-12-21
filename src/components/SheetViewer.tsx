import React, { useEffect, useState } from "react";
import {
  ChevronDown,
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  Plus,
  ExternalLink,
  RefreshCw,
  Search,
  FileSpreadsheet,
  Bookmark,
  UploadCloud,
  Image as ImageIcon,
  Loader2,
  Sparkles,
  Wand2,
  X,
} from "lucide-react";
import {
  DriveFolderInfo,
  FolderSpreadsheetFile,
  SheetMetadata,
} from "../types/inventory";
import {
  displaySheetName,
  getSpreadsheetMetadata,
  readSheetTabRowsForDisplay,
  updateSheetRowCells,
  WorkspaceAuthError,
} from "../lib/workspaceApi";
import { useAiEnabled } from "../lib/aiProvider";
import {
  alwaysLocal,
  canSuggestLocally,
  suggestLocally,
  suggestTargetFor,
  suggestWithAi,
  type SuggestTarget,
} from "../lib/aiSuggest";
import { BeaverMascot } from "./BeaverMascot";
import RowEditorModal from "./RowEditorModal";
import MatchQuickEdit from "./MatchQuickEdit";
import { locale, t } from "../lib/i18n";
import {
  cellUrl,
  driveFileId,
  imageSrc,
  isImageFormula,
  safeExternalHref,
} from "../lib/driveImage";

/** Lowercase, no accents, so "pokemon" finds "Pokémon". */
const normalizeText = (str: string): string =>
  str
    // NFKD also folds stylized/full-width letters, ligatures and º/ª.
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/ß/g, "ss")
    .trim();

/**
 * Reads a cell as a number for sorting ("3,50", "1.200", "#12", "19.95 €"),
 * or null if it isn't one, so text columns sort alphabetically.
 */
const parseSortNumber = (value: string): number | null => {
  const cleaned = value.replace(/^#/, "").replace(/\s*(€|\$|eur|euros?|ptas?|pesetas?|usd)$/i, "").trim();
  if (!/^-?[\d.,]+$/.test(cleaned)) return null;
  let normalized = cleaned;
  if (/,\d{1,2}$/.test(cleaned)) {
    normalized = cleaned.replace(/\./g, "").replace(",", "."); // 1.200,50
  } else if (/^\d{1,3}(\.\d{3})+$/.test(cleaned)) {
    normalized = cleaned.replace(/\./g, ""); // 1.200
  } else {
    normalized = cleaned.replace(/,/g, ""); // 1,200.50
  }
  const n = Number(normalized);
  return Number.isFinite(n) ? n : null;
};

const LAST_FILE_KEY = "mrsheets:lastSheetFile";

interface SheetViewerProps {
  token: string;
  folder: DriveFolderInfo | null;
  folderFiles: FolderSpreadsheetFile[];
  refreshSignal: number;
  onAuthExpired: () => void;
  onGoToUpload: () => void;
  onRefreshFolder: () => void;
  driveStrip?: React.ReactNode;
  /** Open this row's editor once its Sheet and tab are loaded (from "¿Lo tengo?"). */
  openRow?: { spreadsheetId: string; tabTitle: string; rowNumber: number } | null;
  onOpenRowDone?: () => void;
}

export const SheetViewer: React.FC<SheetViewerProps> = ({
  token,
  folder,
  folderFiles,
  refreshSignal,
  onAuthExpired,
  onGoToUpload,
  onRefreshFolder,
  driveStrip,
  openRow,
  onOpenRowDone,
}) => {
  // Remember the last Sheet chosen between visits.
  const [selectedFileId, setSelectedFileIdState] = useState<string>(() => {
    if (openRow?.spreadsheetId) return openRow.spreadsheetId;
    try {
      return localStorage.getItem(LAST_FILE_KEY) || "";
    } catch {
      return "";
    }
  });
  const setSelectedFileId = (id: string) => {
    setSelectedFileIdState(id);
    try {
      if (id) localStorage.setItem(LAST_FILE_KEY, id);
    } catch {
      // ignore
    }
  };
  const [sheetMeta, setSheetMeta] = useState<SheetMetadata | null>(null);
  const [selectedTab, setSelectedTab] = useState<string>(openRow?.tabTitle || "");
  const [rows, setRows] = useState<string[][]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Height of the sticky Sheet/tab bar, so the column headers stick below it.
  const stickyBarRef = React.useRef<HTMLDivElement | null>(null);
  const [stickyBarH, setStickyBarH] = useState(0);
  useEffect(() => {
    const el = stickyBarRef.current;
    if (!el) return;
    const update = () => setStickyBarH(el.offsetHeight);
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  });

  // Per-column filters: click a header to search in that column only.
  const [columnFilters, setColumnFilters] = useState<Record<number, string>>({});
  const [openFilterCol, setOpenFilterCol] = useState<number | null>(null);
  // Sort by one column: click the arrows in a header (ascending → descending → off).
  const [sort, setSort] = useState<{ col: number; dir: "asc" | "desc" } | null>(null);

  useEffect(() => {
    setColumnFilters({});
    setOpenFilterCol(null);
    setSort(null);
  }, [selectedFileId, selectedTab]);

  // Row being edited (sheet row number + the values shown in the table).
  const [editingRow, setEditingRow] = useState<{ rowNumber: number | null; row: string[] } | null>(null);
  /** Photo of a "Vista Previa" cell shown big, with its stock, cost, colour and PVP to change. */
  const [bigPhoto, setBigPhoto] = useState<{ url: string; rowNumber: number; title: string } | null>(null);

  // Coming from "¿Lo tengo?": open the row's editor once its tab is on screen.
  const [pendingRow, setPendingRow] = useState(openRow || null);
  useEffect(() => {
    if (!pendingRow || loading || !sheetMeta) return;
    if (sheetMeta.spreadsheetId !== pendingRow.spreadsheetId || selectedTab !== pendingRow.tabTitle) return;
    if (rows.length === 0) return;
    setPendingRow(null);
    onOpenRowDone?.();
    const row = rows[pendingRow.rowNumber - 1];
    if (row) setEditingRow({ rowNumber: pendingRow.rowNumber, row });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingRow, loading, sheetMeta, selectedTab, rows]);

  // ✨ in the Nombre / Descripción headers: the AI rewrites the whole column.
  const aiEnabled = useAiEnabled();
  const [bulkAi, setBulkAi] = useState<{
    col: number;
    header: string;
    done: number;
    total: number;
    failed: number;
    running: boolean;
    lastError?: string;
  } | null>(null);
  const bulkStop = React.useRef(false);

  const fillColumnWithAi = async (
    col: number,
    target: SuggestTarget,
    targets: Array<{ row: string[]; rowNumber: number }>
  ) => {
    if (!sheetMeta || !selectedTab || targets.length === 0) return;
    const header = headers[col] || t("Columna {n}", { n: col + 1 });
    const local = !aiEnabled || alwaysLocal(target);
    const ok = window.confirm(
      local
        ? t("Se va a escribir «{col}» en {n} filas reconociendo su foto, sin IA. Lo que haya ahora en esa columna se sustituye. ¿Continuar?", {
            col: header,
            n: targets.length,
          })
        : t("La IA va a escribir «{col}» en {n} filas, a partir de sus datos y su foto. Lo que haya ahora en esa columna se sustituye. ¿Continuar?", {
            col: header,
            n: targets.length,
          })
    );
    if (!ok) return;
    const spreadsheetId = sheetMeta.spreadsheetId;
    const tab = selectedTab;
    bulkStop.current = false;
    setBulkAi({ col, header, done: 0, total: targets.length, failed: 0, running: true });
    let failed = 0;
    for (let k = 0; k < targets.length; k++) {
      if (bulkStop.current) break;
      const { row, rowNumber } = targets[k];
      try {
        const fields: Record<string, string> = {};
        headers.forEach((h, i) => {
          const v = String(row[i] ?? "").trim();
          if (h.trim() && v) fields[h.trim()] = v;
        });
        const photoCell = row.find((v) => isImageFormula(String(v ?? "")));
        const link = photoCell
          ? cellUrl(String(photoCell))
          : String(row.find((v) => /^https?:\/\//i.test(String(v ?? "").trim())) ?? "");
        let photo: Blob | null = null;
        const id = link ? driveFileId(link) : null;
        if (id) {
          const res = await fetch(`https://www.googleapis.com/drive/v3/files/${id}?alt=media`, {
            headers: { Authorization: `Bearer ${token}` },
          }).catch(() => null);
          if (res?.status === 401) throw new WorkspaceAuthError(t("Tu sesión de Google expiró. Vuelve a iniciar sesión para continuar."));
          if (res?.ok) photo = await res.blob();
        }
        const text = await (local ? suggestLocally : suggestWithAi)(target, {
          fields,
          current: String(row[col] ?? ""),
          photo,
          photoUrl: !photo && /^https?:/i.test(link) ? imageSrc(link, 1280) : undefined,
        });
        await updateSheetRowCells(token, spreadsheetId, tab, rowNumber, { [col]: text });
        // Show it in the table right away.
        setRows((prev) =>
          prev.map((r, i) => {
            if (i !== rowNumber - 1) return r;
            const copy = [...r];
            while (copy.length <= col) copy.push("");
            copy[col] = text;
            return copy;
          })
        );
      } catch (err) {
        if (err instanceof WorkspaceAuthError) {
          setBulkAi((b) => (b ? { ...b, running: false } : b));
          onAuthExpired();
          return;
        }
        failed++;
        const msg = err instanceof Error ? err.message : String(err);
        setBulkAi((b) => (b ? { ...b, failed, lastError: msg } : b));
      }
      setBulkAi((b) => (b ? { ...b, done: k + 1 } : b));
    }
    setBulkAi((b) => (b ? { ...b, running: false } : b));
  };

  const reloadCurrentTab = async () => {
    if (!sheetMeta || !selectedTab) return;
    try {
      setRows(await readSheetTabRowsForDisplay(token, sheetMeta.spreadsheetId, selectedTab));
    } catch (err) {
      if (err instanceof Error && err.name === "WorkspaceAuthError") onAuthExpired();
    }
  };

  const toggleSort = (col: number) =>
    setSort((s) =>
      !s || s.col !== col
        ? { col, dir: "asc" }
        : s.dir === "asc"
        ? { col, dir: "desc" }
        : null
    );

  const setColumnFilter = (col: number, value: string) =>
    setColumnFilters((prev) => {
      const next = { ...prev };
      if (value) next[col] = value;
      else delete next[col];
      return next;
    });

  useEffect(() => {
    if (folderFiles.length === 0) {
      setSelectedFileId("");
      setSheetMeta(null);
      setSelectedTab("");
      setRows([]);
      return;
    }
    const exists = folderFiles.some((f) => f.id === selectedFileId);
    if (!exists) {
      setSelectedFileId(folderFiles[0].id);
    }
  }, [folderFiles, selectedFileId]);

  const loadSelectedSpreadsheet = async (fileId: string) => {
    if (!fileId) return;
    setLoading(true);
    setError(null);
    try {
      const meta = await getSpreadsheetMetadata(token, fileId);
      setSheetMeta(meta);
      const firstTab = meta.sheets[0]?.title || "";
      const activeTab =
        meta.sheets.some((s) => s.title === selectedTab) && selectedTab
          ? selectedTab
          : firstTab;
      setSelectedTab(activeTab);

      if (activeTab) {
        const data = await readSheetTabRowsForDisplay(token, meta.spreadsheetId, activeTab);
        setRows(data);
      } else {
        setRows([]);
      }
    } catch (err) {
      if (err instanceof Error && err.name === "WorkspaceAuthError") {
        onAuthExpired();
        return;
      }
      setError(
        err instanceof Error
          ? err.message
          : t("No se pudo cargar este archivo de Google Sheets.")
      );
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (selectedFileId) {
      loadSelectedSpreadsheet(selectedFileId);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedFileId, refreshSignal]);

  const handleTabChange = async (tabTitle: string) => {
    setSelectedTab(tabTitle);
    if (!sheetMeta) return;
    setLoading(true);
    setError(null);
    try {
      const data = await readSheetTabRowsForDisplay(
        token,
        sheetMeta.spreadsheetId,
        tabTitle
      );
      setRows(data);
    } catch (err) {
      if (err instanceof Error && err.name === "WorkspaceAuthError") {
        onAuthExpired();
        return;
      }
      setError(
        err instanceof Error
          ? err.message
          : t("No se pudieron leer las filas de esta pestaña.")
      );
    } finally {
      setLoading(false);
    }
  };

  if (folderFiles.length === 0) {
    return (
      <div className="bg-white border border-stone-200 rounded-2xl sm:rounded-xl overflow-hidden">
        {driveStrip}
        <div className="p-6 sm:p-10 text-center">
          <BeaverMascot
            variant="collector"
            className="w-28 h-28 sm:w-32 sm:h-32 mx-auto mb-4 rounded-xl border border-stone-200"
          />
          <h2 className="text-base font-semibold text-stone-900 mb-1.5 font-display">
            {t("Aún no hay archivos en tu carpeta MrSheetsCollector")}
          </h2>
          <p className="text-sm text-stone-600 mb-6 max-w-md mx-auto">
            {t("Sube un lote de fotos, añade productos por texto o importa un Google Sheet para crear automáticamente el archivo de cada colección dentro de MrSheetsCollector en Google Drive.")}
          </p>
          <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-center gap-2.5 sm:gap-3">
            <button
              type="button"
              onClick={onGoToUpload}
              className="inline-flex items-center justify-center gap-2 min-h-[44px] px-4 py-2.5 text-sm font-medium text-white bg-emerald-600 rounded-lg hover:bg-emerald-700 transition-colors whitespace-nowrap shrink-0"
            >
              <UploadCloud className="w-4 h-4" />
              <span>{t("Ir a Subir / Importar")}</span>
            </button>
          </div>
        </div>
      </div>
    );
  }

  const headers = rows[0] || [];
  const bodyRows = rows.slice(1);
  /**
   * Columns titled in CAPITALS (OCR, EAN13…) hold internal information: they
   * stay in the sheet and in the row editor, but the list doesn't show them.
   */
  const isInternalColumn = (idx: number) => {
    const h = String(headers[idx] ?? "").trim();
    return /\p{L}/u.test(h) && h === h.toUpperCase() && h !== h.toLowerCase();
  };
  const selectedFile = folderFiles.find((f) => f.id === selectedFileId);
  const activeFilters = Object.entries(columnFilters)
    .map(([col, value]) => [Number(col), normalizeText(value)] as const)
    .filter(([, value]) => value);
  // Keep the real sheet row number (header is row 1) next to each row.
  const filteredRows = bodyRows
    .map((row, i) => ({ row, rowNumber: i + 2 }))
    .filter(({ row }) =>
      activeFilters.every(([col, value]) =>
        normalizeText(String(row[col] ?? "")).includes(value)
      )
    );
  if (sort) {
    const factor = sort.dir === "asc" ? 1 : -1;
    filteredRows.sort((a, b) => {
      const av = String(a.row[sort.col] ?? "").trim();
      const bv = String(b.row[sort.col] ?? "").trim();
      // Empty cells always go last.
      if (!av || !bv) return av ? -1 : bv ? 1 : 0;
      const an = parseSortNumber(av);
      const bn = parseSortNumber(bv);
      if (an !== null && bn !== null) return (an - bn) * factor;
      return av.localeCompare(bv, locale(), { numeric: true, sensitivity: "base" }) * factor;
    });
  }
  const noMatchesText =
    activeFilters.length > 0
      ? t("No hay productos que coincidan con los filtros.")
      : t("No hay productos en esta pestaña.");

  // Icon buttons: the text shows on wide screens, or on hover / keyboard focus.
  const btnLabel =
    "hidden xl:inline group-hover:inline group-focus-visible:inline";
  const iconBtn =
    "group inline-flex items-center justify-center gap-1.5 min-w-[38px] min-h-[38px] px-2.5 text-xs font-medium rounded-lg transition-colors whitespace-nowrap shrink-0";

  const refreshAll = () => {
    onRefreshFolder();
    if (selectedFileId) loadSelectedSpreadsheet(selectedFileId);
  };

  /**
   * Row popups' ← → arrows: the row before/after `rowNumber` in the table as
   * shown (filters and sort applied). Undefined at the ends.
   */
  const neighborRow = (
    rowNumber: number | null,
    step: -1 | 1,
    go: (n: number) => void
  ): (() => void) | undefined => {
    if (rowNumber === null) return undefined;
    const pos = filteredRows.findIndex((r) => r.rowNumber === rowNumber);
    const target = pos < 0 ? undefined : filteredRows[pos + step];
    return target ? () => go(target.rowNumber) : undefined;
  };

  /** Photo popup for a row: its first photo cell and its first text as title. */
  const quickEditFor = (n: number) => {
    const row = rows[n - 1] || [];
    const cells = row.map((v) => String(v ?? "").trim());
    const photoCell = cells.find((v) => isImageFormula(v));
    return {
      url: photoCell ? cellUrl(photoCell) : "",
      rowNumber: n,
      title:
        cells.find((v) => v && !v.startsWith("https://") && !isImageFormula(v)) ||
        t("Fila {n}", { n }),
    };
  };
  return (
    <div className="space-y-4">
      {/* One card: Drive alerts + files + tabs/filter + rows.
          overflow-clip (not hidden) so the sticky bars inside keep working. */}
      <div
        className="bg-white border border-stone-200 rounded-2xl sm:rounded-xl overflow-clip"
        style={{ "--sheet-bar-h": `${stickyBarH}px` } as React.CSSProperties}
      >
        {driveStrip}
        {/* Fixed while scrolling: Sheet and tab dropdowns + actions in one line;
            the column headers below are line 2. */}
        <div
          ref={stickyBarRef}
          className="sticky z-20 bg-white px-3 sm:px-4 py-2 border-b border-stone-200"
          style={{ top: "var(--app-header-h, 0px)" }}
        >
          <div className="flex items-center gap-1.5 sm:gap-2">
            <div className="flex-1 min-w-0 flex items-center gap-1.5">
              {folderFiles.length <= 1 ? (
                // Only one: its name, no dropdown.
                <span
                  className="inline-flex items-center gap-1.5 min-w-0 min-h-[36px] px-1 text-xs font-semibold text-stone-900"
                  title={selectedFile ? displaySheetName(selectedFile.name) : ""}
                >
                  <FileSpreadsheet className="w-3.5 h-3.5 shrink-0 text-emerald-600" />
                  <span className="truncate">{selectedFile ? displaySheetName(selectedFile.name) : t("Sheet")}</span>
                </span>
              ) : (
                <label className="relative flex-1 sm:flex-none min-w-0 sm:max-w-[16rem]">
                  <span className="sr-only">{t("Sheet")}</span>
                  <FileSpreadsheet className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-emerald-600" />
                  <select
                    value={selectedFileId ?? ""}
                    onChange={(e) => setSelectedFileId(e.target.value)}
                    title={selectedFile ? displaySheetName(selectedFile.name) : t("Sheet")}
                    className="w-full min-h-[36px] pl-8 pr-7 text-xs font-semibold text-stone-900 bg-stone-50 hover:bg-stone-100 border border-stone-200 rounded-lg appearance-none truncate focus:outline-none focus:ring-2 focus:ring-emerald-500/30 cursor-pointer"
                  >
                    {!selectedFileId && <option value="">{t("Elige un Sheet")}</option>}
                    {folderFiles.map((file) => (
                      <option key={file.id} value={file.id}>
                        {displaySheetName(file.name)}
                      </option>
                    ))}
                  </select>
                  <ChevronDown className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-stone-400" />
                </label>
              )}
              <span className="text-stone-300 text-xs select-none" aria-hidden="true">/</span>
              {(sheetMeta?.sheets.length ?? 0) <= 1 ? (
                // Only one: its name, no dropdown.
                <span
                  className="inline-flex items-center gap-1.5 min-w-0 min-h-[36px] px-1 text-xs font-medium text-stone-800"
                  title={selectedTab}
                >
                  <Bookmark className="w-3.5 h-3.5 shrink-0 text-stone-500" />
                  <span className="truncate">{selectedTab || "…"}</span>
                </span>
              ) : (
                <label className="relative flex-1 sm:flex-none min-w-0 sm:max-w-[13rem]">
                  <span className="sr-only">{t("Pestaña")}</span>
                  <Bookmark className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-stone-500" />
                  <select
                    value={selectedTab}
                    onChange={(e) => handleTabChange(e.target.value)}
                    disabled={!sheetMeta || sheetMeta.sheets.length === 0}
                    title={selectedTab || t("Pestaña")}
                    className="w-full min-h-[36px] pl-8 pr-7 text-xs font-medium text-stone-800 bg-stone-50 hover:bg-stone-100 border border-stone-200 rounded-lg appearance-none truncate focus:outline-none focus:ring-2 focus:ring-emerald-500/30 cursor-pointer disabled:opacity-50"
                  >
                    {!selectedTab && <option value="">{t("Pestaña")}</option>}
                    {sheetMeta?.sheets.map((sheet) => (
                      <option key={sheet.sheetId} value={sheet.title}>
                        {sheet.title}
                      </option>
                    ))}
                  </select>
                  <ChevronDown className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-stone-400" />
                </label>
              )}
            </div>

            {activeFilters.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  setColumnFilters({});
                  setOpenFilterCol(null);
                }}
                title={t("Quitar todos los filtros")}
                className={`${iconBtn} min-h-[36px] text-amber-900 bg-amber-50 border border-amber-200 hover:bg-amber-100`}
              >
                <X className="w-3.5 h-3.5 shrink-0" />
                <span>
                  {activeFilters.length === 1
                    ? t("1 filtro")
                    : t("{n} filtros", { n: activeFilters.length })}
                </span>
              </button>
            )}

            <div className="flex items-center gap-1 shrink-0">
              {sheetMeta && (
                <a
                  href={(() => {
                    // Straight to the tab being viewed (#gid=…), not the first one.
                    const safeSheetUrl =
                      safeExternalHref(sheetMeta.spreadsheetUrl) ||
                      `https://docs.google.com/spreadsheets/d/${encodeURIComponent(sheetMeta.spreadsheetId)}/edit`;
                    const tab = sheetMeta.sheets.find((sh) => sh.title === selectedTab);
                    const base = safeSheetUrl.split("#")[0];
                    return tab ? `${base}#gid=${tab.sheetId}` : safeSheetUrl;
                  })()}
                  target="_blank"
                  rel="noopener noreferrer"
                  title={t("Abrir en Google Sheets")}
                  aria-label={t("Abrir en Google Sheets")}
                  className={`${iconBtn} min-h-[36px] text-stone-600 hover:text-emerald-800 hover:bg-emerald-50`}
                >
                  <ExternalLink className="w-3.5 h-3.5 shrink-0" />
                  <span className={btnLabel}>{t("Abrir Sheet")}</span>
                </a>
              )}
              <button
                type="button"
                onClick={refreshAll}
                disabled={loading}
                title={t("Actualizar carpeta y hoja")}
                aria-label={t("Actualizar carpeta y hoja")}
                className={`${iconBtn} min-h-[36px] text-stone-600 hover:text-stone-900 hover:bg-stone-100`}
              >
                <RefreshCw
                  className={`w-3.5 h-3.5 shrink-0 ${loading ? "animate-spin" : ""}`}
                />
                <span className={btnLabel}>{t("Actualizar")}</span>
              </button>
              <button
                type="button"
                onClick={() => setEditingRow({ rowNumber: null, row: [] })}
                disabled={!sheetMeta || !selectedTab || loading}
                title={t("Añadir una fila nueva a esta pestaña")}
                aria-label={t("Nueva fila")}
                className={`${iconBtn} min-h-[36px] text-white bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50`}
              >
                <Plus className="w-3.5 h-3.5 shrink-0" />
                <span className={btnLabel}>{t("Nueva fila")}</span>
              </button>
            </div>
          </div>
        </div>

        {loading ? (
          <div className="p-5 sm:p-6 space-y-3">
            <div className="h-10 bg-stone-100 rounded-lg animate-pulse" />
            <div className="h-10 bg-stone-100 rounded-lg animate-pulse" />
            <div className="h-10 bg-stone-100 rounded-lg animate-pulse" />
          </div>
        ) : error ? (
          <div className="p-6 sm:p-8 text-center">
            <p className="text-sm text-red-700 mb-3">{error}</p>
            <button
              type="button"
              onClick={() =>
                selectedFileId && loadSelectedSpreadsheet(selectedFileId)
              }
              className="min-h-[44px] px-4 py-2 text-xs font-medium text-white bg-stone-900 rounded-lg hover:bg-stone-800 whitespace-nowrap shrink-0"
            >
              {t("Reintentar")}
            </button>
          </div>
        ) : rows.length === 0 ? (
          <div className="p-8 sm:p-10 text-center">
            <p className="text-sm text-stone-600 mb-4">
              {t("La pestaña «{name}» está vacía todavía.", { name: selectedTab })}
            </p>
            <button
              type="button"
              onClick={onGoToUpload}
              className="inline-flex items-center justify-center gap-1.5 min-h-[44px] px-4 py-2 text-xs font-medium text-white bg-emerald-600 rounded-lg hover:bg-emerald-700 whitespace-nowrap shrink-0"
            >
              <UploadCloud className="w-4 h-4" />
              <span>{t("Agregar productos")}</span>
            </button>
          </div>
        ) : (
          <>
            {/* Mobile: no headers, so pick the column to filter */}
            <div
              className="sm:hidden sticky z-10 flex items-center gap-2 px-4 py-2.5 border-b border-stone-200 bg-stone-50"
              style={{ top: "calc(var(--app-header-h, 0px) + var(--sheet-bar-h, 0px))" }}
            >
              <select
                aria-label={t("Columna para filtrar")}
                value={openFilterCol ?? ""}
                onChange={(e) =>
                  setOpenFilterCol(e.target.value === "" ? null : Number(e.target.value))
                }
                className="min-h-[40px] max-w-[45%] px-2 text-sm border border-stone-300 rounded-lg bg-white"
              >
                <option value="">{t("Filtrar por…")}</option>
                {headers.map((h, idx) => isInternalColumn(idx) ? null : (
                  <option key={idx} value={idx}>
                    {h || t("Columna {n}", { n: idx + 1 })}
                    {columnFilters[idx] ? " •" : ""}
                  </option>
                ))}
              </select>
              {openFilterCol !== null && (
                <input
                  type="text"
                  value={columnFilters[openFilterCol] ?? ""}
                  onChange={(e) => setColumnFilter(openFilterCol, e.target.value)}
                  placeholder={t("Buscar en {name}", { name: headers[openFilterCol] || t("columna") })}
                  className="flex-1 min-w-0 min-h-[40px] px-3 text-sm border border-stone-300 rounded-lg focus:outline-none focus:border-emerald-600"
                />
              )}
              <select
                aria-label={t("Ordenar por")}
                value={sort ? `${sort.col}:${sort.dir}` : ""}
                onChange={(e) => {
                  const [col, dir] = e.target.value.split(":");
                  setSort(e.target.value ? { col: Number(col), dir: dir as "asc" | "desc" } : null);
                }}
                className={`min-h-[40px] px-2 text-sm border border-stone-300 rounded-lg bg-white ${
                  openFilterCol !== null ? "w-[38px] shrink-0" : "flex-1 min-w-0"
                }`}
              >
                <option value="">{t("Ordenar por…")}</option>
                {headers.map((h, idx) => {
                  if (isInternalColumn(idx)) return null;
                  const name = h || t("Columna {n}", { n: idx + 1 });
                  return (
                    <React.Fragment key={idx}>
                      <option value={`${idx}:asc`}>{name} ↑</option>
                      <option value={`${idx}:desc`}>{name} ↓</option>
                    </React.Fragment>
                  );
                })}
              </select>
            </div>

            {/* Mobile Card List View (< sm) */}
            <div className="sm:hidden divide-y divide-stone-200">
              {filteredRows.length === 0 ? (
                <div className="px-4 py-8 text-center text-xs text-stone-500">
                  {noMatchesText}
                </div>
              ) : (
                filteredRows.map(({ row, rowNumber }, rIdx) => {
                  const firstUrlIndex = headers.findIndex((_, idx) => {
                    const v = row[idx] ?? "";
                    return typeof v === "string" && /^https:\/\//i.test(safeExternalHref(v));
                  });
                  const photoUrl =
                    firstUrlIndex >= 0 ? safeExternalHref(String(row[firstUrlIndex])) : "";
                  const previewCell = row.find((v) => isImageFormula(String(v ?? "")));
                  const thumbUrl = previewCell
                    ? cellUrl(String(previewCell))
                    : photoUrl;

                  const visiblePairs = headers
                    .map((h, idx) => ({
                      label: h,
                      val: String(row[idx] ?? "").trim(),
                      idx,
                    }))
                    .filter(
                      (p) =>
                        !isInternalColumn(p.idx) &&
                        p.val !== "" &&
                        !p.val.startsWith("https://") &&
                        !/^=IMAGE\(/i.test(p.val)
                    );

                  const headline = visiblePairs[0]?.val || t("Fila {n}", { n: rowNumber });
                  const secondaryPairs = visiblePairs.slice(1);

                  return (
                    <div
                      key={rIdx}
                      role="button"
                      tabIndex={0}
                      onClick={() => setEditingRow({ rowNumber, row })}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") setEditingRow({ rowNumber, row });
                      }}
                      title={t("Editar fila {n}", { n: rowNumber })}
                      className="p-4 space-y-2.5 cursor-pointer active:bg-stone-50"
                    >
                      <div className="flex items-start justify-between gap-3">
                        {thumbUrl && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setBigPhoto({ url: thumbUrl, rowNumber, title: headline });
                            }}
                            onKeyDown={(e) => e.stopPropagation()}
                            title={t("Ver foto en grande")}
                            className="shrink-0 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-500/40"
                          >
                            <img
                              src={imageSrc(thumbUrl, 160)}
                              alt=""
                              loading="lazy"
                              referrerPolicy="no-referrer"
                              onError={(e) => (e.currentTarget.style.display = "none")}
                              className="w-12 h-12 object-cover rounded-lg border border-stone-200 bg-stone-50"
                            />
                          </button>
                        )}
                        <div className="min-w-0 flex-1">
                          <p className="text-sm font-semibold text-stone-900 break-words">
                            {headline}
                          </p>
                          <p className="text-[11px] font-mono-tabular text-stone-500">
                            {t("Fila {n}", { n: rowNumber })}
                            {visiblePairs[0]?.label
                              ? ` · ${visiblePairs[0].label}`
                              : ""}
                          </p>
                        </div>
                        {photoUrl && (
                          <a
                            href={photoUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            onClick={(e) => e.stopPropagation()}
                            className="inline-flex items-center gap-1 min-h-[36px] px-2.5 py-1.5 text-xs font-medium text-emerald-800 bg-emerald-50 rounded-lg whitespace-nowrap shrink-0"
                          >
                            <ImageIcon className="w-3.5 h-3.5" />
                            <span>{t("Ver foto")}</span>
                          </a>
                        )}
                      </div>

                      {secondaryPairs.length > 0 && (
                        <dl className="grid grid-cols-2 gap-x-3 gap-y-2 pt-1 text-xs">
                          {secondaryPairs.map((pair) => (
                            <div key={pair.idx} className="min-w-0">
                              <dt className="text-[11px] text-stone-500 truncate">
                                {pair.label}
                              </dt>
                              <dd
                                className={`text-stone-800 break-words ${
                                  /^\d+([.,]\d+)?$/.test(pair.val)
                                    ? "font-mono-tabular"
                                    : ""
                                }`}
                              >
                                {pair.val}
                              </dd>
                            </div>
                          ))}
                        </dl>
                      )}
                    </div>
                  );
                })
              )}
            </div>

            {bulkAi && (
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2 text-xs border-b border-stone-200 bg-violet-50/60 text-violet-900">
                {bulkAi.running ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                ) : (
                  <Sparkles className="w-3.5 h-3.5 shrink-0" />
                )}
                <span>
                  {bulkAi.running
                    ? t("Rellenando «{col}»: {done} de {total}", {
                        col: bulkAi.header,
                        done: bulkAi.done,
                        total: bulkAi.total,
                      })
                    : t("«{col}»: {ok} filas actualizadas", {
                        col: bulkAi.header,
                        ok: bulkAi.done - bulkAi.failed,
                      })}
                  {bulkAi.failed > 0 && (
                    <span className="text-red-700" title={bulkAi.lastError}>
                      {" · "}
                      {t("{n} con error", { n: bulkAi.failed })}
                    </span>
                  )}
                </span>
                {bulkAi.running && (
                  <div className="h-1 w-24 bg-violet-200 rounded-full overflow-hidden">
                    <div
                      className="h-full bg-violet-600 transition-all"
                      style={{ width: `${(bulkAi.done / Math.max(bulkAi.total, 1)) * 100}%` }}
                    />
                  </div>
                )}
                <button
                  type="button"
                  onClick={() => {
                    if (bulkAi.running) bulkStop.current = true;
                    else setBulkAi(null);
                  }}
                  className="ml-auto font-medium hover:underline"
                >
                  {bulkAi.running ? t("Detener") : t("Cerrar")}
                </button>
              </div>
            )}

            {/* Tablet & Desktop Table View (>= sm) */}
            {/* Its own scroll box (needed for horizontal scroll), as tall as
                the screen below the fixed bars, so the headers stay visible. */}
            <div
              className="hidden sm:block overflow-auto"
              style={{
                maxHeight:
                  "calc(100dvh - var(--app-header-h, 0px) - var(--sheet-bar-h, 0px))",
              }}
            >
              <table className="w-full text-left border-separate border-spacing-0">
                <thead className="sticky top-0 z-10">
                  <tr className="bg-stone-50">
                    {headers.map((header, idx) => {
                      if (isInternalColumn(idx)) return null;
                      const value = columnFilters[idx] ?? "";
                      const isOpen = openFilterCol === idx || Boolean(value);
                      return (
                        <th
                          key={idx}
                          className="px-4 py-2 text-xs font-semibold text-stone-700 whitespace-nowrap align-top bg-stone-50 border-b border-stone-200"
                        >
                          <button
                            type="button"
                            onClick={() =>
                              setOpenFilterCol((c) => (c === idx ? null : idx))
                            }
                            title={t("Buscar en {name}", { name: header || t("esta columna") })}
                            className={`group inline-flex items-center gap-1.5 -mx-1 px-1 py-0.5 rounded hover:bg-stone-200/70 ${
                              value ? "text-emerald-800" : ""
                            }`}
                          >
                            <span>{header || t("Columna {n}", { n: idx + 1 })}</span>
                            <Search
                              className={`w-3 h-3 shrink-0 ${
                                value
                                  ? "text-emerald-600"
                                  : "text-stone-300 group-hover:text-stone-500"
                              }`}
                            />
                          </button>
                          <button
                            type="button"
                            onClick={() => toggleSort(idx)}
                            title={
                              sort?.col === idx && sort.dir === "asc"
                                ? t("Ordenar de mayor a menor")
                                : sort?.col === idx
                                ? t("Quitar orden")
                                : t("Ordenar de menor a mayor")
                            }
                            aria-label={t("Ordenar por {name}", { name: header || t("esta columna") })}
                            aria-pressed={sort?.col === idx}
                            className={`ml-0.5 inline-flex items-center justify-center w-5 h-5 align-middle rounded hover:bg-stone-200/70 ${
                              sort?.col === idx ? "text-emerald-700" : "text-stone-300 hover:text-stone-500"
                            }`}
                          >
                            {sort?.col === idx ? (
                              sort.dir === "asc" ? (
                                <ArrowUp className="w-3 h-3" />
                              ) : (
                                <ArrowDown className="w-3 h-3" />
                              )
                            ) : (
                              <ArrowUpDown className="w-3 h-3" />
                            )}
                          </button>
                          {(() => {
                            const target = suggestTargetFor(header);
                            if (!target || (!aiEnabled && !canSuggestLocally(target))) return null;
                            const useAi = aiEnabled && !alwaysLocal(target);
                            const what =
                              target === "proveedor"
                                ? t("el proveedor")
                                : target === "ean13"
                                ? t("el código EAN-13")
                                : target === "code128"
                                ? t("el código CODE128")
                                : target === "name"
                                ? t("el nombre")
                                : target === "description"
                                ? t("la descripción")
                                : target === "objeto"
                                ? t("el tipo de objeto")
                                : t("el color");
                            const label = useAi
                              ? t("Proponer {what} con IA en toda la columna", { what })
                              : t("Sugerir {what} con la foto en toda la columna (sin IA)", { what });
                            return (
                              <button
                                type="button"
                                onClick={() => void fillColumnWithAi(idx, target, filteredRows)}
                                disabled={Boolean(bulkAi?.running) || filteredRows.length === 0}
                                title={label}
                                aria-label={label}
                                className={`ml-0.5 inline-flex items-center justify-center w-5 h-5 align-middle rounded disabled:opacity-40 ${
                                  useAi
                                    ? "text-violet-400 hover:text-violet-700 hover:bg-violet-100"
                                    : "text-emerald-500 hover:text-emerald-800 hover:bg-emerald-100"
                                }`}
                              >
                                {bulkAi?.running && bulkAi.col === idx ? (
                                  <Loader2 className="w-3 h-3 animate-spin" />
                                ) : useAi ? (
                                  <Sparkles className="w-3 h-3" />
                                ) : (
                                  <Wand2 className="w-3 h-3" />
                                )}
                              </button>
                            );
                          })()}
                          {isOpen && (
                            <input
                              type="text"
                              autoFocus={openFilterCol === idx}
                              value={value}
                              onChange={(e) => setColumnFilter(idx, e.target.value)}
                              onKeyDown={(e) => {
                                if (e.key === "Escape") {
                                  setColumnFilter(idx, "");
                                  setOpenFilterCol(null);
                                }
                              }}
                              placeholder={t("Buscar...")}
                              aria-label={t("Buscar en {name}", { name: header })}
                              className="mt-1.5 block w-full min-w-[7rem] px-2 py-1 text-xs font-normal border border-stone-300 rounded-md bg-white focus:outline-none focus:border-emerald-600"
                            />
                          )}
                        </th>
                      );
                    })}
                  </tr>
                </thead>
                <tbody className="text-xs text-stone-700 [&>tr:not(:last-child)>td]:border-b [&>tr>td]:border-stone-200">
                  {filteredRows.length === 0 ? (
                    <tr>
                      <td
                        colSpan={Math.max(headers.length, 1)}
                        className="px-4 py-8 text-center text-stone-500"
                      >
                        {noMatchesText}
                      </td>
                    </tr>
                  ) : (
                    filteredRows.map(({ row, rowNumber }) => (
                      <tr
                        key={rowNumber}
                        onClick={() => setEditingRow({ rowNumber, row })}
                        title={t("Pulsa para editar la fila {n}", { n: rowNumber })}
                        className="cursor-pointer hover:bg-emerald-50/50"
                      >
                        {headers.map((_, cIdx) => {
                          if (isInternalColumn(cIdx)) return null;
                          const val = row[cIdx] ?? "";
                          const safeRowUrl =
                            typeof val === "string" && val.startsWith("https://")
                              ? safeExternalHref(val)
                              : "";
                          const isUrl = Boolean(safeRowUrl);
                          return (
                            <td
                              key={cIdx}
                              className={`px-4 py-2.5 max-w-[240px] truncate ${
                                cIdx === 0 || /^\d+([.,]\d+)?$/.test(val)
                                  ? "font-mono-tabular"
                                  : ""
                              }`}
                              title={isImageFormula(val) ? cellUrl(val) : val}
                            >
                              {isImageFormula(val) ? (
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setBigPhoto({
                                      url: cellUrl(val),
                                      rowNumber,
                                      title:
                                        row
                                          .map((v) => String(v ?? "").trim())
                                          .find((v) => v && !v.startsWith("https://") && !isImageFormula(v)) ||
                                        t("Fila {n}", { n: rowNumber }),
                                    });
                                  }}
                                  title={t("Ver foto en grande")}
                                  className="block rounded-md cursor-zoom-in focus:outline-none focus:ring-2 focus:ring-emerald-500/40"
                                >
                                  <img
                                    src={imageSrc(cellUrl(val), 120)}
                                    alt=""
                                    loading="lazy"
                                    referrerPolicy="no-referrer"
                                    className="w-10 h-10 object-cover rounded-md border border-stone-200 bg-stone-50"
                                  />
                                </button>
                              ) : isUrl ? (
                                <a
                                  href={safeRowUrl}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  onClick={(e) => e.stopPropagation()}
                                  className="inline-flex items-center gap-1 text-emerald-700 hover:underline font-medium"
                                >
                                  <ImageIcon className="w-3.5 h-3.5 shrink-0" />
                                  <span>{t("Ver foto")}</span>
                                </a>
                              ) : (
                                val || "—"
                              )}
                            </td>
                          );
                        })}
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </>
        )}
      </div>

      {bigPhoto && sheetMeta && (
        <MatchQuickEdit
          key={`photo-${bigPhoto.rowNumber}`}
          onPrev={neighborRow(bigPhoto.rowNumber, -1, (n) => setBigPhoto(quickEditFor(n)))}
          onNext={neighborRow(bigPhoto.rowNumber, 1, (n) => setBigPhoto(quickEditFor(n)))}
          token={token}
          spreadsheetId={sheetMeta.spreadsheetId}
          tabTitle={selectedTab}
          rowNumber={bigPhoto.rowNumber}
          title={bigPhoto.title}
          fotoUrl={bigPhoto.url}
          driveFolderId={folder?.id}
          onAuthExpired={onAuthExpired}
          onClose={() => setBigPhoto(null)}
          onSaved={() => void reloadCurrentTab()}
          onEditAll={() => {
            const n = bigPhoto.rowNumber;
            setBigPhoto(null);
            setEditingRow({ rowNumber: n, row: rows[n - 1] || [] });
          }}
        />
      )}

      {editingRow && sheetMeta && (
        <RowEditorModal
          key={`row-${editingRow.rowNumber ?? "new"}-${headers.length}`}
          onPrev={neighborRow(editingRow.rowNumber, -1, (n) => setEditingRow({ rowNumber: n, row: rows[n - 1] || [] }))}
          onNext={neighborRow(editingRow.rowNumber, 1, (n) => setEditingRow({ rowNumber: n, row: rows[n - 1] || [] }))}
          token={token}
          spreadsheetId={sheetMeta.spreadsheetId}
          tabTitle={selectedTab}
          headers={headers}
          rowNumber={editingRow.rowNumber}
          displayedRow={editingRow.row}
          collectionName={selectedFile ? displaySheetName(selectedFile.name) : ""}
          driveFolderId={folder?.id}
          onAuthExpired={onAuthExpired}
          onClose={() => setEditingRow(null)}
          onSaved={() => {
            // A new row closes; an existing one stays open to keep editing.
            if (editingRow.rowNumber === null) setEditingRow(null);
            void reloadCurrentTab();
          }}
        />
      )}
    </div>
  );
};
