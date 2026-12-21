import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  Upload,
  UploadCloud,
  Camera,
  FileSpreadsheet,
  FolderOpen,
  Plus,
  Trash2,
  ExternalLink,
  Image as ImageIcon,
  CheckCircle2,
  AlertCircle,
  Loader2,
  TableProperties,
  Search,
  SearchCheck,
  FileText,
  RefreshCw,
  Check,
  X,
  Layers,
  Bookmark,
  Coins,
  Link2,
  Save,
  Sparkles,
} from "lucide-react";
import {
  BatchItem,
  CategoryDefinition,
  DriveFolderInfo,
  FolderSpreadsheetFile,
  SheetMetadata,
} from "./types/inventory";
import {
  loadSavedCategories,
  saveCategoriesToStorage,
} from "./lib/defaultCategories";
import {
  type AuthUser,
  clearCachedToken,
  getGoogleProjectId,
  googleSignIn,
  googleSignInDirect,
  initAuth,
  logout,
} from "./lib/firebaseAuth";
import {
  buildCollectionSpreadsheetName,
  ensureCategoryTabAndAppend,
  ensureFotosSubfolder,
  ensureMrSheetsCollectorFolder,
  getChosenFolder,
  getDefaultCollectorFolder,
  listDriveFolders,
  setChosenFolder,
  displaySheetName,
  extractSpreadsheetId,
  findOrCreateCategorySpreadsheet,
  getSpreadsheetMetadata,
  listAppSpreadsheets,
  loadAllCollectionsCatalog,
  listSpreadsheetsInFolder,
  readSheetTabRows,
  uploadPhotoToDrive,
  WorkspaceAuthError,
  WorkspaceServiceDisabledError,
} from "./lib/workspaceApi";
import { SignedOutScreen } from "./components/SignedOutScreen";
import { ConfirmSyncModal } from "./components/ConfirmSyncModal";
import { SheetViewer } from "./components/SheetViewer";
import { CollectionChecker } from "./components/CollectionChecker";
import { BeaverMascot } from "./components/BeaverMascot";
import AdminPage from "./components/AdminPage";
import { apiJsonHeaders, setApiAuthToken } from "./lib/apiAuth";
import { safeExternalHref } from "./lib/driveImage";
import { clearImageIndex } from "./lib/imageSearch";
import { clearSearchFieldsMetadata } from "./lib/searchFields";
import { clearSuppliers } from "./lib/suppliers";
import { connectGoogleAccountGemini, isAiBusy, onAiBusyChange } from "./lib/aiProvider";
import FolderPickerModal from "./components/FolderPickerModal";
import PhotoBatchImport from "./components/PhotoBatchImport";
import { aiFetch, aiHeaders, isAiEnabled, useAiEnabled } from "./lib/aiProvider";
import {
  forgetUser,
  getRememberedUser,
  GOOGLE_CACHE_PREFIX,
  idbDelete,
  idbDeletePrefix,
  idbGet,
  idbSet,
  isOnline,
  OFFLINE_TOKEN,
  rememberUser,
  useOnline,
} from "./lib/offline";
import OfflineBanner from "./components/OfflineBanner";
import { clearPendingWrites, flushPendingWrites, usePendingWritesCount } from "./lib/pendingWrites";
import AiSuggestButton from "./components/AiSuggestButton";
import { DESCRIPTION_HEADER, NAME_HEADER } from "./lib/aiSuggest";
import { t, tj } from "./lib/i18n";
import { IMAGE_ACCEPT, isImageFile, safeClientRasterMime, toUsableImage } from "./lib/heic";

const UPLOAD_TARGET_KEY = "mrsheets:uploadTarget";

/** IndexedDB key for the product list that hasn't been saved to Sheets yet. */
const BATCH_STORAGE_KEY = "batchItems";

type ActiveTab = "upload" | "check" | "folder" | "admin";
type InputMode = "photos" | "text" | "sheet";

function base64ToFile(
  base64: string,
  mimeType: string,
  filenameBase: string
): File {
  const byteString = atob(base64);
  const bytes = new Uint8Array(byteString.length);
  for (let i = 0; i < byteString.length; i++) {
    bytes[i] = byteString.charCodeAt(i);
  }
  const cleanMime = safeClientRasterMime(mimeType);
  const ext = cleanMime.includes("png")
    ? "png"
    : cleanMime.includes("webp")
    ? "webp"
    : cleanMime.includes("gif")
    ? "gif"
    : "jpg";
  const safeName =
    filenameBase
      .toLowerCase()
      .replace(/[^a-z0-9]+/gi, "_")
      .replace(/^_+|_+$/g, "")
      .slice(0, 48) || "producto";
  return new File([bytes], `${safeName}.${ext}`, { type: cleanMime });
}

function buildSearchQueryFromCampos(
  campos: Record<string, string | number>,
  fallbackName?: string
): string {
  const skipKeys = new Set([
    "cantidad",
    "stock",
    "precio",
    "estado",
    "notas",
    "ubicacion",
    "fecha",
  ]);
  const parts = Object.entries(campos)
    .filter(([key, val]) => !skipKeys.has(key) && String(val).trim() !== "")
    .map(([, val]) => String(val).trim())
    .slice(0, 4);
  if (parts.length > 0) return parts.join(" ");
  return fallbackName || "";
}

function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = reader.result as string;
      const commaIndex = result.indexOf(",");
      resolve(commaIndex >= 0 ? result.slice(commaIndex + 1) : result);
    };
    reader.onerror = () => reject(new Error(t("No se pudo leer la imagen.")));
    reader.readAsDataURL(file);
  });
}

