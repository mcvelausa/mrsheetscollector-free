import { useEffect, useState, type ReactNode } from "react";
import {
  Check,
  ChevronRight,
  ExternalLink,
  FolderOpen,
  FolderSync,
  Languages,
  Loader2,
  LogOut,
  Search,
  Settings,
  Smartphone,
  Sparkles,
  Store,
  UploadCloud,
  UserRound,
} from "lucide-react";
import AiProviderSelect from "./AiProviderSelect";
import { getGoogleProjectId, preloadGoogleIdentity, requestGeminiPermission } from "../lib/firebaseAuth";
import { safeExternalHref } from "../lib/driveImage";
import { areDrivePhotosPublic, setDrivePhotosPublic } from "../lib/workspaceApi";
import IphoneAppModal from "./IphoneAppModal";
import type { DriveFolderInfo } from "../types/inventory";
import { DEFAULT_SUPPLIERS, useSuppliersText } from "../lib/suppliers";
import { useSearchFieldsText } from "../lib/searchFields";
import { setLang, t, useLang, type Lang } from "../lib/i18n";
import {
  addGoogleAccountGemini,
  onAiProviderChange,
  getSelectedAiProvider,
  setAiEnabled,
  useAiEnabled,
  useGeminiAccountStatus,
} from "../lib/aiProvider";

interface AdminPageProps {
  email?: string | null;
  folder: DriveFolderInfo | null;
  /** MrSheetsCollector first, then its subfolders. */
  folderOptions: DriveFolderInfo[];
  /** Refreshes the folder list (called when the page opens). */
  onLoadFolders?: () => void;
  onSelectFolder: (folder: DriveFolderInfo, isDefault: boolean) => void;
  folderLoading: boolean;
  fileCount: number;
  onUpload: () => void;
  onOpenFiles: () => void;
  onChangeFolder: () => void;
  onLogout: () => void;
  driveStrip?: ReactNode;
}

const inputClass =
  "w-full px-2.5 text-sm text-stone-800 bg-white border border-stone-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-500/30 focus:border-emerald-600";

function Card({
  icon,
  title,
  children,
  className = "",
}: {
  icon: ReactNode;
  title: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={`bg-white border border-stone-200 rounded-2xl sm:rounded-xl p-4 space-y-3 ${className}`}>
      <h2 className="flex items-center gap-2 text-sm font-semibold text-stone-900 font-display">
        {icon}
        {title}
      </h2>
      {children}
    </section>
  );
}

