import { useEffect, useState } from "react";
import {
  AlertCircle,
  Check,
  ChevronRight,
  Folder,
  FolderOpen,
  FolderPlus,
  HardDrive,
  Loader2,
  RotateCcw,
  Search,
  X,
} from "lucide-react";
import type { DriveFolderInfo } from "../types/inventory";
import {
  createDriveFolder,
  getDefaultCollectorFolder,
  listDriveFolders,
} from "../lib/workspaceApi";
import { safeExternalHref } from "../lib/driveImage";
import { t } from "../lib/i18n";

interface FolderPickerModalProps {
  token: string;
  current: DriveFolderInfo | null;
  /** True when the current folder is a chosen one (not the default). */
  isCustom: boolean;
  onChoose: (folder: DriveFolderInfo) => void;
  onUseDefault: () => void;
  onClose: () => void;
  onAuthExpired: () => void;
}

const ROOT: DriveFolderInfo = {
  id: "root",
  name: "",
  url: "https://drive.google.com/drive/my-drive",
};

/** Browse Google Drive and choose the folder where the collection Sheets are. */
export default function FolderPickerModal({
  token,
  current,
  isCustom,
  onChoose,
  onUseDefault,
  onClose,
  onAuthExpired,
}: FolderPickerModalProps) {
  // Path from My Drive to the folder being browsed.
  const [path, setPath] = useState<DriveFolderInfo[]>([ROOT]);
  const [search, setSearch] = useState("");
  const [folders, setFolders] = useState<DriveFolderInfo[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [newName, setNewName] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);

  // Start inside MrSheetsCollector, where your collection folders live.
  useEffect(() => {
    let cancelled = false;
    getDefaultCollectorFolder(token)
      .then((f) => !cancelled && setPath((p) => (p.length === 1 ? [ROOT, f] : p)))
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [token]);

  const createFolder = async () => {
    const name = newName?.trim();
    if (!name) return;
    setCreating(true);
    setError(null);
    try {
      const created = await createDriveFolder(token, name, browsing.id);
      setNewName(null);
      setPath((p) => [...p, created]);
      setReloadKey((k) => k + 1);
    } catch (err) {
      if (err instanceof Error && err.name === "WorkspaceAuthError") {
        onAuthExpired();
        return;
      }
      setError(err instanceof Error ? err.message : t("No se pudo crear la carpeta «{name}»", { name }));
    } finally {
      setCreating(false);
    }
  };

  const browsing = path[path.length - 1];
  const query = search.trim();

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    const timer = setTimeout(
      () => {
        listDriveFolders(token, browsing.id, query || undefined)
          .then((list) => !cancelled && setFolders(list))
          .catch((err) => {
            if (cancelled) return;
            if (err instanceof Error && err.name === "WorkspaceAuthError") {
              onAuthExpired();
              return;
            }
            setError(err instanceof Error ? err.message : t("No se pudieron listar las carpetas de Google Drive"));
          })
          .finally(() => !cancelled && setLoading(false));
      },
      query ? 300 : 0
    );
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token, browsing.id, query, reloadKey]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  const open = (folder: DriveFolderInfo) => {
    setSearch("");
    setPath((p) => (query ? [ROOT, folder] : [...p, folder]));
  };

  const folderName = (f: DriveFolderInfo) => (f.id === "root" ? t("Mi unidad") : f.name);
  const isCurrent = current?.id === browsing.id;

  return (
    <div
      className="fixed inset-0 z-50 bg-stone-900/50 flex items-end sm:items-center justify-center p-0 sm:p-4"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="folder-picker-title"
        onClick={(e) => e.stopPropagation()}
        className="bg-white border-t sm:border border-stone-200 rounded-t-3xl sm:rounded-xl w-full max-w-lg max-h-[88dvh] flex flex-col overflow-hidden shadow-lg"
      >
        <div className="px-5 py-3.5 border-b border-stone-200 flex items-center justify-between gap-2 shrink-0">
          <h2
            id="folder-picker-title"
            className="text-base font-semibold text-stone-900 flex items-center gap-2 font-display"
          >
            <FolderOpen className="w-4 h-4 text-emerald-600" />
            {t("Carpeta de los Sheets")}
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label={t("Cerrar")}
            className="min-w-[40px] min-h-[40px] flex items-center justify-center text-stone-500 hover:text-stone-900 rounded-lg hover:bg-stone-100"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="px-5 pt-3.5 pb-2.5 space-y-2.5 shrink-0">
          {current && (
            <p className="text-xs text-stone-600">
              {t("Ahora:")}{" "}
              <a
                href={
                  safeExternalHref(current.url) ||
                  `https://drive.google.com/drive/folders/${encodeURIComponent(current.id)}`
                }
                target="_blank"
                rel="noopener noreferrer"
                className="font-semibold text-emerald-800 hover:underline"
              >
                {current.name}
              </a>
            </p>
          )}
          <div className="relative">
            <Search className="w-4 h-4 text-stone-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={t("Buscar carpeta por nombre...")}
              aria-label={t("Buscar carpeta por nombre...")}
              className="w-full min-h-[40px] pl-9 pr-3 text-base sm:text-sm border border-stone-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-500/30 focus:border-emerald-600"
            />
          </div>
          {!query && (
            <nav aria-label={t("Ruta")} className="flex flex-wrap items-center gap-0.5 text-xs">
              {path.map((f, i) => (
                <span key={f.id + i} className="inline-flex items-center gap-0.5">
                  {i > 0 && <ChevronRight className="w-3.5 h-3.5 text-stone-400" />}
                  <button
                    type="button"
                    onClick={() => setPath((p) => p.slice(0, i + 1))}
                    disabled={i === path.length - 1}
                    className="inline-flex items-center gap-1 px-1.5 py-1 rounded-md text-stone-700 hover:bg-stone-100 disabled:font-semibold disabled:text-stone-900 disabled:hover:bg-transparent"
                  >
                    {i === 0 && <HardDrive className="w-3.5 h-3.5" />}
                    {folderName(f)}
                  </button>
                </span>
              ))}
            </nav>
          )}
        </div>

        {!query && (
          <div className="px-5 pb-2.5 shrink-0">
            {newName === null ? (
              <button
                type="button"
                onClick={() => setNewName("")}
                className="inline-flex items-center gap-1.5 min-h-[36px] px-3 text-xs font-medium text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-lg hover:bg-emerald-100"
              >
                <FolderPlus className="w-3.5 h-3.5" />
                {t("Nueva carpeta aquí")}
              </button>
            ) : (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void createFolder();
                }}
                className="flex items-center gap-2"
              >
                <FolderPlus className="w-4 h-4 text-emerald-600 shrink-0" />
                <input
                  type="text"
                  autoFocus
                  value={newName}
                  disabled={creating}
                  onChange={(e) => setNewName(e.target.value)}
                  onKeyDown={(e) => e.key === "Escape" && (e.stopPropagation(), setNewName(null))}
                  placeholder={t("Nombre de la carpeta")}
                  aria-label={t("Nombre de la carpeta")}
                  className="flex-1 min-w-0 min-h-[38px] px-3 text-base sm:text-sm border border-stone-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-500/30 focus:border-emerald-600"
                />
                <button
                  type="submit"
                  disabled={creating || !newName.trim()}
                  className="inline-flex items-center gap-1.5 min-h-[38px] px-3 text-xs font-medium text-white bg-emerald-600 rounded-lg hover:bg-emerald-700 disabled:opacity-50"
                >
                  {creating ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Check className="w-3.5 h-3.5" />}
                  {t("Crear")}
                </button>
                <button
                  type="button"
                  onClick={() => setNewName(null)}
                  disabled={creating}
                  aria-label={t("Cancelar")}
                  className="min-w-[38px] min-h-[38px] flex items-center justify-center text-stone-500 hover:text-stone-900 rounded-lg hover:bg-stone-100"
                >
                  <X className="w-4 h-4" />
                </button>
              </form>
            )}
          </div>
        )}

        <div className="flex-1 min-h-[12rem] overflow-y-auto border-y border-stone-200">
          {loading ? (
            <div className="flex items-center justify-center gap-2 py-10 text-sm text-stone-500">
              <Loader2 className="w-4 h-4 animate-spin text-emerald-600" />
              {t("Cargando carpetas...")}
            </div>
          ) : error ? (
            <p className="m-4 flex items-start gap-2 text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2">
              <AlertCircle className="w-4 h-4 shrink-0" />
              {error}
            </p>
          ) : folders.length === 0 ? (
            <p className="py-10 text-center text-sm text-stone-500">
              {query ? t("Ninguna carpeta coincide con «{name}».", { name: query }) : t("No hay subcarpetas aquí.")}
            </p>
          ) : (
            <ul className="divide-y divide-stone-100">
              {folders.map((f) => (
                <li key={f.id}>
                  <button
                    type="button"
                    onClick={() => open(f)}
                    className="w-full flex items-center gap-2.5 min-h-[44px] px-5 text-sm text-left text-stone-800 hover:bg-stone-50"
                  >
                    <Folder className="w-4 h-4 text-amber-500 shrink-0" />
                    <span className="flex-1 truncate">{f.name}</span>
                    {current?.id === f.id && <Check className="w-4 h-4 text-emerald-600 shrink-0" />}
                    <ChevronRight className="w-4 h-4 text-stone-300 shrink-0" />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="px-5 py-3.5 flex flex-col-reverse sm:flex-row sm:items-center justify-between gap-2.5 shrink-0">
          {isCustom ? (
            <button
              type="button"
              onClick={onUseDefault}
              className="inline-flex items-center justify-center gap-1.5 min-h-[42px] px-3 text-xs font-medium text-stone-700 bg-white border border-stone-300 rounded-lg hover:bg-stone-50"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              {t("Volver a MrSheetsCollector")}
            </button>
          ) : (
            <span />
          )}
          <button
            type="button"
            onClick={() => onChoose(browsing)}
            disabled={Boolean(query) || browsing.id === "root" || isCurrent}
            className="inline-flex items-center justify-center gap-1.5 min-h-[42px] px-4 text-sm font-medium text-white bg-emerald-600 rounded-lg hover:bg-emerald-700 disabled:opacity-50"
          >
            <Check className="w-4 h-4" />
            {browsing.id === "root" || query
              ? t("Entra en una carpeta para elegirla")
              : isCurrent
              ? t("Es la carpeta actual")
              : t("Usar «{name}»", { name: browsing.name })}
          </button>
        </div>
      </div>
    </div>
  );
}