export default function App() {
  const [isCheckingAuth, setIsCheckingAuth] = useState(true);
  const [needsAuth, setNeedsAuth] = useState(true);
  const [token, setToken] = useState<string | null>(null);
  const [user, setUser] = useState<AuthUser | null>(null);
  const [isLoggingIn, setIsLoggingIn] = useState(false);
  const [authNotice, setAuthNotice] = useState<string | null>(null);

  const [activeTab, setActiveTab] = useState<ActiveTab>("check");
  // The AI working in the background: a sparkle on the Administración tab.
  const [aiBusy, setAiBusy] = useState(isAiBusy());
  useEffect(() => onAiBusyChange(setAiBusy), []);

  // Signed in with Google: if the account can use Gemini, the AI uses it.
  useEffect(() => {
    void connectGoogleAccountGemini(token && token !== OFFLINE_TOKEN ? token : null, getGoogleProjectId());
  }, [token]);
  /** Row to open in the Sheets screen's editor (from "¿Lo tengo?"). */
  const [openRowRequest, setOpenRowRequest] = useState<{
    spreadsheetId: string;
    tabTitle: string;
    rowNumber: number;
  } | null>(null);
  const [inputMode, setInputMode] = useState<InputMode>("photos");
  const [categories, setCategories] = useState<CategoryDefinition[]>(() =>
    loadSavedCategories()
  );
  const [forcedCategory, setForcedCategory] = useState<string>("auto");

  // Google Drive "inventarioIA" folder state
  const [inventarioFolder, setInventarioFolder] =
    useState<DriveFolderInfo | null>(null);
  const [folderFiles, setFolderFiles] = useState<FolderSpreadsheetFile[]>([]);
  const [folderLoading, setFolderLoading] = useState(false);
  const [folderError, setFolderError] = useState<string | null>(null);
  const [disabledApiInfo, setDisabledApiInfo] = useState<{
    message: string;
    activationUrl: string;
    projectNumber: string;
  } | null>(null);
  const [sheetRefreshSignal, setSheetRefreshSignal] = useState(0);

  // Source Google Sheet reader state
  const [recentSheets, setRecentSheets] = useState<
    Array<{ id: string; name: string }>
  >([]);
  const [sourceSheetInput, setSourceSheetInput] = useState("");
  const [sourceSheetMeta, setSourceSheetMeta] = useState<SheetMetadata | null>(
    null
  );
  const [sourceTab, setSourceTab] = useState("");
  const [defaultImportTab, setDefaultImportTab] = useState("");
  const [tabCollectionMap, setTabCollectionMap] = useState<
    Record<string, string>
  >({});
  const [tabTargetNameMap, setTabTargetNameMap] = useState<
    Record<string, string>
  >({});
  const [loadingSourceSheet, setLoadingSourceSheet] = useState(false);
  const [importingRows, setImportingRows] = useState(false);
  const [sourceError, setSourceError] = useState<string | null>(null);
  const [importInfoBanner, setImportInfoBanner] = useState<string | null>(null);

  // Image search options during import / text add (disabled by default)
  const [autoSearchImagesOnImport, setAutoSearchImagesOnImport] =
    useState(false);
  const [useReferenceImage, setUseReferenceImage] = useState(false);
  const [referenceImageFile, setReferenceImageFile] = useState<File | null>(
    null
  );
  const [referenceImagePreview, setReferenceImagePreview] = useState<
    string | null
  >(null);
  const [referenceImageUrl, setReferenceImageUrl] = useState("");

  // Text entry state
  const [textInput, setTextInput] = useState("");
  const [analyzingText, setAnalyzingText] = useState(false);
  const [textError, setTextError] = useState<string | null>(null);

  // Batch items & save options
  const [batchItems, setBatchItems] = useState<BatchItem[]>([]);
  const [isDragging, setIsDragging] = useState(false);
  // Photos always go to Drive (Fotos) and show as a thumbnail in the sheet.
  const uploadPhotosToDrive = true;
  const useImageFormula = true;
  /** Sheet the new products are saved to ("" = one sheet per collection). */
  const [targetSheetId, setTargetSheetId] = useState<string>(
    () => {
      const saved = localStorage.getItem(UPLOAD_TARGET_KEY);
      return saved && saved !== "auto" ? saved : "";
    }
  );
  const [showConfirmSync, setShowConfirmSync] = useState(false);
  const [isSyncing, setIsSyncing] = useState(false);
  const [syncBanner, setSyncBanner] = useState<{
    type: "ok" | "error";
    text: string;
  } | null>(null);

  // Per-card image editing
  const [brokenPreviews, setBrokenPreviews] = useState<Record<string, boolean>>(
    {}
  );
  const [imageUrlDrafts, setImageUrlDrafts] = useState<Record<string, string>>(
    {}
  );
  const [linkErrorByItem, setLinkErrorByItem] = useState<Record<string, string>>(
    {}
  );

  const purgeAccountLocalCaches = () => {
    setChosenFolder(null);
    clearSearchFieldsMetadata();
    clearSuppliers();
    try {
      localStorage.removeItem(UPLOAD_TARGET_KEY);
      localStorage.removeItem("mrsheets:addTarget");
      localStorage.removeItem("mrsheets:lastSheetFile");
    } catch {
      // ignore
    }
    setBatchItems((prev) => {
      for (const it of prev) {
        if (it.previewUrl?.startsWith("blob:")) URL.revokeObjectURL(it.previewUrl);
      }
      return [];
    });
    void idbDelete(BATCH_STORAGE_KEY);
    void idbDeletePrefix(GOOGLE_CACHE_PREFIX);
    void clearPendingWrites();
    void clearImageIndex();
    if (typeof caches !== "undefined") {
      void caches.delete("mrsheets-photos-v1").catch(() => {});
    }
    setInventarioFolder(null);
    setFolderFiles([]);
    setRecentSheets([]);
    setSourceSheetMeta(null);
  };

  const applySignedInSession = (signedInUser: AuthUser, accessToken: string) => {
    const prevEmail = getRememberedUser()?.email?.trim().toLowerCase() || "";
    const nextEmail = signedInUser.email?.trim().toLowerCase() || "";
    if (prevEmail && prevEmail !== nextEmail) {
      purgeAccountLocalCaches();
    }
    setApiAuthToken(accessToken);
    rememberUser(signedInUser);
    setUser(signedInUser);
    setToken(accessToken);
    setNeedsAuth(false);
  };

  useEffect(() => {
    const unsubscribe = initAuth(
      (signedInUser, accessToken) => {
        applySignedInSession(signedInUser, accessToken);
        setIsCheckingAuth(false);
      },
      () => {
        // No internet: open an offline session with the last account, using
        // the local copy of the Sheets. Google sign-in needs a connection.
        const remembered = getRememberedUser();
        if (!isOnline() && remembered) {
          setUser(remembered);
          setToken(OFFLINE_TOKEN);
          setNeedsAuth(false);
          setIsCheckingAuth(false);
          return;
        }
        if (!isOnline()) {
          setAuthNotice(
            t("Sin conexión. La primera vez necesitas internet para iniciar sesión con Google; después podrás usar la app sin conexión.")
          );
        }
        setUser(null);
        setToken(null);
        setNeedsAuth(true);
        setIsCheckingAuth(false);
      }
    );
    return unsubscribe;
  }, []);

  useEffect(() => {
    saveCategoriesToStorage(categories);
  }, [categories]);

  // Height of the fixed top bar, as --app-header-h, so other sticky bars
  // (e.g. Sheets) can sit right below it.
  const headerRef = useRef<HTMLElement | null>(null);
  useEffect(() => {
    const el = headerRef.current;
    if (!el) return;
    const update = () =>
      document.documentElement.style.setProperty(
        "--app-header-h",
        `${el.offsetHeight}px`
      );
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  });

  // ---- Offline: keep the product list (photos included) across reloads ----
  const online = useOnline();
  const aiEnabled = useAiEnabled();
  const offlineSession = token === OFFLINE_TOKEN;
  const canSaveToSheets = online && !offlineSession;
  const [batchRestored, setBatchRestored] = useState(false);

  useEffect(() => {
    let cancelled = false;
    idbGet<BatchItem[]>(BATCH_STORAGE_KEY).then((stored) => {
      if (cancelled) return;
      if (stored?.length) {
        setBatchItems((current) => {
          const ids = new Set(current.map((i) => i.id));
          const restored = stored
            .filter((i) => !ids.has(i.id))
            .map((i) => ({
              ...i,
              // Work in progress was cut off by the reload.
              status:
                i.status === "analyzing" || i.status === "uploading"
                  ? ("error" as const)
                  : i.status,
              errorMsg:
                i.status === "analyzing"
                  ? t("Se interrumpió el análisis. Bórralo y vuelve a añadirlo.")
                  : i.errorMsg,
              searchingImage: false,
              previewUrl: i.file
                ? URL.createObjectURL(i.file)
                : i.previewUrl?.startsWith("blob:")
                ? undefined
                : i.previewUrl,
            }));
          return [...current, ...restored];
        });
      }
      setBatchRestored(true);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!batchRestored) return;
    const timer = window.setTimeout(() => {
      void idbSet(
        BATCH_STORAGE_KEY,
        batchItems
          .filter((i) => i.status !== "saved")
          .map(({ previewUrl, ...rest }) => ({
            ...rest,
            previewUrl: previewUrl?.startsWith("blob:") ? undefined : previewUrl,
          }))
      );
    }, 400);
    return () => window.clearTimeout(timer);
  }, [batchItems, batchRestored]);

  // Back online: first send the edits made offline, then refresh from Google
  // (real session) so the local copy is fresh.
  const pendingWrites = usePendingWritesCount();
  const [syncingWrites, setSyncingWrites] = useState(false);
  const [syncNotice, setSyncNotice] = useState<string | null>(null);
  const wasOnline = useRef(online);
  useEffect(() => {
    const realSession = Boolean(token && token !== OFFLINE_TOKEN);
    const cameBack = online && !wasOnline.current;
    wasOnline.current = online;
    if (!online || !realSession) return;
    if (pendingWrites === 0) {
      if (cameBack) void refreshInventarioFolder();
      return;
    }
    let cancelled = false;
    setSyncingWrites(true);
    flushPendingWrites(token!)
      .then((r) => {
        if (cancelled) return;
        if (r.authExpired) {
          handleAuthExpired();
          return;
        }
        if (r.sent > 0 || r.failed > 0) {
          setSyncNotice(
            r.failed > 0
              ? t("Se enviaron {n} cambios hechos sin conexión; {m} no se pudieron guardar (la pestaña o la fila ya no existe).", { n: r.sent, m: r.failed })
              : t("Se enviaron a Google Sheets {n} cambios hechos sin conexión.", { n: r.sent })
          );
          void refreshInventarioFolder();
        }
      })
      .finally(() => !cancelled && setSyncingWrites(false));
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [online, token, pendingWrites > 0]);

  const handleAuthExpired = () => {
    clearCachedToken();
    // Keep working with the local copy; the banner offers to reconnect.
    if (getRememberedUser()) {
      setToken(OFFLINE_TOKEN);
      setNeedsAuth(false);
      return;
    }
    setToken(null);
    setNeedsAuth(true);
    setAuthNotice(
      t("Tu sesión de Google Workspace expiró. Inicia sesión de nuevo para continuar.")
    );
  };

  const initializeDriveWorkspace = async (accessToken: string) => {
    setFolderLoading(true);
    setFolderError(null);
    setDisabledApiInfo(null);
    try {
      const [folder, recent] = await Promise.all([
        ensureMrSheetsCollectorFolder(accessToken),
        listAppSpreadsheets(accessToken),
      ]);
      setInventarioFolder(folder);
      setRecentSheets(recent.map((r) => ({ id: r.id, name: r.name })));

      const filesInFolder = await listSpreadsheetsInFolder(
        accessToken,
        folder.id
      );
      setFolderFiles(filesInFolder);

      // Download every collection sheet in the background so they're
      // available offline (the reads are kept in the local copy).
      if (accessToken !== OFFLINE_TOKEN && isOnline()) {
        void loadAllCollectionsCatalog(accessToken, filesInFolder).catch(
          (err) => console.warn("[offline] precarga de sheets", err)
        );
      }
    } catch (err) {
      if (err instanceof WorkspaceAuthError) {
        handleAuthExpired();
        return;
      }
      if (err instanceof WorkspaceServiceDisabledError) {
        setDisabledApiInfo({
          message: err.message,
          activationUrl: err.activationUrl,
          projectNumber: err.projectNumber,
        });
        return;
      }
      setFolderError(
        err instanceof Error
          ? err.message
          : t("No se pudo preparar la carpeta MrSheetsCollector en Google Drive.")
      );
    } finally {
      setFolderLoading(false);
    }
  };

  useEffect(() => {
    if (token && !needsAuth) {
      initializeDriveWorkspace(token);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token, needsAuth]);

  // Administración → change the Drive folder where the Sheets are read from.
  const [showFolderPicker, setShowFolderPicker] = useState(false);
  // MrSheetsCollector and its subfolders, for the quick switch in Administración.
  const [folderOptions, setFolderOptions] = useState<DriveFolderInfo[]>([]);

  const loadFolderOptions = async () => {
    if (!token) return;
    try {
      const main = await getDefaultCollectorFolder(token);
      const subfolders = await listDriveFolders(token, main.id);
      // "Fotos" only holds the photos, it isn't a place for Sheets.
      setFolderOptions([main, ...subfolders.filter((f) => f.name.trim().toLowerCase() !== "fotos")]);
    } catch (err) {
      if (err instanceof WorkspaceAuthError) handleAuthExpired();
      // Otherwise keep the previous list (e.g. offline with nothing cached).
    }
  };

  const switchWorkingFolder = async (chosen: DriveFolderInfo | null) => {
    if (!token) return;
    setShowFolderPicker(false);
    setChosenFolder(chosen);
    setFolderLoading(true);
    setFolderError(null);
    try {
      const folder = chosen ?? (await ensureMrSheetsCollectorFolder(token));
      setInventarioFolder(folder);
      setFolderFiles(await listSpreadsheetsInFolder(token, folder.id));
      setSheetRefreshSignal((n) => n + 1);
      setActiveTab("folder");
      void loadFolderOptions();
    } catch (err) {
      if (err instanceof WorkspaceAuthError) {
        handleAuthExpired();
        return;
      }
      setFolderError(
        err instanceof Error ? err.message : t("No se pudo abrir esa carpeta de Google Drive.")
      );
    } finally {
      setFolderLoading(false);
    }
  };

  const refreshInventarioFolder = async () => {
    if (!token) return;
    setFolderLoading(true);
    try {
      const folder =
        inventarioFolder || (await ensureMrSheetsCollectorFolder(token));
      setInventarioFolder(folder);
      const files = await listSpreadsheetsInFolder(token, folder.id);
      setFolderFiles(files);
      setSheetRefreshSignal((n) => n + 1);
    } catch (err) {
      if (err instanceof WorkspaceAuthError) {
        handleAuthExpired();
      }
    } finally {
      setFolderLoading(false);
    }
  };

  const handleLogin = async () => {
    setIsLoggingIn(true);
    setAuthNotice(null);
    try {
      const result = await googleSignIn();
      applySignedInSession(result.user, result.accessToken);
    } catch (err) {
      setAuthNotice(
        err instanceof Error
          ? err.message
          : t("No se pudo completar el inicio de sesión. Permite las ventanas emergentes e inténtalo de nuevo.")
      );
    } finally {
      setIsLoggingIn(false);
    }
  };

  const handleDirectLogin = async () => {
    setIsLoggingIn(true);
    setAuthNotice(null);
    try {
      const result = await googleSignInDirect();
      applySignedInSession(result.user, result.accessToken);
    } catch (err) {
      setAuthNotice(
        err instanceof Error
          ? err.message
          : t("No se pudo abrir la ventana de Google. Permite ventanas emergentes en tu navegador.")
      );
    } finally {
      setIsLoggingIn(false);
    }
  };

  const handleLogout = async () => {
    const hasUnsavedDrafts = batchItems.some((i) => i.status !== "saved");
    if (
      (pendingWrites > 0 || hasUnsavedDrafts) &&
      !window.confirm(
        t("Tienes cambios pendientes sin enviar a Google Sheets. Si cierras sesión ahora se borrarán de este dispositivo. ¿Cerrar sesión igualmente?")
      )
    ) {
      return;
    }
    await logout();
    setApiAuthToken(null);
    void connectGoogleAccountGemini(null, "");
    forgetUser();
    purgeAccountLocalCaches();
    setToken(null);
    setUser(null);
    setNeedsAuth(true);
  };

  const guessDefaultCollectionForTab = (
    tabTitle: string,
    spreadsheetTitle: string
  ): string => {
    if (
      forcedCategory !== "auto" &&
      categories.some((c) => c.nombre === forcedCategory)
    ) {
      return forcedCategory;
    }
    const tabLower = tabTitle.trim().toLowerCase();
    const sheetLower = spreadsheetTitle.trim().toLowerCase();
    const matched =
      categories.find((c) => {
        const cLower = c.nombre.trim().toLowerCase();
        return tabLower.includes(cLower) || cLower.includes(tabLower);
      }) ||
      categories.find((c) => {
        const cLower = c.nombre.trim().toLowerCase();
        return sheetLower.includes(cLower);
      });
    return matched?.nombre || categories[0]?.nombre || "General";
  };

  const handleSelectReferenceImageFile = async (picked: File) => {
    if (!isImageFile(picked)) return;
    const file = await toUsableImage(picked).catch(() => null);
    if (!file) return;
    if (referenceImagePreview?.startsWith("blob:")) {
      URL.revokeObjectURL(referenceImagePreview);
    }
    setReferenceImageFile(file);
    setReferenceImagePreview(URL.createObjectURL(file));
    setReferenceImageUrl("");
  };

  const clearReferenceImage = () => {
    if (referenceImagePreview?.startsWith("blob:")) {
      URL.revokeObjectURL(referenceImagePreview);
    }
    setReferenceImageFile(null);
    setReferenceImagePreview(null);
    setReferenceImageUrl("");
  };

  // Source Google Sheet inspection
  const handleInspectSourceSheet = async (idOrUrl: string) => {
    if (!token) return;
    const cleanId = extractSpreadsheetId(idOrUrl);
    if (!cleanId) return;
    setLoadingSourceSheet(true);
    setSourceError(null);
    try {
      const meta = await getSpreadsheetMetadata(token, cleanId);
      setSourceSheetMeta(meta);
      setSourceSheetInput(meta.spreadsheetId);
      setSourceTab(
        meta.sheets.length > 1 ? "__ALL__" : meta.sheets[0]?.title || ""
      );
      const nextMap: Record<string, string> = {};
      const nextTabNames: Record<string, string> = {};
      for (const s of meta.sheets) {
        nextMap[s.title] = guessDefaultCollectionForTab(s.title, meta.title);
        nextTabNames[s.title] =
          meta.sheets.length === 1 && defaultImportTab.trim()
            ? defaultImportTab.trim()
            : s.title;
      }
      setTabCollectionMap(nextMap);
      setTabTargetNameMap(nextTabNames);
    } catch (err) {
      if (err instanceof WorkspaceAuthError) {
        handleAuthExpired();
        return;
      }
      setSourceError(
        err instanceof Error
          ? err.message
          : t("No se pudo abrir ese Google Sheet de origen.")
      );
    } finally {
      setLoadingSourceSheet(false);
    }
  };

  const handleImportRowsFromSheet = async () => {
    if (!token || !sourceSheetMeta || !sourceTab) return;
    setImportingRows(true);
    setSourceError(null);
    setImportInfoBanner(null);
    setSyncBanner(null);

    try {
      const tabsToImport =
        sourceTab === "__ALL__"
          ? sourceSheetMeta.sheets.map((s) => s.title)
          : [sourceTab];

      const importedBatch: BatchItem[] = [];
      let totalSkipped = 0;

      for (const tabTitle of tabsToImport) {
        const allRows = await readSheetTabRows(
          token,
          sourceSheetMeta.spreadsheetId,
          tabTitle
        );
        if (allRows.length < 2) {
          if (tabsToImport.length === 1) {
            throw new Error(
              t("La pestaña «{name}» no tiene filas de datos para importar (solo encabezado o vacía).", { name: tabTitle })
            );
          }
          continue;
        }

        const headers = allRows[0];
        const dataRows = allRows
          .slice(1)
          .filter((row) => row.some((cell) => String(cell).trim() !== ""));

        if (dataRows.length === 0) {
          if (tabsToImport.length === 1) {
            throw new Error(
              t("No se encontraron filas con datos en la pestaña «{name}».", { name: tabTitle })
            );
          }
          continue;
        }

        // Enforce 1 tab -> 1 collection chosen by user (never split a tab across two different sheets)
        const targetCollectionForTab =
          tabCollectionMap[tabTitle] ||
          guessDefaultCollectionForTab(tabTitle, sourceSheetMeta.title);
        const tabGroupKey = `${sourceSheetMeta.spreadsheetId}::${tabTitle}`;

        // Without AI the server maps columns by header name; batch AI calls so large sheets stay under server caps.
        const noAi = !isAiEnabled();
        const batchSize = noAi ? 1000 : 150;
        const aggregatedItems: Array<{
          rowIndex: number;
          categoria: string;
          campos: Record<string, string | number>;
          imageUrl?: string;
        }> = [];
        for (let offset = 0; offset < dataRows.length; offset += batchSize) {
          const slice = dataRows.slice(offset, offset + batchSize);
          const res = await (noAi ? fetch : aiFetch)("/api/categorize-rows", {
            method: "POST",
            headers: noAi ? apiJsonHeaders() : aiHeaders(),
            body: JSON.stringify({
              headers,
              rows: slice,
              forcedCategory: targetCollectionForTab,
              categories,
              noAi,
            }),
          });

          const payload = (await res.json()) as {
            items?: Array<{
              rowIndex: number;
              categoria: string;
              campos: Record<string, string | number>;
              imageUrl?: string;
            }>;
            skippedCount?: number;
            error?: string;
          };

          if (!res.ok || !payload.items) {
            throw new Error(
              payload.error ||
                t("Error clasificando las filas de la pestaña «{name}».", { name: tabTitle })
            );
          }

          totalSkipped += payload.skippedCount || 0;
          for (const entry of payload.items) {
            aggregatedItems.push({ ...entry, rowIndex: entry.rowIndex + offset });
          }
        }

        const resolvedTargetTab =
          (tabTargetNameMap[tabTitle] ?? "").trim() ||
          (tabsToImport.length === 1 && defaultImportTab.trim()
            ? defaultImportTab.trim()
            : tabTitle);

        const tabItems: BatchItem[] = aggregatedItems.map((entry, idx) => {
          const hasValidImage = Boolean(
            entry.imageUrl && entry.imageUrl.startsWith("https://")
          );
          return {
            id: `sheet-${Date.now()}-${tabTitle}-${idx}-${Math.random()
              .toString(36)
              .slice(2, 6)}`,
            sourceType: "sheet_row",
            fileName: `${sourceSheetMeta.title} · ${tabTitle} · Fila ${
              entry.rowIndex + 2
            }`,
            mimeType: "text/plain",
            previewUrl: hasValidImage ? entry.imageUrl : undefined,
            searchingImage:
              autoSearchImagesOnImport &&
              !hasValidImage &&
              isOnline() &&
              isAiEnabled(),
            targetTabName: resolvedTargetTab,
            sourceTabGroupKey: tabGroupKey,
            status: "ready",
            categoria: targetCollectionForTab,
            campos: entry.campos,
            imageUrl: entry.imageUrl || "",
            directImageUrl: entry.imageUrl || "",
          };
        });

        importedBatch.push(...tabItems);
      }

      if (importedBatch.length === 0) {
        if (totalSkipped > 0) {
          throw new Error(
            totalSkipped === 1
              ? t("No se importó ningún producto: 1 fila revisada no tenía título.")
              : t("No se importó ningún producto: {n} filas revisadas no tenían título.", { n: totalSkipped })
          );
        }
        throw new Error(
          t("No se encontraron filas con datos en las pestañas seleccionadas.")
        );
      }

      if (totalSkipped > 0) {
        setImportInfoBanner(
          t("Se importaron {n} productos (se omitieron {skipped} filas sin título).", {
            n: importedBatch.length,
            skipped: totalSkipped,
          })
        );
      }

      setBatchItems((prev) => [...importedBatch, ...prev]);

      // Only search images on import when the opt-in checkbox is explicitly enabled
      if (autoSearchImagesOnImport && isAiEnabled()) {
        const missingImageItems = importedBatch.filter((it) => !it.previewUrl);
        if (missingImageItems.length > 0) {
          void (async () => {
            const queue = [...missingImageItems];
            const worker = async () => {
              while (queue.length > 0) {
                const next = queue.shift();
                if (!next) break;
                const q = buildSearchQueryFromCampos(next.campos, next.fileName);
                await attachAutoImageToItem(next.id, q, next.categoria);
              }
            };
            await Promise.all([worker(), worker(), worker()]);
          })();
        }
      }
    } catch (err) {
      if (err instanceof WorkspaceAuthError) {
        handleAuthExpired();
        return;
      }
      setSourceError(
        err instanceof Error
          ? err.message
          : t("Error leyendo y clasificando el Google Sheet.")
      );
    } finally {
      setImportingRows(false);
    }
  };

  const attachAutoImageToItem = async (
    itemId: string,
    query: string,
    collectionName: string
  ) => {
    const cleanQuery = query.trim();
    if (!cleanQuery || !isOnline() || !isAiEnabled()) {
      setBatchItems((prev) =>
        prev.map((it) =>
          it.id === itemId ? { ...it, searchingImage: false } : it
        )
      );
      return;
    }

    setLinkErrorByItem((prev) => {
      const next = { ...prev };
      delete next[itemId];
      return next;
    });
    setBatchItems((prev) =>
      prev.map((it) =>
        it.id === itemId ? { ...it, searchingImage: true } : it
      )
    );

    try {
      let referenceImageBase64 = "";
      let referenceMimeType = "";
      const refUrlTrimmed = safeExternalHref(referenceImageUrl);

      if (useReferenceImage) {
        if (referenceImageFile) {
          referenceImageBase64 = await fileToBase64(referenceImageFile);
          referenceMimeType = referenceImageFile.type || "image/jpeg";
        }
      }

      const res = await aiFetch("/api/find-product-image", {
        method: "POST",
        headers: aiHeaders(),
        body: JSON.stringify({
          query: cleanQuery,
          collectionName,
          ...(useReferenceImage && referenceImageBase64
            ? { referenceImageBase64, referenceMimeType }
            : {}),
          ...(useReferenceImage && refUrlTrimmed
            ? { referenceImageUrl: refUrlTrimmed }
            : {}),
        }),
      });

      const data = (await res.json()) as {
        imageBase64?: string | null;
        mimeType?: string | null;
        sourceUrl?: string | null;
        error?: string;
      };

      if (!res.ok) {
        setLinkErrorByItem((prev) => ({
          ...prev,
          [itemId]: data.error || t("No se pudo buscar la imagen."),
        }));
        setBatchItems((prev) =>
          prev.map((it) =>
            it.id === itemId ? { ...it, searchingImage: false } : it
          )
        );
        return;
      }

      if (data.imageBase64 && data.mimeType) {
        const fetchedFile = base64ToFile(
          data.imageBase64,
          data.mimeType,
          cleanQuery
        );
        const objectUrl = URL.createObjectURL(fetchedFile);
        setBrokenPreviews((prev) => {
          const next = { ...prev };
          delete next[itemId];
          return next;
        });
        setImageUrlDrafts((prev) => {
          const next = { ...prev };
          delete next[itemId];
          return next;
        });
        setBatchItems((prev) =>
          prev.map((it) => {
            if (it.id !== itemId) return it;
            if (it.previewUrl?.startsWith("blob:")) {
              URL.revokeObjectURL(it.previewUrl);
            }
            return {
              ...it,
              file: fetchedFile,
              mimeType: fetchedFile.type,
              previewUrl: objectUrl,
              imageUrl: data.sourceUrl || it.imageUrl || "",
              directImageUrl: "",
              searchingImage: false,
              imageSourceLabel:
                useReferenceImage && (referenceImageFile || refUrlTrimmed)
                  ? t("Buscada con tu imagen de ejemplo")
                  : t("Copia buscada automáticamente"),
            };
          })
        );
      } else {
        setBatchItems((prev) =>
          prev.map((it) =>
            it.id === itemId ? { ...it, searchingImage: false } : it
          )
        );
      }
    } catch (err) {
      setLinkErrorByItem((prev) => ({
        ...prev,
        [itemId]:
          err instanceof Error ? err.message : t("Error buscando la imagen."),
      }));
      setBatchItems((prev) =>
        prev.map((it) =>
          it.id === itemId ? { ...it, searchingImage: false } : it
        )
      );
    }
  };

  const replaceItemWithUploadedFile = async (itemId: string, picked: File) => {
    if (!isImageFile(picked)) return;
    const file = await toUsableImage(picked).catch(() => null);
    if (!file) return;
    const objectUrl = URL.createObjectURL(file);
    setBrokenPreviews((prev) => {
      const next = { ...prev };
      delete next[itemId];
      return next;
    });
    setLinkErrorByItem((prev) => {
      const next = { ...prev };
      delete next[itemId];
      return next;
    });
    setImageUrlDrafts((prev) => {
      const next = { ...prev };
      delete next[itemId];
      return next;
    });
    setBatchItems((prev) =>
      prev.map((it) => {
        if (it.id !== itemId) return it;
        if (it.previewUrl?.startsWith("blob:")) {
          URL.revokeObjectURL(it.previewUrl);
        }
        return {
          ...it,
          file,
          mimeType: file.type || "image/jpeg",
          previewUrl: objectUrl,
          imageUrl: "",
          directImageUrl: "",
          searchingImage: false,
          imageSourceLabel: t("Imagen subida por ti"),
        };
      })
    );
  };

  const handleImageUrlInputChange = (itemId: string, rawUrl: string) => {
    setImageUrlDrafts((prev) => ({ ...prev, [itemId]: rawUrl }));
    setLinkErrorByItem((prev) => {
      const next = { ...prev };
      delete next[itemId];
      return next;
    });

    const trimmed = rawUrl.trim();
    if (!trimmed) {
      setBatchItems((prev) =>
        prev.map((it) => {
          if (it.id !== itemId) return it;
          if (it.previewUrl?.startsWith("blob:")) {
            URL.revokeObjectURL(it.previewUrl);
          }
          return {
            ...it,
            file: undefined,
            previewUrl: undefined,
            imageUrl: "",
            directImageUrl: "",
            imageSourceLabel: undefined,
          };
        })
      );
      return;
    }

    const safeTrimmed = safeExternalHref(trimmed);
    if (safeTrimmed) {
      setBrokenPreviews((prev) => {
        const next = { ...prev };
        delete next[itemId];
        return next;
      });
      setBatchItems((prev) =>
        prev.map((it) => {
          if (it.id !== itemId) return it;
          if (it.previewUrl?.startsWith("blob:")) {
            URL.revokeObjectURL(it.previewUrl);
          }
          return {
            ...it,
            file: undefined,
            previewUrl: safeTrimmed,
            imageUrl: safeTrimmed,
            directImageUrl: safeTrimmed,
            imageSourceLabel: t("Enlace manual"),
          };
        })
      );
    }
  };

  const applyImageLinkToItem = async (itemId: string, rawUrl: string) => {
    const cleanUrl = safeExternalHref(rawUrl);
    if (!cleanUrl) {
      setLinkErrorByItem((prev) => ({
        ...prev,
        [itemId]:
          "Introduce un enlace válido que empiece por https:// o http://",
      }));
      return;
    }

    setLinkErrorByItem((prev) => {
      const next = { ...prev };
      delete next[itemId];
      return next;
    });
    setBatchItems((prev) =>
      prev.map((it) =>
        it.id === itemId ? { ...it, searchingImage: true } : it
      )
    );

    try {
      const res = await fetch("/api/fetch-image-url", {
        method: "POST",
        headers: apiJsonHeaders(),
        body: JSON.stringify({ url: cleanUrl }),
      });

      const data = (await res.json()) as {
        imageBase64?: string | null;
        mimeType?: string | null;
        sourceUrl?: string | null;
      };

      setBrokenPreviews((prev) => {
        const next = { ...prev };
        delete next[itemId];
        return next;
      });

      if (res.ok && data.imageBase64 && data.mimeType) {
        const fetchedFile = base64ToFile(
          data.imageBase64,
          data.mimeType,
          `link_${itemId}`
        );
        const objectUrl = URL.createObjectURL(fetchedFile);
        const finalUrl = safeExternalHref(data.sourceUrl) || cleanUrl;
        setImageUrlDrafts((prev) => ({ ...prev, [itemId]: finalUrl }));
        setBatchItems((prev) =>
          prev.map((it) => {
            if (it.id !== itemId) return it;
            if (it.previewUrl?.startsWith("blob:")) {
              URL.revokeObjectURL(it.previewUrl);
            }
            return {
              ...it,
              file: fetchedFile,
              mimeType: fetchedFile.type,
              previewUrl: objectUrl,
              imageUrl: finalUrl,
              directImageUrl: "",
              searchingImage: false,
              imageSourceLabel: t("Copia desde tu enlace"),
            };
          })
        );
      } else {
        setImageUrlDrafts((prev) => ({ ...prev, [itemId]: cleanUrl }));
        setBatchItems((prev) =>
          prev.map((it) => {
            if (it.id !== itemId) return it;
            if (it.previewUrl?.startsWith("blob:")) {
              URL.revokeObjectURL(it.previewUrl);
            }
            return {
              ...it,
              file: undefined,
              previewUrl: cleanUrl,
              imageUrl: cleanUrl,
              directImageUrl: cleanUrl,
              searchingImage: false,
              imageSourceLabel: t("Enlace manual"),
            };
          })
        );
      }
    } catch {
      setImageUrlDrafts((prev) => ({ ...prev, [itemId]: cleanUrl }));
      setBatchItems((prev) =>
        prev.map((it) => {
          if (it.id !== itemId) return it;
          if (it.previewUrl?.startsWith("blob:")) {
            URL.revokeObjectURL(it.previewUrl);
          }
          return {
            ...it,
            file: undefined,
            previewUrl: cleanUrl,
            imageUrl: cleanUrl,
            directImageUrl: cleanUrl,
            searchingImage: false,
            imageSourceLabel: t("Enlace manual"),
          };
        })
      );
    }
  };

  const processTextLines = async (rawText: string) => {
    const lines = rawText
      .split(/\r?\n/)
      .map((l) => l.trim().slice(0, 1000))
      .filter(Boolean);

    if (lines.length === 0) {
      setTextError(t("Escribe al menos un producto (uno por línea)."));
      return;
    }
    if (lines.length > 200) {
      setTextError(t("Máximo 200 líneas a la vez. Divide la lista en bloques más pequeños."));
      return;
    }

    setTextError(null);
    setSyncBanner(null);

    if (!isAiEnabled()) {
      // No AI: each line becomes a product with its title filled in.
      const catName =
        forcedCategory === "auto" ? categories[0]?.nombre || "" : forcedCategory;
      const catDef = categories.find((c) => c.nombre === catName);
      const titleKey = catDef?.campos.find((f) => f.tipo !== "number")?.key;
      const manualItems: BatchItem[] = lines.map((line, idx) => ({
        id: `text-${Date.now()}-${idx}-${Math.random().toString(36).slice(2, 6)}`,
        sourceType: "text_entry",
        fileName: line,
        mimeType: "text/plain",
        status: "ready",
        targetTabName: defaultImportTab.trim() || undefined,
        categoria: catName,
        campos: titleKey ? { [titleKey]: line } : {},
      }));
      setBatchItems((prev) => [...manualItems, ...prev]);
      setTextInput("");
      return;
    }

    setAnalyzingText(true);

    const cleanDefaultTab = defaultImportTab.trim() || undefined;
    const newItems: BatchItem[] = lines.map((line, idx) => ({
      id: `text-${Date.now()}-${idx}-${Math.random().toString(36).slice(2, 6)}`,
      sourceType: "text_entry",
      fileName: line,
      mimeType: "text/plain",
      status: "analyzing",
      searchingImage: autoSearchImagesOnImport && isOnline() && isAiEnabled(),
      targetTabName: cleanDefaultTab,
      categoria:
        forcedCategory === "auto"
          ? categories[0]?.nombre || ""
          : forcedCategory,
      campos: {},
    }));

    setBatchItems((prev) => [...newItems, ...prev]);

    const queue = [...newItems];
    const worker = async () => {
      while (queue.length > 0) {
        const nextItem = queue.shift();
        if (!nextItem) break;

        try {
          const res = await aiFetch("/api/analyze-text", {
            method: "POST",
            headers: aiHeaders(),
            body: JSON.stringify({
              productQuery: nextItem.fileName,
              forcedCategory,
              categories,
            }),
          });

          const data = (await res.json()) as {
            categoria?: string;
            campos?: Record<string, string | number>;
            error?: string;
          };

          if (!res.ok || !data.categoria) {
            throw new Error(
              data.error || t("No se pudo clasificar el producto.")
            );
          }

          setBatchItems((prev) =>
            prev.map((it) =>
              it.id === nextItem.id
                ? {
                    ...it,
                    status: "ready",
                    categoria: data.categoria!,
                    campos: data.campos || {},
                  }
                : it
            )
          );

          if (autoSearchImagesOnImport && isAiEnabled()) {
            await attachAutoImageToItem(
              nextItem.id,
              nextItem.fileName,
              data.categoria
            );
          }
        } catch (err) {
          const msg =
            err instanceof Error
              ? err.message
              : t("Error analizando el producto.");
          setBatchItems((prev) =>
            prev.map((it) =>
              it.id === nextItem.id
                ? {
                    ...it,
                    status: "error",
                    searchingImage: false,
                    errorMsg: msg,
                  }
                : it
            )
          );
        }
      }
    };

    try {
      await Promise.all([worker(), worker(), worker()]);
      setTextInput("");
    } finally {
      setAnalyzingText(false);
    }
  };

  const handleAddMissingProduct = ({
    queryText,
    file,
  }: {
    queryText?: string;
    file?: File;
  }) => {
    setActiveTab("upload");
    if (file) {
      setInputMode("photos");
      void processFiles([file]);
      return;
    }
    if (queryText?.trim()) {
      setInputMode("text");
      setTextInput(queryText.trim());
      void processTextLines(queryText.trim());
    }
  };

  // Multi-photo upload & analysis (capped at 100 files and 15 MB per file)
  const processFiles = async (files: FileList | File[]) => {
    const MAX_CLIENT_FILE_BYTES = 15 * 1024 * 1024;
    const candidates = Array.from(files)
      .filter((f) => isImageFile(f) && f.size > 0 && f.size <= MAX_CLIENT_FILE_BYTES)
      .slice(0, 100);
    const imageFiles = await Promise.all(
      candidates.map((f) => toUsableImage(f).catch(() => null))
    ).then((list) => list.filter((f): f is File => f !== null && f.size <= 10 * 1024 * 1024));
    if (imageFiles.length === 0) return;

    setSyncBanner(null);

    const cleanDefaultTab = defaultImportTab.trim() || undefined;
    const newItems: BatchItem[] = imageFiles.map((file) => ({
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      sourceType: "photo",
      file,
      fileName: file.name,
      mimeType: file.type || "image/jpeg",
      previewUrl: URL.createObjectURL(file),
      // Without AI the photo is added as is, to fill in by hand.
      status: isAiEnabled() ? "analyzing" : "ready",
      targetTabName: cleanDefaultTab,
      categoria:
        forcedCategory === "auto"
          ? categories[0]?.nombre || ""
          : forcedCategory,
      campos: {},
    }));

    setBatchItems((prev) => [...newItems, ...prev]);
    if (!isAiEnabled()) return;

    const queue = [...newItems];
    const worker = async () => {
      while (queue.length > 0) {
        const nextItem = queue.shift();
        if (!nextItem || !nextItem.file) break;

        try {
          const imageBase64 = await fileToBase64(nextItem.file);
          const res = await aiFetch("/api/analyze", {
            method: "POST",
            headers: aiHeaders(),
            body: JSON.stringify({
              imageBase64,
              mimeType: nextItem.mimeType,
              forcedCategory,
              categories,
            }),
          });

          const data = (await res.json()) as {
            categoria?: string;
            campos?: Record<string, string | number>;
            error?: string;
          };

          if (!res.ok || !data.categoria) {
            throw new Error(data.error || t("Error analizando imagen con IA."));
          }

          setBatchItems((prev) =>
            prev.map((it) =>
              it.id === nextItem.id
                ? {
                    ...it,
                    status: "ready",
                    categoria: data.categoria!,
                    campos: data.campos || {},
                  }
                : it
            )
          );
        } catch (err) {
          const msg =
            err instanceof Error ? err.message : t("Error procesando la foto.");
          setBatchItems((prev) =>
            prev.map((it) =>
              it.id === nextItem.id
                ? { ...it, status: "error", errorMsg: msg }
                : it
            )
          );
        }
      }
    };

    await Promise.all([worker(), worker(), worker()]);
  };

  const updateItemField = (
    itemId: string,
    key: string,
    value: string | number
  ) => {
    setBatchItems((prev) =>
      prev.map((it) =>
        it.id === itemId
          ? { ...it, campos: { ...it.campos, [key]: value } }
          : it
      )
    );
  };

  const updateItemCategory = (itemId: string, newCatName: string) => {
    const targetCat = categories.find((c) => c.nombre === newCatName);
    setBatchItems((prev) => {
      const originItem = prev.find((i) => i.id === itemId);
      const groupKey = originItem?.sourceTabGroupKey;

      return prev.map((it) => {
        const shouldUpdate = groupKey
          ? it.sourceTabGroupKey === groupKey && it.status !== "saved"
          : it.id === itemId;
        if (!shouldUpdate) return it;

        const nextCampos: Record<string, string | number> = {};
        if (targetCat) {
          for (const field of targetCat.campos) {
            if (it.campos[field.key] !== undefined) {
              nextCampos[field.key] = it.campos[field.key];
            } else {
              const isQty = /\b(cantidad|stock|unidades|qty|quantity|ejemplares)\b/i.test(
                `${field.key} ${field.label}`
              );
              nextCampos[field.key] =
                field.tipo === "number" && isQty ? 1 : "";
            }
          }
        }
        return { ...it, categoria: newCatName, campos: nextCampos };
      });
    });
  };

  const updateItemTabName = (itemId: string, tabName: string) => {
    setBatchItems((prev) => {
      const originItem = prev.find((i) => i.id === itemId);
      const groupKey = originItem?.sourceTabGroupKey;
      return prev.map((it) => {
        const shouldUpdate = groupKey
          ? it.sourceTabGroupKey === groupKey && it.status !== "saved"
          : it.id === itemId;
        return shouldUpdate ? { ...it, targetTabName: tabName } : it;
      });
    });
  };

  const removeItem = (itemId: string) => {
    setBatchItems((prev) => {
      const target = prev.find((i) => i.id === itemId);
      if (target?.previewUrl?.startsWith("blob:")) {
        URL.revokeObjectURL(target.previewUrl);
      }
      return prev.filter((i) => i.id !== itemId);
    });
  };

  const targetSheet = folderFiles.find((f) => f.id === targetSheetId) || null;

  // Without a valid choice, products go to the first sheet of the folder.
  useEffect(() => {
    if (folderFiles.length === 0) return;
    if (targetSheetId && !folderFiles.some((f) => f.id === targetSheetId)) {
      setTargetSheetId(folderFiles[0].id);
    } else if (!targetSheetId && !localStorage.getItem(UPLOAD_TARGET_KEY)) {
      setTargetSheetId(folderFiles[0].id);
    }
  }, [folderFiles, targetSheetId]);

  /** Tabs of the chosen sheet, for the "Pestaña" list. */
  const [targetTabs, setTargetTabs] = useState<string[]>([]);
  const [loadingTargetTabs, setLoadingTargetTabs] = useState(false);

  const changeImportTab = (val: string) => {
    setDefaultImportTab(val);
    if (inputMode === "sheet" && sourceSheetMeta && sourceSheetMeta.sheets.length === 1) {
      const onlyTab = sourceSheetMeta.sheets[0].title;
      setTabTargetNameMap((prev) => ({
        ...prev,
        [onlyTab]: val.trim() ? val : onlyTab,
      }));
    }
  };

  useEffect(() => {
    if (!token || !targetSheet) {
      setTargetTabs([]);
      return;
    }
    let cancelled = false;
    setLoadingTargetTabs(true);
    getSpreadsheetMetadata(token, targetSheet.id)
      .then((meta) => {
        if (cancelled) return;
        const titles = meta.sheets.map((sh) => sh.title);
        setTargetTabs(titles);
        // Photos go to a tab of this sheet: start on its first one.
        setDefaultImportTab((prev) =>
          titles.includes(prev) || (inputMode === "sheet" && !prev) ? prev : titles[0] || ""
        );
      })
      .catch((err) => {
        if (!cancelled && err instanceof WorkspaceAuthError) handleAuthExpired();
      })
      .finally(() => !cancelled && setLoadingTargetTabs(false));
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token, targetSheet?.id, sheetRefreshSignal]);

  /** Choosing a sheet also uses its collection (same name) for the fields. */
  const chooseTargetSheet = (id: string) => {
    setTargetSheetId(id);
    localStorage.setItem(UPLOAD_TARGET_KEY, id || "auto");
    const file = folderFiles.find((f) => f.id === id);
    const name = file ? displaySheetName(file.name).trim().toLowerCase() : "";
    const cat = name ? categories.find((c) => c.nombre.trim().toLowerCase() === name) : undefined;
    const val = cat ? cat.nombre : "auto";
    setForcedCategory(val);
    if (val !== "auto" && sourceSheetMeta) {
      setTabCollectionMap((prev) => {
        const updated: Record<string, string> = { ...prev };
        for (const s of sourceSheetMeta.sheets) updated[s.title] = val;
        return updated;
      });
    }
  };

  const readyItems = useMemo(
    () => batchItems.filter((i) => i.status === "ready"),
    [batchItems]
  );

  const photoFilesToUploadCount = useMemo(
    () =>
      uploadPhotosToDrive
        ? readyItems.filter((i) => Boolean(i.file)).length
        : 0,
    [readyItems, uploadPhotosToDrive]
  );

  const categoryCounts = useMemo(() => {
    const map = new Map<
      string,
      { categoria: string; tabName?: string; count: number }
    >();
    for (const item of readyItems) {
      const cleanTab = item.targetTabName?.trim() || undefined;
      const key = `${item.categoria}::${cleanTab || ""}`;
      const existing = map.get(key);
      if (existing) {
        existing.count += 1;
      } else {
        map.set(key, {
          categoria: item.categoria,
          tabName: cleanTab,
          count: 1,
        });
      }
    }
    return Array.from(map.values());
  }, [readyItems]);

  const handleConfirmSync = async () => {
    if (!token || readyItems.length === 0) return;

    setIsSyncing(true);
    setSyncBanner(null);

    try {
      const folder =
        inventarioFolder || (await ensureMrSheetsCollectorFolder(token));
      setInventarioFolder(folder);

      const fotosFolder =
        photoFilesToUploadCount > 0
          ? await ensureFotosSubfolder(token, folder.id)
          : null;

      const grouped = new Map<
        string,
        { catName: string; tabName?: string; items: BatchItem[] }
      >();
      for (const item of readyItems) {
        const cleanTab = item.targetTabName?.trim() || undefined;
        const groupKey = `${item.categoria}::${cleanTab || ""}`;
        const existing = grouped.get(groupKey);
        if (existing) {
          existing.items.push(item);
        } else {
          grouped.set(groupKey, {
            catName: item.categoria,
            tabName: cleanTab,
            items: [item],
          });
        }
      }

      const spreadsheetCache = new Map<string, SheetMetadata>();
      let totalSaved = 0;

      for (const group of grouped.values()) {
        const { catName, tabName, items: groupItems } = group;
        const catDef =
          categories.find((c) => c.nombre === catName) || categories[0];
        const itemIds = new Set(groupItems.map((g) => g.id));

        setBatchItems((prev) =>
          prev.map((it) =>
            itemIds.has(it.id) ? { ...it, status: "uploading" } : it
          )
        );

        const preparedRows: Array<{
          campos: Record<string, string | number>;
          imageUrl?: string;
          directImageUrl?: string;
        }> = [];

        const uploadedMeta = new Map<
          string,
          { fileId?: string; viewUrl: string }
        >();

        for (const item of groupItems) {
          let viewUrl = item.imageUrl || "";
          let directImageUrl = item.directImageUrl || item.imageUrl || "";

          if (uploadPhotosToDrive && fotosFolder && item.file) {
            const driveResult = await uploadPhotoToDrive(
              token,
              item.file,
              fotosFolder.id
            );
            viewUrl = driveResult.viewUrl;
            directImageUrl = driveResult.directImageUrl;
            uploadedMeta.set(item.id, {
              fileId: driveResult.fileId,
              viewUrl: driveResult.viewUrl,
            });
          } else if (viewUrl) {
            uploadedMeta.set(item.id, { viewUrl });
          }

          preparedRows.push({
            campos: item.campos,
            imageUrl: viewUrl,
            directImageUrl,
          });
        }

        // Separate Excel file for this collection inside /MrSheetsCollector (reused across tabs of same collection)
        // The sheet chosen in "Sheet destino", or one per collection.
        const cacheKey = targetSheet ? `target:${targetSheet.id}` : catDef.nombre;
        let catSheet = spreadsheetCache.get(cacheKey);
        if (!catSheet) {
          catSheet = targetSheet
            ? await getSpreadsheetMetadata(token, targetSheet.id)
            : await findOrCreateCategorySpreadsheet(token, folder.id, catDef.nombre);
          spreadsheetCache.set(cacheKey, catSheet);
        }

        const result = await ensureCategoryTabAndAppend(
          token,
          catSheet.spreadsheetId,
          catDef,
          preparedRows,
          useImageFormula,
          {
            useFirstTabIfSingle: true,
            // A chosen sheet with a single tab: products go to that tab.
            tabTitle:
              tabName ||
              (targetSheet && catSheet.sheets.length === 1
                ? catSheet.sheets[0].title
                : undefined),
          }
        );

        totalSaved += result.appendedCount;

        setBatchItems((prev) =>
          prev.map((it) => {
            if (!itemIds.has(it.id)) return it;
            const meta = uploadedMeta.get(it.id);
            return {
              ...it,
              status: "saved",
              driveFileId: meta?.fileId,
              imageUrl: meta?.viewUrl || it.imageUrl,
            };
          })
        );
      }

      const updatedFiles = await listSpreadsheetsInFolder(token, folder.id);
      setFolderFiles(updatedFiles);
      setSheetRefreshSignal((n) => n + 1);

      setSyncBanner({
        type: "ok",
        text: targetSheet
          ? t("Se guardaron {n} productos en «{sheet}».", { n: totalSaved, sheet: displaySheetName(targetSheet.name) })
          : t("Se guardaron {n} productos en sus archivos por colección dentro de la carpeta «{folder}».", { n: totalSaved, folder: folder.name }),
      });
      setShowConfirmSync(false);
    } catch (err) {
      if (err instanceof WorkspaceAuthError) {
        setShowConfirmSync(false);
        handleAuthExpired();
        return;
      }
      const msg =
        err instanceof Error
          ? err.message
          : t("Ocurrió un error guardando en Google Drive y Google Sheets.");
      setSyncBanner({ type: "error", text: msg });
      setBatchItems((prev) =>
        prev.map((it) =>
          it.status === "uploading"
            ? { ...it, status: "ready", errorMsg: msg }
            : it
        )
      );
      setShowConfirmSync(false);
    } finally {
      setIsSyncing(false);
    }
  };

  if (isCheckingAuth) {
    return (
      <div className="min-h-screen bg-stone-50 flex items-center justify-center">
        <div className="flex items-center gap-3 text-sm text-stone-600">
          <BeaverMascot
            variant="logo"
            className="w-8 h-8 rounded-lg border border-stone-200"
          />
          <Loader2 className="w-4 h-4 animate-spin text-emerald-600" />
          <span>{t("Comprobando sesión...")}</span>
        </div>
      </div>
    );
  }

  if (needsAuth || !token) {
    return (
      <SignedOutScreen
        onSignIn={handleLogin}
        onDirectSignIn={handleDirectLogin}
        isSigningIn={isLoggingIn}
        notice={authNotice}
      />
    );
  }

  // Drive folder and account now live in the Administración menu; this strip
  // only shows Drive problems that need attention.
  const driveStatusStrip = disabledApiInfo || folderError ? (
    <div className="bg-stone-50/75 border-b border-stone-200/80 px-3.5 sm:px-5 py-2 space-y-2.5">
      {disabledApiInfo && (
        <div className="bg-amber-50 border border-amber-200 rounded-lg p-3.5 space-y-2.5">
          <p className="text-xs font-medium text-amber-900">
            {disabledApiInfo.message}
          </p>
          <div className="flex flex-col sm:flex-row flex-wrap items-stretch sm:items-center gap-2">
            <a
              href={`https://console.developers.google.com/apis/api/drive.googleapis.com/overview?project=${encodeURIComponent(disabledApiInfo.projectNumber)}`}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center justify-center gap-1.5 min-h-[38px] sm:min-h-0 px-3 py-1.5 text-xs font-medium text-white bg-stone-900 rounded-lg hover:bg-stone-800 whitespace-nowrap shrink-0"
            >
              <span>{t("1. Habilitar Google Drive API")}</span>
              <ExternalLink className="w-3 h-3" />
            </a>
            <a
              href={`https://console.developers.google.com/apis/api/sheets.googleapis.com/overview?project=${encodeURIComponent(disabledApiInfo.projectNumber)}`}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center justify-center gap-1.5 min-h-[38px] sm:min-h-0 px-3 py-1.5 text-xs font-medium text-white bg-emerald-600 rounded-lg hover:bg-emerald-700 whitespace-nowrap shrink-0"
            >
              <span>{t("2. Habilitar Google Sheets API")}</span>
              <ExternalLink className="w-3 h-3" />
            </a>
            <button
              type="button"
              onClick={() => token && initializeDriveWorkspace(token)}
              disabled={folderLoading}
              className="min-h-[38px] sm:min-h-0 px-3 py-1.5 text-xs font-medium text-stone-800 bg-white border border-stone-300 rounded-lg hover:bg-stone-50 whitespace-nowrap shrink-0"
            >
              {folderLoading ? t("Comprobando...") : t("Reintentar conexión")}
            </button>
          </div>
        </div>
      )}

      {folderError && (
        <p className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2">
          {folderError}
        </p>
      )}
    </div>
  ) : null;

  return (
    <div className="min-h-screen bg-stone-50 text-stone-900">
      {/* Always-on-top Navigation Header: Brand text hides automatically on narrow screens so menus always fit on one line */}
      <header ref={headerRef} className="sticky top-0 z-30 bg-white border-b border-stone-200 px-2.5 sm:px-6 py-2 sm:py-2.5">
        <div className="max-w-7xl mx-auto flex items-center justify-between gap-2 sm:gap-4 lg:gap-8">
          <button
            type="button"
            onClick={() => setActiveTab("admin")}
            title={aiBusy ? t("Administración · la IA está trabajando…") : t("Administración")}
            aria-label={t("Administración")}
            aria-current={activeTab === "admin" || activeTab === "upload" ? "page" : undefined}
            className="relative flex items-center gap-2 whitespace-nowrap shrink-0 text-left"
          >
            <BeaverMascot
              variant="logo"
              className={`w-8 h-8 rounded-lg border shrink-0 transition-shadow ${
                activeTab === "admin" || activeTab === "upload"
                  ? "border-emerald-600 ring-2 ring-emerald-500/30"
                  : "border-stone-200"
              }`}
            />
            {aiBusy && (
              <Sparkles
                aria-hidden="true"
                className="ai-sparkle-busy absolute -top-1.5 left-6 w-3.5 h-3.5 text-emerald-600 bg-white rounded-full"
              />
            )}
            <span className="hidden md:inline text-base lg:text-lg font-bold tracking-tight text-stone-900 font-display">
              MrSheetsCollector
            </span>
          </button>

          <nav
            aria-label={t("Navegación principal")}
            className="flex-1 flex items-center justify-around sm:justify-center gap-0.5 sm:gap-4 lg:gap-6 text-sm font-medium min-w-0"
          >
            <button
              type="button"
              onClick={() => setActiveTab("check")}
              className={`inline-flex flex-col sm:flex-row items-center justify-center gap-0.5 sm:gap-1.5 min-h-[42px] sm:min-h-[36px] px-1.5 sm:px-0 py-1 sm:py-1.5 whitespace-nowrap shrink-0 transition-colors border-b-2 ${
                activeTab === "check"
                  ? "text-stone-900 border-emerald-600"
                  : "text-stone-600 border-transparent hover:text-stone-900"
              }`}
            >
              <SearchCheck
                className={`w-4 h-4 shrink-0 ${
                  activeTab === "check" ? "text-emerald-600" : "text-stone-400"
                }`}
              />
              <span className="text-[10px] sm:text-sm leading-none">
                {t("¿Lo tengo?")}
              </span>
            </button>
            <button
              type="button"
              onClick={() => setActiveTab("folder")}
              className={`inline-flex flex-col sm:flex-row items-center justify-center gap-0.5 sm:gap-1.5 min-h-[42px] sm:min-h-[36px] px-1.5 sm:px-0 py-1 sm:py-1.5 whitespace-nowrap shrink-0 transition-colors border-b-2 ${
                activeTab === "folder"
                  ? "text-stone-900 border-emerald-600"
                  : "text-stone-600 border-transparent hover:text-stone-900"
              }`}
            >
              <FolderOpen
                className={`w-4 h-4 shrink-0 ${
                  activeTab === "folder"
                    ? "text-emerald-600"
                    : "text-stone-400"
                }`}
              />
              <span className="text-[10px] sm:text-sm leading-none xl:hidden">
                Sheets
              </span>
              <span className="hidden xl:inline">{t("Carpeta Sheets")}</span>
            </button>
          </nav>

        </div>
      </header>

      <main className="max-w-7xl mx-auto px-3.5 sm:px-6 py-4 sm:py-6 pb-8 space-y-4 sm:space-y-5">
        <OfflineBanner
          online={online}
          offlineSession={offlineSession}
          pendingCount={readyItems.length}
          pendingEdits={pendingWrites}
          syncingEdits={syncingWrites}
          syncNotice={syncNotice}
          onDismissNotice={() => setSyncNotice(null)}
          connecting={isLoggingIn}
          onConnect={handleLogin}
        />
        {/* Tab 1: Upload Photos, Text OR Read Source Google Sheet */}
        {activeTab === "upload" && (
          <section className="space-y-4 sm:space-y-5">
            {/* Unified Drive Strip + Mode Switch & Save Toolbar */}
            <div className="bg-white border border-stone-200 rounded-2xl sm:rounded-xl overflow-hidden">
              {driveStatusStrip}

              <div className="p-3.5 sm:p-4 flex flex-col xl:flex-row xl:items-center justify-between gap-3">
                <div className="flex flex-col sm:flex-row sm:flex-wrap sm:items-center gap-2.5 sm:gap-3 w-full xl:w-auto">
                  <div className="grid grid-cols-2 sm:inline-flex items-center gap-1 p-1 bg-stone-100 rounded-xl sm:rounded-lg border border-stone-200 w-full sm:w-auto">
                    <button
                      type="button"
                      onClick={() => setInputMode("photos")}
                      className={`inline-flex items-center justify-center gap-1.5 min-h-[38px] sm:min-h-[32px] px-2.5 sm:px-3 py-1 text-xs font-medium rounded-lg sm:rounded-md transition-colors whitespace-nowrap shrink-0 ${
                        inputMode === "photos"
                          ? "bg-white text-stone-900 shadow-xs"
                          : "text-stone-600 hover:text-stone-900"
                      }`}
                    >
                      <Camera
                        className={`w-4 h-4 sm:w-3.5 sm:h-3.5 shrink-0 ${
                          inputMode === "photos"
                            ? "text-emerald-600"
                            : "text-stone-400"
                        }`}
                      />
                      <span>{t("Fotos")}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setInputMode("sheet")}
                      className={`inline-flex items-center justify-center gap-1.5 min-h-[38px] sm:min-h-[32px] px-2.5 sm:px-3 py-1 text-xs font-medium rounded-lg sm:rounded-md transition-colors whitespace-nowrap shrink-0 ${
                        inputMode === "sheet"
                          ? "bg-white text-stone-900 shadow-xs"
                          : "text-stone-600 hover:text-stone-900"
                      }`}
                    >
                      <FileSpreadsheet
                        className={`w-4 h-4 sm:w-3.5 sm:h-3.5 shrink-0 ${
                          inputMode === "sheet"
                            ? "text-emerald-600"
                            : "text-stone-400"
                        }`}
                      />
                      <span className="sm:hidden">Sheet</span>
                      <span className="hidden sm:inline">Google Sheet</span>
                    </button>
                  </div>

                  <div className="grid grid-cols-2 sm:flex items-center gap-2 w-full sm:w-auto">
                    <div className="relative flex items-center">
                      <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-600 absolute left-2.5 pointer-events-none" />
<select
                        id="target-sheet"
                        aria-label={t("Sheet destino")}
                        title={t("Google Sheet donde se guardarán los productos")}
                        value={targetSheet ? targetSheet.id : ""}
                        onChange={(e) => chooseTargetSheet(e.target.value)}
                        className="w-full sm:w-auto sm:max-w-[220px] min-h-[40px] sm:min-h-[34px] pl-8 pr-2.5 py-1.5 text-xs font-medium bg-white border border-stone-300 rounded-lg text-stone-900 focus:outline-none focus:border-emerald-600"
                      >
                        {folderFiles.map((f) => (
                          <option key={f.id} value={f.id}>
                            {displaySheetName(f.name)}
                          </option>
                        ))}
                        <option value="">{t("Un Sheet nuevo por colección")}</option>
                      </select>
                    </div>

                    <div className="relative flex items-center">
                      <Bookmark className="w-3.5 h-3.5 text-emerald-600 absolute left-2.5 pointer-events-none" />
                      {targetSheet ? (
                        <select
                          id="default-import-tab"
                          aria-label={t("Pestaña destino")}
                          title={t("Pestaña del Sheet elegido donde se guardarán los productos")}
                          value={defaultImportTab}
                          disabled={loadingTargetTabs}
                          onChange={(e) => changeImportTab(e.target.value)}
                          className="w-full sm:w-auto sm:max-w-[180px] min-h-[40px] sm:min-h-[34px] pl-8 pr-2.5 py-1.5 text-xs font-medium bg-white border border-stone-300 rounded-lg text-stone-900 focus:outline-none focus:border-emerald-600 disabled:opacity-60"
                        >
                          {inputMode === "sheet" && (
                            <option value="">{t("Pestaña (origen)")}</option>
                          )}
                          {loadingTargetTabs && targetTabs.length === 0 && (
                            <option value={defaultImportTab}>{t("Cargando pestañas...")}</option>
                          )}
                          {defaultImportTab && !loadingTargetTabs && !targetTabs.includes(defaultImportTab) && (
                            <option value={defaultImportTab}>{t("{name} (nueva)", { name: defaultImportTab })}</option>
                          )}
                          {targetTabs.map((tab) => (
                            <option key={tab} value={tab}>
                              {tab}
                            </option>
                          ))}
                        </select>
                      ) : (
                        <input
                          id="default-import-tab"
                          aria-label={t("Pestaña destino")}
                          type="text"
                          value={defaultImportTab}
                          onChange={(e) => changeImportTab(e.target.value)}
                          placeholder={
                            inputMode === "sheet"
                              ? t("Pestaña (origen)")
                              : t("Pestaña...")
                          }
                          title={t("Nombre de la pestaña destino dentro del Google Sheet de la colección")}
                          className="w-full sm:w-36 min-h-[40px] sm:min-h-[34px] pl-8 pr-2.5 py-1.5 text-xs bg-white border border-stone-300 rounded-lg text-stone-900 focus:outline-none focus:border-emerald-600"
                        />
                      )}
                    </div>
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between xl:justify-end gap-2.5 pt-2 xl:pt-0 border-t xl:border-t-0 border-stone-100">

                  <div className="flex items-center gap-2 ml-auto sm:ml-0">
                    {batchItems.some((i) => i.status === "saved") && (
                      <button
                        type="button"
                        onClick={() =>
                          setBatchItems((prev) =>
                            prev.filter((i) => i.status !== "saved")
                          )
                        }
                        className="inline-flex items-center justify-center gap-1.5 min-h-[38px] sm:min-h-[34px] px-2.5 py-1.5 text-xs font-medium text-stone-700 bg-white border border-stone-300 rounded-lg hover:bg-stone-50 whitespace-nowrap shrink-0"
                      >
                        <Trash2 className="w-3.5 h-3.5 text-stone-500" />
                        <span className="hidden sm:inline">{t("Limpiar")}</span>
                      </button>
                    )}

                    <button
                      type="button"
                      disabled={
                        readyItems.length === 0 || isSyncing || !canSaveToSheets
                      }
                      title={
                        canSaveToSheets
                          ? t("Guardar en Google Sheets")
                          : online
                          ? t("Conecta tu cuenta de Google para guardar")
                          : t("Sin conexión: los productos se quedan aquí y se pueden guardar al volver internet")
                      }
                      onClick={() => setShowConfirmSync(true)}
                      className="inline-flex items-center justify-center gap-1.5 min-h-[38px] sm:min-h-[36px] px-3.5 py-1.5 text-xs sm:text-sm font-medium text-white bg-emerald-600 rounded-lg hover:bg-emerald-700 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
                    >
                      <Save className="w-3.5 h-3.5 sm:w-4 sm:h-4" />
                      <span>{t("Guardar ({n})", { n: readyItems.length })}</span>
                    </button>
                  </div>
                </div>
              </div>
            </div>

            {syncBanner && (
              <div
                className={`flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 text-sm rounded-xl sm:rounded-lg px-4 py-3 border ${
                  syncBanner.type === "ok"
                    ? "bg-emerald-50 border-emerald-200 text-emerald-900"
                    : "bg-red-50 border-red-200 text-red-900"
                }`}
              >
                <span className="flex items-start sm:items-center gap-2">
                  {syncBanner.type === "ok" ? (
                    <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5 sm:mt-0" />
                  ) : (
                    <AlertCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5 sm:mt-0" />
                  )}
                  <span>{syncBanner.text}</span>
                </span>
                {syncBanner.type === "ok" && (
                  <button
                    type="button"
                    onClick={() => setActiveTab("folder")}
                    className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-800 hover:underline whitespace-nowrap shrink-0 py-1"
                  >
                    <FolderOpen className="w-3.5 h-3.5" />
                    <span>{t("Ver archivos en MrSheetsCollector")}</span>
                  </button>
                )}
              </div>
            )}

            {/* Input Mode A: photos read, checked and inserted automatically */}
            {inputMode === "photos" && token && (
              <PhotoBatchImport
                token={token}
                folderFiles={folderFiles}
                targetSheet={targetSheet}
                tabName={defaultImportTab}
                driveFolderId={inventarioFolder?.id}
                onAuthExpired={handleAuthExpired}
                onInserted={() => setSheetRefreshSignal((n) => n + 1)}
              />
            )}

            {/* Input Mode B: Text entry + Optional Image Search */}
            {inputMode === "text" && (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void processTextLines(textInput);
                }}
                className="bg-white border border-stone-200 rounded-2xl sm:rounded-xl p-4 sm:p-6 space-y-4"
              >
                <div className="flex items-start gap-3">
                  <FileText className="w-5 h-5 text-emerald-600 shrink-0 mt-0.5" />
                  <div>
                    <h2 className="text-base font-semibold text-stone-900 font-display">
                      {t("Añadir productos por texto")}
                    </h2>
                    <p className="text-xs text-stone-600 mt-0.5">
                      Escribe uno o varios productos (uno por línea). Rellenaremos sus columnas por colección; la búsqueda automática de imágenes está desactivada por defecto salvo que la actives abajo.
                    </p>
                  </div>
                </div>

                <textarea
                  rows={4}
                  value={textInput}
                  onChange={(e) => {
                    setTextInput(e.target.value);
                    setTextError(null);
                  }}
                  placeholder={"Spider-Man #1 Marvel\nBatman Año Uno\nFunko Pop Goku SSJ"}
                  className="w-full px-3.5 py-2.5 text-base sm:text-sm border border-stone-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-600"
                />

                {/* Opt-in Image Search + Example Reference Image Controls */}
                {aiEnabled && (
<div className="bg-stone-50 border border-stone-200 rounded-xl sm:rounded-lg p-3.5 space-y-3">
                  <label className="flex items-start gap-2.5 text-xs text-stone-800 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={autoSearchImagesOnImport}
                      onChange={(e) =>
                        setAutoSearchImagesOnImport(e.target.checked)
                      }
                      className="mt-0.5 w-4 h-4 sm:w-3.5 sm:h-3.5 rounded border-stone-300 accent-emerald-600 shrink-0"
                    />
                    <span>
                      <strong className="font-medium">
                        {t("Buscar imágenes automáticamente al añadir")}
                      </strong>{" "}
                      <span className="text-stone-500">
                        {t("(desactivado por defecto; también podrás buscar o subir imagen manualmente en cada tarjeta)")}
                      </span>
                    </span>
                  </label>

                  <label className="flex items-start gap-2.5 text-xs text-stone-800 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={useReferenceImage}
                      onChange={(e) => setUseReferenceImage(e.target.checked)}
                      className="mt-0.5 w-4 h-4 sm:w-3.5 sm:h-3.5 rounded border-stone-300 accent-emerald-600 shrink-0"
                    />
                    <span>
                      <strong className="font-medium">
                        {t("Dar imagen de ejemplo como referencia para las siguientes")}
                      </strong>{" "}
                      <span className="text-stone-500">
                        {t("(tomaremos ese estilo, edición o sitio web como referencia al buscar fotos)")}
                      </span>
                    </span>
                  </label>

                  {useReferenceImage && (
                    <div className="sm:pl-6 pt-1 space-y-2">
                      <div className="flex flex-col sm:flex-row sm:items-center gap-2.5">
                        {(referenceImagePreview || safeExternalHref(referenceImageUrl)) && (
                          <div className="relative w-14 h-14 rounded-lg border border-stone-300 bg-white overflow-hidden shrink-0">
                            <img
                              src={
                                referenceImagePreview ||
                                safeExternalHref(referenceImageUrl)
                              }
                              alt={t("Imagen de ejemplo")}
                              referrerPolicy="no-referrer"
                              className="w-full h-full object-cover"
                            />
                            <button
                              type="button"
                              onClick={clearReferenceImage}
                              aria-label={t("Quitar imagen de ejemplo")}
                              className="absolute top-0.5 right-0.5 p-0.5 bg-white/90 text-stone-700 rounded border border-stone-200 hover:bg-white"
                            >
                              <X className="w-3 h-3" />
                            </button>
                          </div>
                        )}
                        <div className="flex-1 flex flex-col sm:flex-row gap-2">
                          <input
                            type="url"
                            value={referenceImageUrl}
                            onChange={(e) => {
                              if (referenceImageFile) {
                                clearReferenceImage();
                              }
                              setReferenceImageUrl(e.target.value);
                            }}
                            placeholder={t("Pega enlace de tu imagen de ejemplo (https://...)")}
                            className="flex-1 min-h-[42px] sm:min-h-[34px] px-3 py-2 sm:py-1.5 text-sm sm:text-xs border border-stone-300 rounded-lg sm:rounded-md bg-white focus:outline-none focus:border-emerald-600"
                          />
                          <label className="inline-flex items-center justify-center gap-1.5 min-h-[42px] sm:min-h-[34px] px-3 py-2 sm:py-1.5 text-xs font-medium text-stone-700 bg-white border border-stone-300 rounded-lg sm:rounded-md hover:bg-stone-100 cursor-pointer whitespace-nowrap shrink-0">
                            <Upload className="w-3.5 h-3.5" />
                            <span>{t("Subir ejemplo")}</span>
                            <input
                              type="file"
                              accept={IMAGE_ACCEPT}
                              className="hidden"
                              onChange={(e) => {
                                const f = e.target.files?.[0];
                                if (f) handleSelectReferenceImageFile(f);
                                e.target.value = "";
                              }}
                            />
                          </label>
                        </div>
                      </div>
                    </div>
                  )}
                </div>
)}

                {textError && (
                  <p className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2">
                    {textError}
                  </p>
                )}

                <div className="flex justify-end">
                  <button
                    type="submit"
                    disabled={analyzingText || !textInput.trim()}
                    className="inline-flex items-center justify-center gap-2 w-full sm:w-auto min-h-[46px] sm:min-h-[38px] px-4 py-2 text-sm sm:text-xs font-medium text-white bg-emerald-600 rounded-xl sm:rounded-lg hover:bg-emerald-700 disabled:opacity-50 whitespace-nowrap shrink-0"
                  >
                    {analyzingText ? (
                      <Loader2 className="w-4 h-4 sm:w-3.5 sm:h-3.5 animate-spin" />
                    ) : (
                      <Plus className="w-4 h-4 sm:w-3.5 sm:h-3.5" />
                    )}
                    <span>
                      {analyzingText
                        ? autoSearchImagesOnImport
                          ? t("Clasificando y buscando imágenes...")
                          : t("Clasificando productos...")
                        : !aiEnabled
                        ? t("Añadir")
                        : autoSearchImagesOnImport
                        ? t("Clasificar y buscar imágenes")
                        : t("Clasificar y añadir")}
                    </span>
                  </button>
                </div>
              </form>
            )}

            {/* Input Mode C: Read from existing Google Sheet & Assign each Tab to 1 Collection */}
            {inputMode === "sheet" && (
              <div className="bg-white border border-stone-200 rounded-2xl sm:rounded-xl p-4 sm:p-6 space-y-4">
                <div className="flex items-start gap-3">
                  <TableProperties className="w-5 h-5 text-emerald-600 shrink-0 mt-0.5" />
                  <div>
                    <h2 className="text-base font-semibold text-stone-900 font-display">
                      {t("Importar desde un Google Sheet a tu colección")}
                    </h2>
                    <p className="text-xs text-stone-600 mt-0.5">
                      {t("Elige qué pestaña(s) leer y en qué colección guardar cada pestaña. Una pestaña completa siempre se guarda en una sola colección y no se buscan imágenes automáticamente salvo que marques la casilla.")}
                    </p>
                  </div>
                </div>

                <div className="flex flex-col md:flex-row gap-2.5 sm:gap-3">
                  {recentSheets.length > 0 && (
                    <select
                      aria-label={t("Hojas de Google recientes")}
                      value={sourceSheetMeta?.spreadsheetId || ""}
                      onChange={(e) => {
                        if (e.target.value) {
                          handleInspectSourceSheet(e.target.value);
                        }
                      }}
                      className="min-h-[44px] sm:min-h-[38px] px-3 py-2 text-sm sm:text-xs border border-stone-300 rounded-lg bg-white md:w-56 focus:outline-none focus:border-emerald-600"
                    >
                      <option value="">{t("Elegir hoja reciente...")}</option>
                      {recentSheets.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.name}
                        </option>
                      ))}
                    </select>
                  )}

                  <input
                    type="text"
                    value={sourceSheetInput}
                    onChange={(e) => setSourceSheetInput(e.target.value)}
                    placeholder={t("Pega la URL o ID del Google Sheet origen...")}
                    className="flex-1 min-h-[44px] sm:min-h-[38px] px-3 py-2 text-sm sm:text-xs border border-stone-300 rounded-lg focus:outline-none focus:border-emerald-600"
                  />

                  <button
                    type="button"
                    onClick={() => handleInspectSourceSheet(sourceSheetInput)}
                    disabled={loadingSourceSheet || !sourceSheetInput.trim()}
                    className="inline-flex items-center justify-center gap-1.5 min-h-[44px] sm:min-h-[38px] px-4 py-2 text-sm sm:text-xs font-medium text-white bg-stone-900 rounded-lg hover:bg-stone-800 disabled:opacity-50 whitespace-nowrap shrink-0"
                  >
                    {loadingSourceSheet ? (
                      <Loader2 className="w-4 h-4 sm:w-3.5 sm:h-3.5 animate-spin" />
                    ) : (
                      <FileSpreadsheet className="w-4 h-4 sm:w-3.5 sm:h-3.5" />
                    )}
                    <span>
                      {loadingSourceSheet ? t("Leyendo...") : t("Cargar pestañas")}
                    </span>
                  </button>
                </div>

                {sourceSheetMeta && (
                  <div className="pt-3 border-t border-stone-200 space-y-4">
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                      <div className="flex flex-col sm:flex-row sm:flex-wrap sm:items-center gap-2.5 sm:gap-3">
                        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-stone-900">
                          <FileSpreadsheet className="w-4 h-4 text-emerald-600 shrink-0" />
                          <span className="truncate">{sourceSheetMeta.title}</span>
                        </span>
                        <select
                          value={sourceTab}
                          onChange={(e) => setSourceTab(e.target.value)}
                          className="w-full sm:w-auto min-h-[42px] sm:min-h-[34px] px-3 py-2 sm:py-1.5 text-sm sm:text-xs border border-stone-300 rounded-lg bg-white focus:outline-none focus:border-emerald-600"
                        >
                          {sourceSheetMeta.sheets.length > 1 && (
                            <option value="__ALL__">
                              Todas las pestañas ({sourceSheetMeta.sheets.length})
                            </option>
                          )}
                          {sourceSheetMeta.sheets.map((s) => (
                            <option key={s.sheetId} value={s.title}>
                              Pestaña: {s.title}
                            </option>
                          ))}
                        </select>
                      </div>

                      <button
                        type="button"
                        onClick={handleImportRowsFromSheet}
                        disabled={importingRows || !sourceTab}
                        className="inline-flex items-center justify-center gap-2 w-full sm:w-auto min-h-[46px] sm:min-h-[38px] px-4 py-2 text-sm sm:text-xs font-medium text-white bg-emerald-600 rounded-xl sm:rounded-lg hover:bg-emerald-700 disabled:opacity-50 whitespace-nowrap shrink-0"
                      >
                        {importingRows ? (
                          <Loader2 className="w-4 h-4 sm:w-3.5 sm:h-3.5 animate-spin" />
                        ) : (
                          <UploadCloud className="w-4 h-4 sm:w-3.5 sm:h-3.5" />
                        )}
                        <span>
                          {importingRows
                            ? t("Importando y mapeando filas...")
                            : t("Importar pestaña(s)")}
                        </span>
                      </button>
                    </div>

                    {/* Per-tab collection destination mapping (1 tab = 1 collection sheet) */}
                    <div className="bg-stone-50 border border-stone-200 rounded-xl sm:rounded-lg p-3.5 space-y-2.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-stone-800">
                          <Layers className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                          <span>
                            {t("Destino por pestaña (1 pestaña = 1 única colección)")}
                          </span>
                        </span>
                        <span className="text-[11px] text-stone-500">
                          {t("Solo se importan filas con título")}
                        </span>
                      </div>
                      <div className="divide-y divide-stone-200">
                        {(sourceTab === "__ALL__"
                          ? sourceSheetMeta.sheets
                          : sourceSheetMeta.sheets.filter(
                              (s) => s.title === sourceTab
                            )
                        ).map((s) => {
                          const assignedCat =
                            tabCollectionMap[s.title] ||
                            guessDefaultCollectionForTab(
                              s.title,
                              sourceSheetMeta.title
                            );
                          const targetTabVal =
                            tabTargetNameMap[s.title] ?? s.title;
                          return (
                            <div
                              key={s.sheetId}
                              className="py-3 first:pt-0 last:pb-0 flex flex-col lg:flex-row lg:items-center justify-between gap-2.5"
                            >
                              <span className="inline-flex items-center gap-1.5 text-xs text-stone-700">
                                <Bookmark className="w-3.5 h-3.5 text-stone-400 shrink-0" />
                                <span>{t("Origen:")}</span>
                                <strong className="font-semibold text-stone-900">
                                  {s.title}
                                </strong>
                              </span>
                              <div className="grid grid-cols-1 sm:grid-cols-2 lg:flex items-center gap-2.5 sm:gap-3">
                                <div className="flex flex-col sm:flex-row sm:items-center gap-1 sm:gap-1.5">
                                  <span className="text-[11px] text-stone-500 whitespace-nowrap">
                                    {t("Pestaña destino:")}
                                  </span>
                                  <input
                                    type="text"
                                    aria-label={t("Pestaña destino para {name}", { name: s.title })}
                                    value={targetTabVal}
                                    placeholder={s.title}
                                    onChange={(e) =>
                                      setTabTargetNameMap((prev) => ({
                                        ...prev,
                                        [s.title]: e.target.value,
                                      }))
                                    }
                                    className="w-full sm:w-40 min-h-[40px] sm:min-h-[32px] px-2.5 py-1.5 text-sm sm:text-xs border border-stone-300 rounded-md bg-white text-stone-900 focus:outline-none focus:border-emerald-600"
                                  />
                                </div>
                                <div className="flex flex-col sm:flex-row sm:items-center gap-1 sm:gap-1.5">
                                  <span className="text-[11px] text-stone-500 whitespace-nowrap">
                                    {t("Colección:")}
                                  </span>
                                  <select
                                    aria-label={t("Colección para pestaña {name}", { name: s.title })}
                                    value={assignedCat}
                                    onChange={(e) =>
                                      setTabCollectionMap((prev) => ({
                                        ...prev,
                                        [s.title]: e.target.value,
                                      }))
                                    }
                                    className="w-full sm:w-auto min-h-[40px] sm:min-h-[32px] px-2.5 py-1.5 text-sm sm:text-xs font-medium border border-stone-300 rounded-md bg-white text-stone-900 focus:outline-none focus:border-emerald-600"
                                  >
                                    {categories.map((c) => (
                                      <option key={c.nombre} value={c.nombre}>
                                        {c.nombre} (
                                        {buildCollectionSpreadsheetName(c.nombre)})
                                      </option>
                                    ))}
                                  </select>
                                </div>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>

                    {/* Opt-in image search & reference example controls (disabled by default) */}
                    {aiEnabled && (
<div className="bg-stone-50 border border-stone-200 rounded-xl sm:rounded-lg p-3.5 space-y-3">
                      <label className="flex items-start gap-2.5 text-xs text-stone-800 cursor-pointer select-none">
                        <input
                          type="checkbox"
                          checked={autoSearchImagesOnImport}
                          onChange={(e) =>
                            setAutoSearchImagesOnImport(e.target.checked)
                          }
                          className="mt-0.5 w-4 h-4 sm:w-3.5 sm:h-3.5 rounded border-stone-300 accent-emerald-600 shrink-0"
                        />
                        <span>
                          <strong className="font-medium">
                            {t("Buscar imágenes automáticamente al importar")}
                          </strong>{" "}
                          <span className="text-stone-500">
                            {t("(desactivado por defecto; si no se marca, no se buscan fotos automáticamente)")}
                          </span>
                        </span>
                      </label>

                      <label className="flex items-start gap-2.5 text-xs text-stone-800 cursor-pointer select-none">
                        <input
                          type="checkbox"
                          checked={useReferenceImage}
                          onChange={(e) =>
                            setUseReferenceImage(e.target.checked)
                          }
                          className="mt-0.5 w-4 h-4 sm:w-3.5 sm:h-3.5 rounded border-stone-300 accent-emerald-600 shrink-0"
                        />
                        <span>
                          <strong className="font-medium">
                            {t("Dar imagen de ejemplo como referencia para las siguientes")}
                          </strong>{" "}
                          <span className="text-stone-500">
                            {t("(opcional: sube o pega una foto de ejemplo para buscar el resto en base a esa referencia)")}
                          </span>
                        </span>
                      </label>

                      {useReferenceImage && (
                        <div className="sm:pl-6 pt-1 space-y-2">
                          <div className="flex flex-col sm:flex-row sm:items-center gap-2.5">
                            {(referenceImagePreview ||
                              safeExternalHref(referenceImageUrl)) && (
                              <div className="relative w-14 h-14 rounded-lg border border-stone-300 bg-white overflow-hidden shrink-0">
                                <img
                                  src={
                                    referenceImagePreview ||
                                    safeExternalHref(referenceImageUrl)
                                  }
                                  alt={t("Imagen de ejemplo")}
                                  referrerPolicy="no-referrer"
                                  className="w-full h-full object-cover"
                                />
                                <button
                                  type="button"
                                  onClick={clearReferenceImage}
                                  aria-label={t("Quitar imagen de ejemplo")}
                                  className="absolute top-0.5 right-0.5 p-0.5 bg-white/90 text-stone-700 rounded border border-stone-200 hover:bg-white"
                                >
                                  <X className="w-3 h-3" />
                                </button>
                              </div>
                            )}
                            <div className="flex-1 flex flex-col sm:flex-row gap-2">
                              <input
                                type="url"
                                value={referenceImageUrl}
                                onChange={(e) => {
                                  if (referenceImageFile) {
                                    clearReferenceImage();
                                  }
                                  setReferenceImageUrl(e.target.value);
                                }}
                                placeholder={t("Pega enlace de tu imagen de ejemplo (https://...)")}
                                className="flex-1 min-h-[42px] sm:min-h-[34px] px-3 py-2 sm:py-1.5 text-sm sm:text-xs border border-stone-300 rounded-lg sm:rounded-md bg-white focus:outline-none focus:border-emerald-600"
                              />
                              <label className="inline-flex items-center justify-center gap-1.5 min-h-[42px] sm:min-h-[34px] px-3 py-2 sm:py-1.5 text-xs font-medium text-stone-700 bg-white border border-stone-300 rounded-lg sm:rounded-md hover:bg-stone-100 cursor-pointer whitespace-nowrap shrink-0">
                                <Upload className="w-3.5 h-3.5" />
                                <span>{t("Subir ejemplo")}</span>
                                <input
                                  type="file"
                                  accept={IMAGE_ACCEPT}
                                  className="hidden"
                                  onChange={(e) => {
                                    const f = e.target.files?.[0];
                                    if (f) handleSelectReferenceImageFile(f);
                                    e.target.value = "";
                                  }}
                                />
                              </label>
                            </div>
                          </div>
                        </div>
                      )}
                    </div>
)}
                  </div>
                )}

                {importInfoBanner && (
                  <p className="text-xs text-emerald-900 bg-emerald-50 border border-emerald-200 rounded-lg px-3 py-2">
                    {importInfoBanner}
                  </p>
                )}

                {sourceError && (
                  <p className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2">
                    {sourceError}
                  </p>
                )}
              </div>
            )}

            {/* Analyzed Batch Grid */}
            {batchItems.length > 0 && (
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4 sm:gap-5">
                {batchItems.map((item) => {
                  const catDef =
                    categories.find((c) => c.nombre === item.categoria) ||
                    categories[0];

                  const statusLabel =
                    item.status === "analyzing"
                      ? t("Analizando...")
                      : item.status === "ready"
                      ? t("Listo para guardar")
                      : item.status === "uploading"
                      ? t("Guardando en MrSheetsCollector...")
                      : item.status === "saved"
                      ? t("Guardado en {name}", { name: item.categoria })
                      : t("Error al procesar");

                  const statusColor =
                    item.status === "saved"
                      ? "text-emerald-700"
                      : item.status === "error"
                      ? "text-red-700"
                      : item.status === "analyzing" || item.status === "uploading"
                      ? "text-amber-700"
                      : "text-emerald-700";

                  return (
                    <article
                      key={item.id}
                      className="bg-white border border-stone-200 rounded-2xl sm:rounded-xl overflow-hidden flex flex-col"
                    >
                      {item.previewUrl ? (
                        <div className="aspect-[4/3] bg-stone-100 relative overflow-hidden">
                          {!brokenPreviews[item.id] ? (
                            <img
                              src={item.previewUrl}
                              alt={item.fileName}
                              referrerPolicy="no-referrer"
                              onError={() =>
                                setBrokenPreviews((prev) => ({
                                  ...prev,
                                  [item.id]: true,
                                }))
                              }
                              className="w-full h-full object-cover"
                            />
                          ) : (
                            <div className="w-full h-full flex flex-col items-center justify-center text-stone-400 gap-1.5">
                              <ImageIcon className="w-6 h-6" />
                              <span className="text-xs px-3 truncate max-w-full">
                                {item.fileName}
                              </span>
                            </div>
                          )}
                        </div>
                      ) : item.searchingImage ? (
                        <div className="aspect-[4/3] bg-stone-100 flex flex-col items-center justify-center text-stone-500 gap-2">
                          <Loader2 className="w-5 h-5 animate-spin text-emerald-600" />
                          <span className="text-xs">
                            {t("Buscando copia de imagen...")}
                          </span>
                        </div>
                      ) : null}

                      <div className="p-4 flex-1 flex flex-col gap-3">
                        <div className="flex items-center justify-between gap-2">
                          <div className="min-w-0">
                            <p
                              className="text-xs font-semibold text-stone-900 truncate"
                              title={item.fileName}
                            >
                              {item.fileName}
                            </p>
                            <p className={`text-xs font-medium ${statusColor}`}>
                              {statusLabel}
                              {item.imageSourceLabel ? (
                                <span className="text-stone-500 font-normal">
                                  {" "}
                                  · {item.imageSourceLabel}
                                </span>
                              ) : null}
                            </p>
                          </div>

                          <button
                            type="button"
                            onClick={() => removeItem(item.id)}
                            disabled={item.status === "uploading"}
                            className="min-w-[40px] min-h-[40px] sm:min-w-0 sm:min-h-0 flex items-center justify-center p-1.5 text-stone-400 hover:text-red-600 rounded-lg sm:rounded-md disabled:opacity-40 shrink-0"
                            aria-label={t("Quitar {name}", { name: item.fileName })}
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </div>

                        {item.status === "analyzing" && (
                          <div className="py-6 flex items-center justify-center gap-2 text-xs text-stone-500">
                            <Loader2 className="w-4 h-4 animate-spin text-emerald-600" />
                            <span>{t("Analizando y extrayendo columnas...")}</span>
                          </div>
                        )}

                        {item.status === "error" && (
                          <p className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg p-2.5">
                            {item.errorMsg}
                          </p>
                        )}

                        {item.status !== "analyzing" &&
                          item.status !== "error" &&
                          catDef && (
                            <div className="space-y-2.5 pt-2 border-t border-stone-100">
                              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                                <div>
                                  <label className="flex items-center gap-1 text-[11px] font-medium text-stone-500 mb-1">
                                    <Layers className="w-3 h-3 text-emerald-600 shrink-0" />
                                    <span className="truncate">
                                      {buildCollectionSpreadsheetName(
                                        item.categoria
                                      )}
                                      {item.sourceTabGroupKey
                                        ? ` · ${t("pestaña")}`
                                        : ""}
                                    </span>
                                  </label>
                                  <select
                                    value={item.categoria}
                                    disabled={item.status === "saved"}
                                    onChange={(e) =>
                                      updateItemCategory(item.id, e.target.value)
                                    }
                                    className="w-full min-h-[40px] sm:min-h-[32px] px-2.5 py-2 sm:py-1.5 text-sm sm:text-xs border border-stone-300 rounded-lg sm:rounded-md bg-white disabled:bg-stone-50 focus:outline-none focus:border-emerald-600"
                                  >
                                    {categories.map((c) => (
                                      <option key={c.nombre} value={c.nombre}>
                                        {c.nombre}
                                      </option>
                                    ))}
                                  </select>
                                </div>

                                <div>
                                  <label className="flex items-center gap-1 text-[11px] font-medium text-stone-500 mb-1">
                                    <Bookmark className="w-3 h-3 text-emerald-600 shrink-0" />
                                    <span>{t("Pestaña destino")}</span>
                                  </label>
                                  <input
                                    type="text"
                                    disabled={item.status === "saved"}
                                    value={item.targetTabName ?? ""}
                                    placeholder={item.categoria}
                                    onChange={(e) =>
                                      updateItemTabName(item.id, e.target.value)
                                    }
                                    className="w-full min-h-[40px] sm:min-h-[32px] px-2.5 py-2 sm:py-1.5 text-sm sm:text-xs border border-stone-300 rounded-lg sm:rounded-md bg-white disabled:bg-stone-50 focus:outline-none focus:border-emerald-600"
                                  />
                                </div>
                              </div>

                              {catDef.campos.map((field) => {
                                const isCurrency = /\b(moneda|currency|divisa)\b/i.test(
                                  `${field.key} ${field.label}`
                                );
                                const currentVal = item.campos[field.key] ?? "";
                                return (
                                  <div key={field.key}>
                                    <div className="flex items-center justify-between gap-2 mb-1">
                                      <label className="flex items-center gap-1 text-[11px] font-medium text-stone-500">
                                        {isCurrency && (
                                          <Coins className="w-3 h-3 text-emerald-600 shrink-0" />
                                        )}
                                        <span>{field.label}</span>
                                      </label>
                                    {!isCurrency &&
                                      field.tipo !== "number" &&
                                      item.status !== "saved" &&
                                      (NAME_HEADER.test(field.label) ||
                                        NAME_HEADER.test(field.key) ||
                                        DESCRIPTION_HEADER.test(field.label) ||
                                        DESCRIPTION_HEADER.test(field.key)) && (
                                        <AiSuggestButton
                                          target={
                                            NAME_HEADER.test(field.label) || NAME_HEADER.test(field.key)
                                              ? "name"
                                              : "description"
                                          }
                                          getInput={async () => {
                                            const fields: Record<string, string> = {};
                                            for (const f of catDef.campos) {
                                              const v = String(item.campos[f.key] ?? "").trim();
                                              if (v) fields[f.label || f.key] = v;
                                            }
                                            let photo: Blob | null = item.file ?? null;
                                            const link = item.directImageUrl || item.imageUrl || item.previewUrl || "";
                                            if (!photo && /^(blob|data):/i.test(link)) {
                                              photo = await fetch(link).then((r) => r.blob()).catch(() => null);
                                            }
                                            return {
                                              fields,
                                              current: String(currentVal),
                                              photo,
                                              photoUrl: /^https?:/i.test(link) ? link : undefined,
                                            };
                                          }}
                                          onResult={(text) => updateItemField(item.id, field.key, text)}
                                        />
                                      )}
                                    </div>
                                    {isCurrency ? (
                                      <select
                                        disabled={item.status === "saved"}
                                        value={String(currentVal)}
                                        onChange={(e) =>
                                          updateItemField(
                                            item.id,
                                            field.key,
                                            e.target.value
                                          )
                                        }
                                        className="w-full min-h-[40px] sm:min-h-[32px] px-2.5 py-2 sm:py-1.5 text-sm sm:text-xs border border-stone-300 rounded-lg sm:rounded-md bg-white disabled:bg-stone-50 focus:outline-none focus:border-emerald-600"
                                      >
                                        <option value="">{t("Sin especificar")}</option>
                                        <option value="Pesetas">Pesetas</option>
                                        <option value="Euros">Euros</option>
                                        <option value="Dolares">{t("Dolares")}</option>
                                        {currentVal &&
                                          currentVal !== "Pesetas" &&
                                          currentVal !== "Euros" &&
                                          currentVal !== "Dolares" && (
                                            <option value={String(currentVal)}>
                                              {String(currentVal)}
                                            </option>
                                          )}
                                      </select>
                                    ) : (
                                      <input
                                        type={
                                          field.tipo === "number"
                                            ? "number"
                                            : "text"
                                        }
                                        step={
                                          field.tipo === "number"
                                            ? "any"
                                            : undefined
                                        }
                                        disabled={item.status === "saved"}
                                        value={currentVal}
                                        onChange={(e) =>
                                          updateItemField(
                                            item.id,
                                            field.key,
                                            field.tipo === "number"
                                              ? e.target.value === ""
                                                ? ""
                                                : Number(e.target.value)
                                              : e.target.value
                                          )
                                        }
                                        className={`w-full min-h-[40px] sm:min-h-[32px] px-2.5 py-2 sm:py-1.5 text-sm sm:text-xs border border-stone-300 rounded-lg sm:rounded-md bg-white disabled:bg-stone-50 focus:outline-none focus:border-emerald-600 ${
                                          field.tipo === "number"
                                            ? "font-mono-tabular"
                                            : ""
                                        }`}
                                      />
                                    )}
                                  </div>
                                );
                              })}

                              {/* Explicit Imagen field: URL input OR upload file OR re-search */}
                              <div className="pt-1.5 border-t border-stone-100 space-y-2">
                                <div className="flex items-center justify-between gap-2">
                                  <label className="flex items-center gap-1 text-[11px] font-medium text-stone-500">
                                    <Link2 className="w-3 h-3 text-emerald-600 shrink-0" />
                                    <span>{t("Imagen (URL o archivo)")}</span>
                                  </label>
                                  {safeExternalHref(item.imageUrl) ? (
                                    <a
                                      href={safeExternalHref(item.imageUrl)}
                                      target="_blank"
                                      rel="noopener noreferrer"
                                      className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-700 hover:underline whitespace-nowrap py-0.5"
                                    >
                                      <span>{t("Abrir enlace")}</span>
                                      <ExternalLink className="w-3 h-3" />
                                    </a>
                                  ) : null}
                                </div>

                                <div className="flex items-center gap-1.5">
                                  <input
                                    type="url"
                                    disabled={
                                      item.status === "saved" ||
                                      item.searchingImage
                                    }
                                    value={
                                      imageUrlDrafts[item.id] ??
                                      item.imageUrl ??
                                      ""
                                    }
                                    onChange={(e) =>
                                      handleImageUrlInputChange(
                                        item.id,
                                        e.target.value
                                      )
                                    }
                                    onKeyDown={(e) => {
                                      if (e.key === "Enter") {
                                        e.preventDefault();
                                        const val =
                                          imageUrlDrafts[item.id] ??
                                          item.imageUrl ??
                                          "";
                                        void applyImageLinkToItem(item.id, val);
                                      }
                                    }}
                                    placeholder={t("Pega la URL de una imagen...")}
                                    className="flex-1 min-w-0 min-h-[40px] sm:min-h-[32px] px-2.5 py-2 sm:py-1.5 text-sm sm:text-xs border border-stone-300 rounded-lg sm:rounded-md bg-white disabled:bg-stone-50 focus:outline-none focus:border-emerald-600"
                                  />
                                  {item.status === "ready" && (
                                    <button
                                      type="button"
                                      disabled={
                                        item.searchingImage ||
                                        !(
                                          imageUrlDrafts[item.id] ??
                                          item.imageUrl ??
                                          ""
                                        ).trim()
                                      }
                                      onClick={() =>
                                        void applyImageLinkToItem(
                                          item.id,
                                          imageUrlDrafts[item.id] ??
                                            item.imageUrl ??
                                            ""
                                        )
                                      }
                                      className="inline-flex items-center justify-center gap-1 min-h-[40px] sm:min-h-[32px] px-3 sm:px-2.5 py-2 sm:py-1.5 text-xs font-medium text-white bg-stone-900 hover:bg-stone-800 rounded-lg sm:rounded-md disabled:opacity-40 whitespace-nowrap shrink-0"
                                      title={t("Descargar copia desde esta URL")}
                                    >
                                      <Check className="w-3.5 h-3.5 sm:w-3 sm:h-3" />
                                      <span>{t("Usar")}</span>
                                    </button>
                                  )}
                                </div>

                                {linkErrorByItem[item.id] && (
                                  <p className="text-[11px] text-red-700">
                                    {linkErrorByItem[item.id]}
                                  </p>
                                )}

                                {item.status === "ready" &&
                                  !item.searchingImage && (
                                    <div className="flex flex-wrap items-center gap-3 pt-1">
                                      <label className="inline-flex items-center gap-1.5 min-h-[36px] sm:min-h-0 text-xs font-medium text-stone-700 hover:text-emerald-700 cursor-pointer whitespace-nowrap">
                                        <Upload className="w-3.5 h-3.5" />
                                        <span>{t("Subir mi imagen")}</span>
                                        <input
                                          type="file"
                                          accept={IMAGE_ACCEPT}
                                          className="hidden"
                                          onChange={(e) => {
                                            const f = e.target.files?.[0];
                                            if (f) {
                                              replaceItemWithUploadedFile(
                                                item.id,
                                                f
                                              );
                                            }
                                            e.target.value = "";
                                          }}
                                        />
                                      </label>

                                      {aiEnabled && (
                                      <button
                                        type="button"
                                        onClick={() =>
                                          void attachAutoImageToItem(
                                            item.id,
                                            buildSearchQueryFromCampos(
                                              item.campos,
                                              item.fileName
                                            ),
                                            item.categoria
                                          )
                                        }
                                        className="inline-flex items-center gap-1.5 min-h-[36px] sm:min-h-0 text-xs font-medium text-stone-700 hover:text-emerald-700 whitespace-nowrap"
                                      >
                                        <Search className="w-3.5 h-3.5" />
                                        <span>
                                          {item.previewUrl
                                            ? t("Buscar otra foto")
                                            : t("Buscar foto")}
                                        </span>
                                      </button>
                                      )}
                                    </div>
                                  )}
                              </div>
                            </div>
                          )}
                      </div>
                    </article>
                  );
                })}
              </div>
            )}
          </section>
        )}

        {/* Tab 2: Check Ownership ("¿Lo tengo?") */}
        {activeTab === "check" && (
          <CollectionChecker
            token={token}
            folderFiles={folderFiles}
            refreshSignal={sheetRefreshSignal}
            onAuthExpired={handleAuthExpired}
            onAddMissingProduct={handleAddMissingProduct}
            driveStrip={driveStatusStrip}
            driveFolderId={inventarioFolder?.id}
            onOpenRowInSheets={(target) => {
              setOpenRowRequest(target);
              setActiveTab("folder");
            }}
          />
        )}

        {/* Tab 4: Administración (full page) */}
        {activeTab === "admin" && (
          <AdminPage
            email={user?.email}
            folder={inventarioFolder}
            folderOptions={folderOptions}
            onLoadFolders={() => void loadFolderOptions()}
            onSelectFolder={(f, isDefault) => void switchWorkingFolder(isDefault ? null : f)}
            folderLoading={folderLoading}
            fileCount={folderFiles.length}
            onUpload={() => setActiveTab("upload")}
            onOpenFiles={() => setActiveTab("folder")}
            onChangeFolder={() => setShowFolderPicker(true)}
            onLogout={handleLogout}
            driveStrip={driveStatusStrip}
          />
        )}

        {/* Tab 3: Browse "MrSheetsCollector" Drive Folder & Collection Excels */}
        {activeTab === "folder" && (
          <SheetViewer
            token={token}
            folder={inventarioFolder}
            folderFiles={folderFiles}
            refreshSignal={sheetRefreshSignal}
            onAuthExpired={handleAuthExpired}
            onGoToUpload={() => setActiveTab("upload")}
            onRefreshFolder={refreshInventarioFolder}
            driveStrip={driveStatusStrip}
            openRow={openRowRequest}
            onOpenRowDone={() => setOpenRowRequest(null)}
          />
        )}

      </main>

      {showFolderPicker && token && (
        <FolderPickerModal
          token={token}
          current={inventarioFolder}
          isCustom={Boolean(getChosenFolder())}
          onChoose={(f) => void switchWorkingFolder(f)}
          onUseDefault={() => void switchWorkingFolder(null)}
          onClose={() => setShowFolderPicker(false)}
          onAuthExpired={handleAuthExpired}
        />
      )}

      {showConfirmSync && (
        <ConfirmSyncModal
          folderName={inventarioFolder?.name || "MrSheetsCollector"}
          categoryCounts={categoryCounts}
          totalItems={readyItems.length}
          photoFilesToUploadCount={photoFilesToUploadCount}
          useImageFormula={useImageFormula}
          targetSheetName={targetSheet ? displaySheetName(targetSheet.name) : undefined}
          isSyncing={isSyncing}
          onConfirm={handleConfirmSync}
          onCancel={() => setShowConfirmSync(false)}
        />
      )}

    </div>
  );
}