/** "Administración" page: account, Drive folder, AI, search, suppliers, language. */
export default function AdminPage({
  email,
  folder,
  folderOptions,
  onLoadFolders,
  onSelectFolder,
  folderLoading,
  fileCount,
  onUpload,
  onOpenFiles,
  onChangeFolder,
  onLogout,
  driveStrip,
}: AdminPageProps) {
  const aiEnabled = useAiEnabled();
  const [suppliersText, setSuppliersText] = useSuppliersText();
  const searchFields = useSearchFieldsText();
  const lang = useLang();
  const [showIphone, setShowIphone] = useState(false);
  const [publicPhotos, setPublicPhotos] = useState(() => areDrivePhotosPublic());
  const geminiAccount = useGeminiAccountStatus();
  const [connecting, setConnecting] = useState(false);
  const [provider, setProvider] = useState(getSelectedAiProvider());
  useEffect(() => onAiProviderChange(setProvider), []);
  // Google's permission window must open right on the click.
  useEffect(() => preloadGoogleIdentity(), []);

  useEffect(() => {
    onLoadFolders?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const actionClass =
    "w-full flex items-center gap-2.5 min-h-[44px] px-3 text-sm text-stone-800 bg-stone-50 border border-stone-200 rounded-lg hover:bg-stone-100 transition-colors text-left";

  return (
    <section className="space-y-4 sm:space-y-5">
      <div className="bg-white border border-stone-200 rounded-2xl sm:rounded-xl overflow-hidden">
        {driveStrip}
        <div className="flex items-center gap-2 p-3.5 sm:p-4">
          <Settings className="w-4 h-4 text-emerald-600" />
          <h1 className="text-base font-semibold text-stone-900 font-display">{t("Administración")}</h1>
        </div>
      </div>

      <div className="grid gap-4 sm:gap-5 lg:grid-cols-2 items-start">
        {/* Account and tools */}
        <Card icon={<UserRound className="w-4 h-4 text-emerald-600" />} title={t("Cuenta")}>
          <p className="text-sm text-stone-600 truncate" title={email || t("Cuenta de Google conectada")}>
            {email || t("Cuenta conectada")}
          </p>
          <div className="space-y-2">
            <button type="button" onClick={onUpload} className={actionClass}>
              <UploadCloud className="w-4 h-4 text-emerald-600 shrink-0" />
              <span className="flex-1">{t("Subir / Importar")}</span>
              <ChevronRight className="w-4 h-4 text-stone-400" />
            </button>
            <button type="button" onClick={() => setShowIphone(true)} className={actionClass}>
              <Smartphone className="w-4 h-4 text-emerald-600 shrink-0" />
              <span className="flex-1">{t("App para iPhone")}</span>
              <ChevronRight className="w-4 h-4 text-stone-400" />
            </button>
            <button
              type="button"
              onClick={onLogout}
              className="w-full flex items-center gap-2.5 min-h-[44px] px-3 text-sm text-red-700 border border-red-200 rounded-lg hover:bg-red-50 transition-colors text-left"
            >
              <LogOut className="w-4 h-4 shrink-0" />
              <span>{t("Cerrar sesión")}</span>
            </button>
          </div>
        </Card>

        {/* Drive folder */}
        <Card icon={<FolderSync className="w-4 h-4 text-emerald-600" />} title={t("Carpeta de los Sheets")}>
          {folderLoading && !folder ? (
            <p className="flex items-center gap-2 text-sm text-stone-500">
              <Loader2 className="w-4 h-4 animate-spin text-emerald-600" />
              {t("Conectando Google Drive...")}
            </p>
          ) : folder ? (
            <div className="flex items-center gap-2">
              <a
                href={
                  safeExternalHref(folder.url) ||
                  `https://drive.google.com/drive/folders/${encodeURIComponent(folder.id)}`
                }
                target="_blank"
                rel="noopener noreferrer"
                title={t("Abrir carpeta en Google Drive")}
                className={`${actionClass} flex-1 min-w-0`}
              >
                <FolderOpen className="w-4 h-4 text-emerald-600 shrink-0" />
                <span className="truncate">{folder.name}</span>
                <ExternalLink className="w-3.5 h-3.5 text-stone-400 shrink-0" />
              </a>
              <button
                type="button"
                onClick={onOpenFiles}
                className="shrink-0 min-h-[44px] px-3 font-mono-tabular text-xs text-stone-600 border border-stone-200 rounded-lg hover:text-emerald-700 hover:bg-stone-50"
              >
                {fileCount === 1 ? t("1 archivo") : t("{n} archivos", { n: fileCount })}
              </button>
            </div>
          ) : null}
          {!folderLoading || folder ? (
            <select
              id="admin-sheets-folder"
              aria-label={t("Carpeta de los Sheets")}
              value={folder?.id ?? ""}
              disabled={folderLoading}
              onChange={(e) => {
                const id = e.target.value;
                if (id === "__other__") {
                  onChangeFolder();
                  return;
                }
                const chosen = folderOptions.find((f) => f.id === id);
                if (chosen) onSelectFolder(chosen, id === folderOptions[0]?.id);
              }}
              className={`${inputClass} min-h-[40px] cursor-pointer disabled:opacity-60`}
            >
              {folder && !folderOptions.some((f) => f.id === folder.id) && (
                <option value={folder.id}>{folder.name}</option>
              )}
              {folderOptions.map((f, i) => (
                <option key={f.id} value={f.id}>
                  {i === 0 ? t("{name} (principal)", { name: f.name }) : `↳ ${f.name}`}
                </option>
              ))}
              <option value="__other__">{t("Otra carpeta / nueva carpeta…")}</option>
            </select>
          ) : null}
          <div className="pt-2 border-t border-stone-100 space-y-1.5">
            <label className="flex items-center justify-between gap-3 cursor-pointer select-none">
              <span className="text-xs font-medium text-stone-700">
                {t("Fotos visibles por enlace para vista previa =IMAGE()")}
              </span>
              <input
                type="checkbox"
                role="switch"
                checked={publicPhotos}
                onChange={(e) => {
                  setPublicPhotos(e.target.checked);
                  setDrivePhotosPublic(e.target.checked);
                }}
                className="w-5 h-5 rounded border-stone-300 accent-emerald-600 cursor-pointer shrink-0"
              />
            </label>
            <p className="text-[11px] text-stone-500 leading-snug">
              {t("Activado: al subir fotos se permite verlas con el enlace para que Google Sheets muestre la miniatura en la celda. Desactívalo para mantener las fotos nuevas privadas solo para tu cuenta.")}
            </p>
          </div>
        </Card>

        {/* AI */}
        <Card icon={<Sparkles className="w-4 h-4 text-emerald-600" />} title={t("Inteligencia artificial")}>
          <label className="flex items-center justify-between gap-3 cursor-pointer select-none">
            <span className="text-sm text-stone-700">{aiEnabled ? t("Activada") : t("Desactivada")}</span>
            <input
              type="checkbox"
              role="switch"
              checked={aiEnabled}
              onChange={(e) => setAiEnabled(e.target.checked)}
              className="w-5 h-5 rounded border-stone-300 accent-emerald-600 cursor-pointer"
            />
          </label>
          {aiEnabled ? (
            <AiProviderSelect className="w-full" />
          ) : (
            <p className="text-xs text-stone-500 leading-snug">
              {t("Sin IA: las fotos y el texto se añaden para rellenarlos a mano, las importaciones se mapean por nombre de columna y «¿Lo tengo?» busca por texto, códigos de barras y parecido de la foto.")}
            </p>
          )}

          {/* Gemini with your own Google account (no API key) */}
          <div className="p-3 bg-stone-50 border border-stone-200 rounded-lg space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-stone-800">{t("Gemini con mi cuenta de Google")}</span>
              {geminiAccount.ready ? (
                <span className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-700">
                  <Check className="w-3.5 h-3.5" />
                  {aiEnabled && provider === "google-account" ? t("En uso") : t("Conectada")}
                </span>
              ) : null}
            </div>
            {(!geminiAccount.ready || !aiEnabled || provider !== "google-account") && (
              <button
                type="button"
                disabled={connecting}
                onClick={async () => {
                  setConnecting(true);
                  try {
                    await addGoogleAccountGemini(requestGeminiPermission, getGoogleProjectId());
                  } finally {
                    setConnecting(false);
                  }
                }}
                className="inline-flex items-center justify-center gap-1.5 w-full min-h-[40px] px-3 text-xs font-medium text-white bg-emerald-600 hover:bg-emerald-700 rounded-lg disabled:opacity-60"
              >
                {connecting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Sparkles className="w-3.5 h-3.5" />}
                {geminiAccount.ready ? t("Usar Gemini de mi cuenta") : t("Conectar mi cuenta")}
              </button>
            )}
            {!geminiAccount.ready && geminiAccount.reason && (
              <p className="text-[11px] text-amber-900 bg-amber-50 border border-amber-200 rounded-md p-2 leading-snug break-words">
                {geminiAccount.reason}
              </p>
            )}
            {!geminiAccount.ready && (
              <p className="text-[11px] text-stone-500 leading-snug">
                {t("Usa el tramo gratuito de la API de Gemini con tu inicio de sesión de Google, sin clave. Al pulsar el botón, Google te pide el permiso. Necesita la «Generative Language API» activada en el proyecto de Google Cloud de la app.")}
              </p>
            )}
          </div>
        </Card>

        {/* Language */}
        <Card icon={<Languages className="w-4 h-4 text-emerald-600" />} title={t("Idioma")}>
          <select
            value={lang}
            onChange={(e) => setLang(e.target.value as Lang)}
            aria-label={t("Idioma")}
            className={`${inputClass} min-h-[40px] cursor-pointer`}
          >
            <option value="es">Español</option>
            <option value="en">English</option>
          </select>
        </Card>

        {/* "Buscar por": the columns «¿Lo tengo?» searches */}
        <Card icon={<Search className="w-4 h-4 text-emerald-600" />} title={t("Buscar por")}>
          <div className="flex items-center justify-between gap-2">
            <label htmlFor="admin-search-fields" className="text-xs text-stone-500">
              {t("Columnas en las que busca «¿Lo tengo?»")}
            </label>
            {!searchFields.isAll && (
              <button
                type="button"
                onClick={searchFields.reset}
                className="shrink-0 text-xs font-medium text-emerald-700 hover:text-emerald-900"
              >
                {t("Todas las columnas")}
              </button>
            )}
          </div>
          <textarea
            id="admin-search-fields"
            rows={3}
            value={searchFields.text}
            onChange={(e) => searchFields.setText(e.target.value)}
            placeholder={t("Todas las columnas")}
            className={`${inputClass} py-2 resize-y`}
          />
          <p className="text-xs text-stone-500 leading-snug">
            {searchFields.isAll
              ? t("Columnas de tus Sheets, separadas por comas. Ahora «¿Lo tengo?» busca en todas; si quitas alguna, solo buscará en las que queden.")
              : t("«¿Lo tengo?» solo busca en estas columnas (separadas por comas). Vacío = todas.")}
          </p>
        </Card>

        {/* Suppliers */}
        <Card icon={<Store className="w-4 h-4 text-emerald-600" />} title={t("Proveedores")}>
          <input
            id="admin-suppliers"
            type="text"
            aria-label={t("Proveedores")}
            value={suppliersText}
            onChange={(e) => setSuppliersText(e.target.value)}
            placeholder={DEFAULT_SUPPLIERS}
            className={`${inputClass} min-h-[40px]`}
          />
          <p className="text-xs text-stone-500 leading-snug">
            {t("Separados por comas. El botón de sugerir de la columna «Proveedor» busca estos nombres en la foto del producto.")}
          </p>
        </Card>
      </div>

      {showIphone && <IphoneAppModal onClose={() => setShowIphone(false)} />}
    </section>
  );
}
