import {
  CatalogIndexEntry,
  CategoryDefinition,
  DriveFolderInfo,
  FolderSpreadsheetFile,
  SheetMetadata,
} from "../types/inventory";
import {
  buildImageFormula,
  driveImageUrl,
  isImageFormula,
  safeExternalHref,
  sanitizeSheetCell,
} from "./driveImage";
import {
  GOOGLE_CACHE_PREFIX,
  idbDelete,
  idbGet,
  idbSet,
  isOnline,
  markSheetsSynced,
  OFFLINE_TOKEN,
  OfflineError,
} from "./offline";
import { t } from "./i18n";
import { flushPendingWrites, getPendingWrites, queueWrite, type PendingWrite } from "./pendingWrites";

export class WorkspaceAuthError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WorkspaceAuthError";
  }
}

export class WorkspaceServiceDisabledError extends Error {
  activationUrl: string;
  projectNumber: string;

  constructor(message: string, activationUrl: string, projectNumber: string) {
    super(message);
    this.name = "WorkspaceServiceDisabledError";
    this.activationUrl = activationUrl;
    this.projectNumber = projectNumber;
  }
}

async function throwWorkspaceError(res: Response, fallbackMsg: string): Promise<never> {
  const rawText = await res.text();
  try {
    const parsed = JSON.parse(rawText) as {
      error?: {
        message?: string;
        details?: Array<{
          reason?: string;
          metadata?: {
            activationUrl?: string;
            consumer?: string;
            serviceTitle?: string;
          };
        }>;
      };
    };

    const details = parsed.error?.details || [];
    const serviceDisabled = details.find((d) => d.reason === "SERVICE_DISABLED");
    if (serviceDisabled) {
      const activationUrl =
        serviceDisabled.metadata?.activationUrl ||
        "https://console.developers.google.com/";
      const consumer = serviceDisabled.metadata?.consumer || "";
      const projectNumber = consumer.replace("projects/", "");
      const serviceTitle =
        serviceDisabled.metadata?.serviceTitle || "Google Workspace API";

      throw new WorkspaceServiceDisabledError(
        t("{service} está deshabilitada en el proyecto {project}. Habilítala en Google Cloud Console y luego haz clic en Reintentar.", { service: serviceTitle, project: projectNumber }),
        activationUrl,
        projectNumber
      );
    }

    if (parsed.error?.message) {
      throw new Error(`${fallbackMsg}: ${parsed.error.message}`);
    }
  } catch (err) {
    if (err instanceof WorkspaceServiceDisabledError) {
      throw err;
    }
    if (err instanceof Error && err.message.startsWith(fallbackMsg)) {
      throw err;
    }
  }

  throw new Error(`${fallbackMsg}: ${rawText}`);
}

interface CachedResponse {
  status: number;
  body: string;
  savedAt: number;
}

const cacheKey = (url: string) => `${GOOGLE_CACHE_PREFIX}${url}`;

function responseFromCache(cached: CachedResponse): Response {
  return new Response(cached.body, {
    status: cached.status,
    headers: { "Content-Type": "application/json", "X-From-Offline-Cache": "1" },
  });
}

const OFFLINE_CACHE_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000; // 30 days

async function readFromCache(url: string): Promise<Response> {
  const key = cacheKey(url);
  const cached = await idbGet<CachedResponse>(key);
  if (!cached || !cached.savedAt || Date.now() - cached.savedAt > OFFLINE_CACHE_MAX_AGE_MS) {
    if (cached) void idbDelete(key);
    throw new OfflineError(
      t("Sin conexión: estos datos de Google Sheets no se habían descargado antes en este equipo.")
    );
  }
  return responseFromCache(cached);
}

/**
 * Every Google Drive/Sheets call goes through here. Successful reads (GET) are
 * kept in IndexedDB, so with no connection (or in an offline session) the
 * last copy is served instead. Writes need a connection and a real session.
 */
async function workspaceFetch(
  url: string,
  token: string,
  init: RequestInit = {}
): Promise<Response> {
  const isRead = (init.method || "GET").toUpperCase() === "GET";
  const offlineSession = token === OFFLINE_TOKEN;

  if (offlineSession || !isOnline()) {
    if (isRead) return readFromCache(url);
    throw new OfflineError(
      offlineSession && isOnline()
        ? t("Conecta tu cuenta de Google (Administración) para guardar en Google Sheets.")
        : t("Sin conexión: guardar en Google Sheets y Drive necesita internet. Tus productos se quedan en la lista hasta que vuelvas a tener conexión.")
    );
  }

  const headers = new Headers(init.headers);
  headers.set("Authorization", `Bearer ${token}`);
  let res: Response;
  try {
    res = await fetch(url, { ...init, headers });
  } catch (err) {
    // Network dropped (navigator.onLine can lag behind): fall back to the copy.
    if (isRead) return readFromCache(url);
    throw new OfflineError(
      t("Se perdió la conexión con Google. Inténtalo de nuevo cuando vuelvas a tener internet.")
    );
  }

  if (res.status === 401) {
    throw new WorkspaceAuthError(
      t("Tu sesión de Google expiró. Vuelve a iniciar sesión para continuar.")
    );
  }

  if (isRead && res.ok) {
    const body = await res.clone().text();
    void idbSet(cacheKey(url), { status: res.status, body, savedAt: Date.now() });
    markSheetsSynced();
  }
  return res;
}

/**
 * A Sheets edit: sent now when possible; without internet (or without a
 * Google session) it waits on this device, shows in the local copy and is
 * sent when the connection is back. Returns null when it was kept for later.
 */
async function writeOrQueue(
  token: string,
  write: Omit<PendingWrite, "id" | "at">
): Promise<Response | null> {
  if (token === OFFLINE_TOKEN || !isOnline()) {
    await queueWrite(write);
    return null;
  }
  // Edits still waiting go first, so they keep their order.
  if ((await getPendingWrites()).length > 0) {
    const flushed = await flushPendingWrites(token);
    if (flushed.authExpired) {
      throw new WorkspaceAuthError(t("Tu sesión de Google expiró. Vuelve a iniciar sesión para continuar."));
    }
    if (flushed.left > 0) {
      await queueWrite(write);
      return null;
    }
  }
  try {
    return await workspaceFetch(write.url, token, {
      method: write.method,
      headers: { "Content-Type": "application/json" },
      body: write.body,
    });
  } catch (err) {
    if (err instanceof OfflineError) {
      // The connection dropped: keep it for later.
      await queueWrite(write);
      return null;
    }
    throw err;
  }
}

/** Escapes a string literal used inside a Google Drive API `q` single-quoted clause. */
export function escapeDriveQueryLiteral(value: string): string {
  return String(value ?? "").replace(/\\/g, "\\\\").replace(/'/g, "\\'");
}

/** Ensures a Google Drive file/folder ID or 'root' contains only safe identifier characters. */
export function sanitizeDriveId(id: string): string {
  const clean = String(id ?? "").trim();
  if (!/^[a-zA-Z0-9_-]{1,200}$/.test(clean)) {
    throw new Error(t("Identificador de Google Drive no válido."));
  }
  return clean;
}

const PUBLIC_PHOTOS_KEY = "mrsheets:publicDrivePhotos";

/**
 * Whether uploaded photos in Drive get link-sharing ("anyone with the link can view")
 * so Google Sheets =IMAGE() can render thumbnails inside cells. Users can turn this off
 * in Settings to keep uploaded photos strictly private to their Google account.
 */
export function areDrivePhotosPublic(): boolean {
  try {
    return localStorage.getItem(PUBLIC_PHOTOS_KEY) !== "0";
  } catch {
    return true;
  }
}

export function setDrivePhotosPublic(enabled: boolean): void {
  try {
    localStorage.setItem(PUBLIC_PHOTOS_KEY, enabled ? "1" : "0");
  } catch {
    // ignore storage errors
  }
}
/**
 * Puts a photo in a row: uploads it to the Fotos folder in Drive and writes
 * =IMAGE(...) in the column. Without internet it waits on this device and is
 * uploaded when the connection is back. Returns the cell value, or null when
 * it was kept for later.
 */
export async function savePhotoToRow(
  token: string,
  collectorFolderId: string,
  spreadsheetId: string,
  tabTitle: string,
  rowNumber: number,
  col: number,
  file: File
): Promise<string | null> {
  const later = () =>
    queueWrite({
      url: "",
      method: "POST",
      body: "",
      spreadsheetId,
      tabTitle,
      kind: "photo",
      rowNumber,
      photo: { file, folderId: collectorFolderId, col },
    }).then(() => null);
  if (token === OFFLINE_TOKEN || !isOnline()) return later();
  let uploaded: { directImageUrl: string; viewUrl: string };
  try {
    const fotos = await ensureFotosSubfolder(token, collectorFolderId);
    uploaded = await uploadPhotoToDrive(token, file, fotos.id);
  } catch (err) {
    if (err instanceof OfflineError) return later();
    throw err;
  }
  const value = areDrivePhotosPublic()
    ? buildImageFormula(uploaded.directImageUrl)
    : uploaded.viewUrl;
  await updateSheetRowCells(token, spreadsheetId, tabTitle, rowNumber, { [col]: value });
  return value;
}

export function extractSpreadsheetId(input: string): string {
  const trimmed = input.trim();
  const match = trimmed.match(/\/spreadsheets\/d\/([a-zA-Z0-9-_]+)/);
  if (match && match[1]) {
    return match[1];
  }
  return trimmed;
}

export async function listAppSpreadsheets(
  token: string
): Promise<Array<{ id: string; name: string; modifiedTime?: string }>> {
  const query = encodeURIComponent(
    "mimeType='application/vnd.google-apps.spreadsheet' and trashed=false"
  );
  const url = `https://www.googleapis.com/drive/v3/files?q=${query}&fields=files(id,name,modifiedTime)&orderBy=modifiedTime%20desc&pageSize=25`;
  const res = await workspaceFetch(url, token);
  if (!res.ok) {
    await throwWorkspaceError(res, t("No se pudieron listar tus hojas de cálculo"));
  }
  const data = (await res.json()) as {
    files?: Array<{ id: string; name: string; modifiedTime?: string }>;
  };
  return data.files || [];
}

async function ensureFolder(
  token: string,
  folderName: string,
  parentId?: string
): Promise<DriveFolderInfo> {
  const escaped = escapeDriveQueryLiteral(folderName);
  const safeParent = parentId ? sanitizeDriveId(parentId) : undefined;
  const parentClause = safeParent ? ` and '${safeParent}' in parents` : "";
  const q = encodeURIComponent(
    `name='${escaped}' and mimeType='application/vnd.google-apps.folder' and trashed=false${parentClause}`
  );

  const searchRes = await workspaceFetch(
    `https://www.googleapis.com/drive/v3/files?q=${q}&fields=files(id,name,webViewLink)&pageSize=1`,
    token
  );

  if (searchRes.ok) {
    const found = (await searchRes.json()) as {
      files?: Array<{ id: string; name: string; webViewLink?: string }>;
    };
    if (found.files && found.files.length > 0) {
      const f = found.files[0];
      return {
        id: f.id,
        name: f.name,
        url:
          safeExternalHref(f.webViewLink) ||
          `https://drive.google.com/drive/folders/${encodeURIComponent(f.id)}`,
      };
    }
  }

  const body: Record<string, unknown> = {
    name: folderName,
    mimeType: "application/vnd.google-apps.folder",
  };
  if (safeParent) {
    body.parents = [safeParent];
  }

  const createRes = await workspaceFetch(
    "https://www.googleapis.com/drive/v3/files?fields=id,name,webViewLink",
    token,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }
  );

  if (!createRes.ok) {
    await throwWorkspaceError(
      createRes,
      t("No se pudo crear la carpeta «{name}» en Google Drive", { name: folderName })
    );
  }

  const created = (await createRes.json()) as {
    id: string;
    name: string;
    webViewLink?: string;
  };
  return {
    id: created.id,
    name: created.name,
    url:
      safeExternalHref(created.webViewLink) ||
      `https://drive.google.com/drive/folders/${encodeURIComponent(created.id)}`,
  };
}

// ---- Working folder (where the collection Sheets live) ----

const CHOSEN_FOLDER_KEY = "mrsheets:driveFolder";

/** Folder chosen in Administración, or null for the default MrSheetsCollector. */
export function getChosenFolder(): DriveFolderInfo | null {
  try {
    const raw = localStorage.getItem(CHOSEN_FOLDER_KEY);
    const parsed = raw ? (JSON.parse(raw) as DriveFolderInfo) : null;
    if (!parsed?.id || !/^[a-zA-Z0-9_-]{1,200}$/.test(parsed.id)) return null;
    return {
      id: parsed.id,
      name: String(parsed.name ?? ""),
      url:
        safeExternalHref(parsed.url) ||
        `https://drive.google.com/drive/folders/${encodeURIComponent(parsed.id)}`,
    };
  } catch {
    return null;
  }
}

export function setChosenFolder(folder: DriveFolderInfo | null): void {
  try {
    if (folder) localStorage.setItem(CHOSEN_FOLDER_KEY, JSON.stringify(folder));
    else localStorage.removeItem(CHOSEN_FOLDER_KEY);
  } catch {
    // ignore storage errors
  }
}

/** The working folder: the chosen one if it still exists, else MrSheetsCollector. */
export async function ensureMrSheetsCollectorFolder(
  token: string
): Promise<DriveFolderInfo> {
  const chosen = getChosenFolder();
  if (chosen) {
    try {
      const res = await workspaceFetch(
        `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(
          chosen.id
        )}?fields=id,name,webViewLink,trashed&supportsAllDrives=true`,
        token
      );
      if (res.ok) {
        const f = (await res.json()) as {
          id: string;
          name: string;
          webViewLink?: string;
          trashed?: boolean;
        };
        if (!f.trashed) {
          return {
            id: f.id,
            name: f.name,
            url:
              safeExternalHref(f.webViewLink) ||
              `https://drive.google.com/drive/folders/${encodeURIComponent(f.id)}`,
          };
        }
      }
      // Deleted or no longer accessible: go back to the default folder.
      setChosenFolder(null);
    } catch (err) {
      if (err instanceof OfflineError) return chosen;
      if (err instanceof WorkspaceAuthError) throw err;
      setChosenFolder(null);
    }
  }
  return ensureFolder(token, "MrSheetsCollector");
}

/** The default MrSheetsCollector folder (created if missing). */
export async function getDefaultCollectorFolder(token: string): Promise<DriveFolderInfo> {
  return ensureFolder(token, "MrSheetsCollector");
}

/**
 * Creates a folder inside parentId. Folders made by the app can hold new
 * collection Sheets and photos (the app may only write where it created).
 */
export async function createDriveFolder(
  token: string,
  name: string,
  parentId: string
): Promise<DriveFolderInfo> {
  const safeParent = sanitizeDriveId(parentId);
  const res = await workspaceFetch(
    "https://www.googleapis.com/drive/v3/files?fields=id,name,webViewLink&supportsAllDrives=true",
    token,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name,
        mimeType: "application/vnd.google-apps.folder",
        parents: [safeParent],
      }),
    }
  );
  if (!res.ok) {
    await throwWorkspaceError(res, t("No se pudo crear la carpeta «{name}»", { name }));
  }
  const f = (await res.json()) as { id: string; name: string; webViewLink?: string };
  return {
    id: f.id,
    name: f.name,
    url:
      safeExternalHref(f.webViewLink) ||
      `https://drive.google.com/drive/folders/${encodeURIComponent(f.id)}`,
  };
}

/**
 * Folders to choose from: the subfolders of parentId ("root" = My Drive), or,
 * with a search text, every folder whose name contains it.
 */
export async function listDriveFolders(
  token: string,
  parentId: string,
  search?: string
): Promise<DriveFolderInfo[]> {
  const trimmedSearch = search?.trim() || "";
  const where = trimmedSearch
    ? `name contains '${escapeDriveQueryLiteral(trimmedSearch)}'`
    : `'${sanitizeDriveId(parentId)}' in parents`;
  const q = encodeURIComponent(
    `${where} and mimeType='application/vnd.google-apps.folder' and trashed=false`
  );
  const res = await workspaceFetch(
    `https://www.googleapis.com/drive/v3/files?q=${q}&fields=files(id,name,webViewLink)&orderBy=name&pageSize=200&supportsAllDrives=true&includeItemsFromAllDrives=true`,
    token
  );
  if (!res.ok) {
    await throwWorkspaceError(res, t("No se pudieron listar las carpetas de Google Drive"));
  }
  const data = (await res.json()) as {
    files?: Array<{ id: string; name: string; webViewLink?: string }>;
  };
  return (data.files || []).map((f) => ({
    id: f.id,
    name: f.name,
    url:
      safeExternalHref(f.webViewLink) ||
      `https://drive.google.com/drive/folders/${encodeURIComponent(f.id)}`,
  }));
}

export async function ensureFotosSubfolder(
  token: string,
  collectorFolderId: string
): Promise<DriveFolderInfo> {
  return ensureFolder(token, "Fotos", collectorFolderId);
}

export async function listSpreadsheetsInFolder(
  token: string,
  folderId: string
): Promise<FolderSpreadsheetFile[]> {
  const safeFolder = sanitizeDriveId(folderId);
  const q = encodeURIComponent(
    `'${safeFolder}' in parents and mimeType='application/vnd.google-apps.spreadsheet' and trashed=false`
  );
  const res = await workspaceFetch(
    `https://www.googleapis.com/drive/v3/files?q=${q}&fields=files(id,name,webViewLink,modifiedTime)&orderBy=modifiedTime%20desc&pageSize=50`,
    token
  );
  if (!res.ok) {
    await throwWorkspaceError(
      res,
      t("No se pudieron listar los archivos dentro de MrSheetsCollector")
    );
  }
  const data = (await res.json()) as {
    files?: Array<{
      id: string;
      name: string;
      webViewLink?: string;
      modifiedTime?: string;
    }>;
  };
  return (data.files || []).map((f) => ({
    id: f.id,
    name: f.name,
    webViewLink:
      safeExternalHref(f.webViewLink) ||
      `https://docs.google.com/spreadsheets/d/${encodeURIComponent(f.id)}/edit`,
    modifiedTime: f.modifiedTime,
  }));
}

export async function getSpreadsheetMetadata(
  token: string,
  spreadsheetId: string
): Promise<SheetMetadata> {
  const cleanId = extractSpreadsheetId(spreadsheetId);
  const url = `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(
    cleanId
  )}?fields=spreadsheetId,spreadsheetUrl,properties.title,sheets.properties(sheetId,title)`;

  const res = await workspaceFetch(url, token);
  if (!res.ok) {
    await throwWorkspaceError(
      res,
      t("No se pudo abrir esa hoja de cálculo. Verifica el enlace o ID")
    );
  }

  const data = (await res.json()) as {
    spreadsheetId: string;
    spreadsheetUrl: string;
    properties: { title: string };
    sheets: Array<{ properties: { sheetId: number; title: string } }>;
  };

  return {
    spreadsheetId: data.spreadsheetId,
    title: data.properties.title,
    spreadsheetUrl:
      safeExternalHref(data.spreadsheetUrl) ||
      `https://docs.google.com/spreadsheets/d/${encodeURIComponent(data.spreadsheetId)}/edit`,
    sheets: (data.sheets || []).map((s) => ({
      sheetId: s.properties.sheetId,
      title: s.properties.title,
    })),
  };
}

async function createSpreadsheetInFolder(
  token: string,
  folderId: string,
  fileName: string
): Promise<SheetMetadata> {
  const createRes = await workspaceFetch(
    "https://www.googleapis.com/drive/v3/files?fields=id,name,webViewLink",
    token,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: fileName.trim().slice(0, 100) || "Inventario",
        mimeType: "application/vnd.google-apps.spreadsheet",
        parents: [folderId],
      }),
    }
  );

  if (!createRes.ok) {
    await throwWorkspaceError(
      createRes,
      t("No se pudo crear el archivo «{name}» en la carpeta MrSheetsCollector", { name: fileName })
    );
  }

  const created = (await createRes.json()) as { id: string };
  return getSpreadsheetMetadata(token, created.id);
}

/** Name shown to the user: hides the internal "-MrSheetsCollector" suffix. */
export function displaySheetName(fileName: string): string {
  return fileName.replace(/\s*-\s*MrSheetsCollector$/i, "").trim() || fileName;
}

export function buildCollectionSpreadsheetName(
  collectionName: string
): string {
  const base = collectionName.trim() || "General";
  const suffixed = /-MrSheetsCollector$/i.test(base)
    ? base
    : `${base}-MrSheetsCollector`;
  return suffixed.slice(0, 100);
}

export async function findOrCreateCategorySpreadsheet(
  token: string,
  folderId: string,
  categoryName: string
): Promise<SheetMetadata> {
  const cleanName = buildCollectionSpreadsheetName(categoryName);
  const escaped = escapeDriveQueryLiteral(cleanName);
  const safeFolder = sanitizeDriveId(folderId);
  const q = encodeURIComponent(
    `'${safeFolder}' in parents and name='${escaped}' and mimeType='application/vnd.google-apps.spreadsheet' and trashed=false`
  );

  const searchRes = await workspaceFetch(
    `https://www.googleapis.com/drive/v3/files?q=${q}&fields=files(id,name)&pageSize=1`,
    token
  );

  if (searchRes.ok) {
    const found = (await searchRes.json()) as {
      files?: Array<{ id: string }>;
    };
    if (found.files && found.files.length > 0) {
      return getSpreadsheetMetadata(token, found.files[0].id);
    }
  }

  return createSpreadsheetInFolder(token, folderId, cleanName);
}

export async function uploadPhotoToDrive(
  token: string,
  file: File,
  fotosFolderId: string
): Promise<{ fileId: string; viewUrl: string; directImageUrl: string }> {
  const safeFolder = sanitizeDriveId(fotosFolderId);
  const safeBaseName = file.name.replace(/[^\p{L}\p{N}._-]+/gu, "_").slice(0, 120) || "foto.jpg";
  const metadata = {
    name: `${Date.now()}_${safeBaseName}`,
    parents: [safeFolder],
  };

  const form = new FormData();
  form.append(
    "metadata",
    new Blob([JSON.stringify(metadata)], { type: "application/json" })
  );
  form.append("file", file);

  const uploadRes = await workspaceFetch(
    "https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,webViewLink",
    token,
    {
      method: "POST",
      body: form,
    }
  );

  if (!uploadRes.ok) {
    const txt = await uploadRes.text();
    throw new Error(`${t("Error subiendo foto a Google Drive")}: ${txt}`);
  }

  const uploaded = (await uploadRes.json()) as {
    id: string;
    webViewLink?: string;
  };
  const safeUploadedId = sanitizeDriveId(uploaded.id);

  if (areDrivePhotosPublic()) {
    await workspaceFetch(
      `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(safeUploadedId)}/permissions`,
      token,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ role: "reader", type: "anyone" }),
      }
    ).catch(() => {
      // Non-fatal if organization policy restricts public links
    });
  }

  return {
    fileId: safeUploadedId,
    viewUrl:
      safeExternalHref(uploaded.webViewLink) ||
      `https://drive.google.com/file/d/${encodeURIComponent(safeUploadedId)}/view`,
    directImageUrl: driveImageUrl(safeUploadedId),
  };
}

const normHeader = (s: string) =>
  s.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "");

/** True when the tab has the columns this app writes for the collection. */
export function headersMatchCategory(headers: string[], categoryDef: CategoryDefinition): boolean {
  const expected = [
    "Fecha Registro",
    ...categoryDef.campos.map((c) => c.label),
    "Foto URL",
    "Vista Previa",
  ].map(normHeader);
  const got = headers.map(normHeader);
  return expected.every((h, i) => got[i] === h);
}

/** One row laid out under the tab's own headers (names compared loosely). */
export function rowForHeaders(
  headers: string[],
  categoryDef: CategoryDefinition,
  campos: Record<string, string | number>,
  extra: { date: string; url: string; preview: string }
): Array<string | number> {
  const row: Array<string | number> = headers.map(() => "");
  const used = new Set<number>();
  const put = (col: number, value: string | number) => {
    if (col < 0 || used.has(col) || value === "" || value === undefined || value === null) return;
    row[col] = value;
    used.add(col);
  };
  const keys = headers.map(normHeader);
  const findCol = (test: (key: string, raw: string) => boolean) =>
    keys.findIndex((k, i) => !used.has(i) && test(k, headers[i]));

  for (const field of categoryDef.campos) {
    const names = [normHeader(field.label), normHeader(field.key)].filter(Boolean);
    const quantityField = [field.key, field.label].some((name) =>
      /^(cantidad|stock|unidades|existencias|qty|quantity)$/.test(normHeader(name))
    );
    put(
      findCol((k, raw) =>
        names.includes(k) ||
        (quantityField && /^(stock|existencias|cantidad|unidades|qty|quantity)$/i.test(raw.trim()))
      ),
      campos[field.key]
    );
  }
  put(findCol((_, h) => /vista\s*previa|preview|miniatura/i.test(h)), extra.preview);
  put(findCol((_, h) => /foto\s*url|^url$|enlace|link/i.test(h)), extra.url);
  put(findCol((_, h) => /fecha|date/i.test(h)), extra.date);
  put(findCol((_, h) => /^(stock|existencias|cantidad|unidades)$/i.test(h.trim())), 1);
  // The name goes to the title column when no field had that header.
  const nameField = categoryDef.campos.find((f) => f.tipo !== "number");
  if (
    nameField &&
    !row.some((value) => value !== "" && value === campos[nameField.key])
  ) {
    put(
      findCol((_, h) => /t[ií]tulo|title|nombre|name|producto|product|obra/i.test(h)),
      campos[nameField.key]
    );
  }
  return row;
}

export async function ensureCategoryTabAndAppend(
  token: string,
  spreadsheetId: string,
  categoryDef: CategoryDefinition,
  rowsPayload: Array<{
    campos: Record<string, string | number>;
    imageUrl?: string;
    directImageUrl?: string;
  }>,
  useImageFormula: boolean,
  options?: { useFirstTabIfSingle?: boolean; tabTitle?: string }
): Promise<{ tabTitle: string; appendedCount: number }> {
  const metadata = await getSpreadsheetMetadata(token, spreadsheetId);
  const desiredTabTitle =
    (options?.tabTitle?.trim() || categoryDef.nombre.trim()).slice(0, 100) ||
    "General";

  let targetSheet = metadata.sheets.find((s) => s.title === desiredTabTitle);

  // Only rename the single default sheet (Sheet1 / Hoja 1) on a freshly created spreadsheet,
  // so subsequent imported tabs create new tabs instead of overwriting an already-named tab.
  if (
    !targetSheet &&
    options?.useFirstTabIfSingle &&
    metadata.sheets.length === 1 &&
    /^(sheet1|hoja\s*1)$/i.test(metadata.sheets[0].title.trim())
  ) {
    const firstSheet = metadata.sheets[0];
    const renameRes = await workspaceFetch(
      `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(
        spreadsheetId
      )}:batchUpdate`,
      token,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          requests: [
            {
              updateSheetProperties: {
                properties: {
                  sheetId: firstSheet.sheetId,
                  title: desiredTabTitle,
                },
                fields: "title",
              },
            },
          ],
        }),
      }
    );
    if (renameRes.ok) {
      targetSheet = { sheetId: firstSheet.sheetId, title: desiredTabTitle };
    } else {
      targetSheet = firstSheet;
    }
  }

  if (!targetSheet) {
    const addRes = await workspaceFetch(
      `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(
        spreadsheetId
      )}:batchUpdate`,
      token,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          requests: [
            {
              addSheet: {
                properties: {
                  title: desiredTabTitle,
                },
              },
            },
          ],
        }),
      }
    );

    if (!addRes.ok) {
      const txt = await addRes.text();
      throw new Error(`${t("No se pudo crear la pestaña «{name}»", { name: desiredTabTitle })}: ${txt}`);
    }

    const addData = (await addRes.json()) as {
      replies?: Array<{
        addSheet?: { properties?: { sheetId: number; title: string } };
      }>;
    };
    const createdProps = addData.replies?.[0]?.addSheet?.properties;
    if (createdProps) {
      targetSheet = {
        sheetId: createdProps.sheetId,
        title: createdProps.title,
      };
    } else {
      targetSheet = { sheetId: 0, title: desiredTabTitle };
    }
  }

  const activeTabTitle = targetSheet.title;
  const safeRange = `'${activeTabTitle.replace(/'/g, "''")}'!1:1`;
  const headerRes = await workspaceFetch(
    `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(
      spreadsheetId
    )}/values/${encodeURIComponent(safeRange)}`,
    token
  );

  let needsHeaders = true;
  let existingHeaders: string[] = [];
  if (headerRes.ok) {
    const headerJson = (await headerRes.json()) as { values?: string[][] };
    if (
      headerJson.values &&
      headerJson.values.length > 0 &&
      headerJson.values[0].length > 0
    ) {
      needsHeaders = false;
      existingHeaders = headerJson.values[0].map((h) => String(h ?? ""));
    }
  }

  const now = new Date();
  const formattedDate = `${now.getFullYear()}-${String(
    now.getMonth() + 1
  ).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")} ${String(
    now.getHours()
  ).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;

  const valuesToAppend: Array<Array<string | number>> = [];

  if (needsHeaders) {
    valuesToAppend.push(
      [
        "Fecha Registro",
        ...categoryDef.campos.map((c) => c.label),
        "Foto URL",
        "Vista Previa",
      ].map((h) => sanitizeSheetCell(h))
    );
  }

  // A tab that already has its own columns: each value goes under its header.
  const usesOwnColumns =
    existingHeaders.length > 0 &&
    !headersMatchCategory(existingHeaders, categoryDef);

  for (const item of rowsPayload) {
    const url = safeExternalHref(item.imageUrl) || "";
    const formulaSource = item.directImageUrl || url || "";
    const previewFormula =
      useImageFormula && formulaSource ? buildImageFormula(formulaSource) : "";
    if (usesOwnColumns) {
      valuesToAppend.push(
        rowForHeaders(existingHeaders, categoryDef, item.campos, {
          date: formattedDate,
          url,
          preview: previewFormula,
        }).map((cell) => sanitizeSheetCell(cell))
      );
      continue;
    }
    const row: Array<string | number> = [formattedDate];
    for (const field of categoryDef.campos) {
      const val = item.campos[field.key];
      row.push(
        val !== undefined && val !== null ? sanitizeSheetCell(val) : ""
      );
    }
    row.push(sanitizeSheetCell(url), sanitizeSheetCell(previewFormula));
    valuesToAppend.push(row);
  }

  const appendRange = `'${activeTabTitle.replace(/'/g, "''")}'!A1`;
  const appendRes = await workspaceFetch(
    `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(
      spreadsheetId
    )}/values/${encodeURIComponent(
      appendRange
    )}:append?valueInputOption=USER_ENTERED&insertDataOption=INSERT_ROWS`,
    token,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        values: valuesToAppend,
      }),
    }
  );

  if (!appendRes.ok) {
    const txt = await appendRes.text();
    throw new Error(`${t("Error escribiendo en «{name}»", { name: activeTabTitle })}: ${txt}`);
  }

  if (targetSheet) {
    const currencyColIndices = categoryDef.campos
      .map((c, idx) =>
        /\b(moneda|currency|divisa)\b/i.test(`${c.key} ${c.label}`)
          ? idx + 1
          : -1
      )
      .filter((idx) => idx >= 0);

    const formatRequests: Array<Record<string, unknown>> = [];
    if (needsHeaders) {
      formatRequests.push({
        repeatCell: {
          range: {
            sheetId: targetSheet.sheetId,
            startRowIndex: 0,
            endRowIndex: 1,
          },
          cell: {
            userEnteredFormat: {
              textFormat: { bold: true },
            },
          },
          fields: "userEnteredFormat.textFormat.bold",
        },
      });
    }

    for (const colIdx of currencyColIndices) {
      formatRequests.push({
        setDataValidation: {
          range: {
            sheetId: targetSheet.sheetId,
            startRowIndex: 1,
            startColumnIndex: colIdx,
            endColumnIndex: colIdx + 1,
          },
          rule: {
            condition: {
              type: "ONE_OF_LIST",
              values: [
                { userEnteredValue: "Pesetas" },
                { userEnteredValue: "Euros" },
                { userEnteredValue: "Dolares" },
              ],
            },
            showCustomUi: true,
            strict: false,
          },
        },
      });
    }

    if (formatRequests.length > 0) {
      await workspaceFetch(
        `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(
          spreadsheetId
        )}:batchUpdate`,
        token,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            requests: formatRequests,
          }),
        }
      ).catch(() => {
        // Non-fatal formatting failure
      });
    }
  }

  return { tabTitle: activeTabTitle, appendedCount: rowsPayload.length };
}

export async function createBackupCopySpreadsheet(
  token: string,
  folderId: string,
  backupTitle: string,
  groups: Array<{
    categoryDef: CategoryDefinition;
    rows: Array<{
      campos: Record<string, string | number>;
      imageUrl?: string;
      directImageUrl?: string;
    }>;
  }>,
  useImageFormula: boolean
): Promise<SheetMetadata> {
  const backupMeta = await createSpreadsheetInFolder(
    token,
    folderId,
    backupTitle
  );

  for (let idx = 0; idx < groups.length; idx++) {
    const group = groups[idx];
    await ensureCategoryTabAndAppend(
      token,
      backupMeta.spreadsheetId,
      group.categoryDef,
      group.rows,
      useImageFormula,
      { useFirstTabIfSingle: idx === 0 }
    );
  }

  return getSpreadsheetMetadata(token, backupMeta.spreadsheetId);
}

export async function readSheetTabRows(
  token: string,
  spreadsheetId: string,
  tabTitle: string,
  valueRenderOption: "FORMATTED_VALUE" | "FORMULA" = "FORMATTED_VALUE"
): Promise<string[][]> {
  const safeRange = `'${tabTitle.replace(/'/g, "''")}'!A:ZZ`;
  const res = await workspaceFetch(
    `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(
      spreadsheetId
    )}/values/${encodeURIComponent(safeRange)}?valueRenderOption=${valueRenderOption}`,
    token
  );
  if (!res.ok) {
    await throwWorkspaceError(
      res,
      t("No se pudieron leer las filas de «{name}»", { name: tabTitle })
    );
  }
  const data = (await res.json()) as { values?: string[][] };
  return data.values || [];
}

/** Column letter for a 0-based index: 0 → A, 25 → Z, 26 → AA. */
function columnLetter(index: number): string {
  let n = index + 1;
  let out = "";
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

function tabRange(tabTitle: string, range: string): string {
  return `'${tabTitle.replace(/'/g, "''")}'!${range}`;
}

/**
 * Reads one row as it is stored (formulas such as =IMAGE(...) included), so it
 * can be edited without losing them. rowNumber is the sheet row (header = 1).
 */
export async function readSheetRow(
  token: string,
  spreadsheetId: string,
  tabTitle: string,
  rowNumber: number
): Promise<string[]> {
  const range = tabRange(tabTitle, `A${rowNumber}:ZZ${rowNumber}`);
  let res: Response;
  try {
    res = await workspaceFetch(
      `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(
        spreadsheetId
      )}/values/${encodeURIComponent(range)}?valueRenderOption=FORMULA`,
      token
    );
  } catch (err) {
    if (!(err instanceof OfflineError)) throw err;
    // Without internet this row alone was never saved here, but the whole
    // tab usually is (it was seen in Sheets or searched): take it from there.
    for (const render of ["FORMULA", "FORMATTED_VALUE"] as const) {
      try {
        const rows = await readSheetTabRows(token, spreadsheetId, tabTitle, render);
        return (rows[rowNumber - 1] || []).map((v) => String(v ?? ""));
      } catch {
        // try the other copy
      }
    }
    throw err;
  }
  if (!res.ok) {
    await throwWorkspaceError(res, t("No se pudo leer la fila {n}", { n: rowNumber }));
  }
  const data = (await res.json()) as { values?: string[][] };
  return (data.values?.[0] || []).map((v) => String(v ?? ""));
}

/**
 * Writes only the cells that changed in one row (column index → new value).
 * Values are entered as if typed in Google Sheets, so numbers stay numbers.
 */
export async function updateSheetRowCells(
  token: string,
  spreadsheetId: string,
  tabTitle: string,
  rowNumber: number,
  changes: Record<number, string | number>
): Promise<void> {
  const safeChanges: Record<number, string | number> = {};
  const data = Object.entries(changes).map(([col, value]) => {
    const colNum = Number(col);
    const safeVal = sanitizeSheetCell(value);
    safeChanges[colNum] = safeVal;
    const cell = `${columnLetter(colNum)}${rowNumber}`;
    return { range: tabRange(tabTitle, cell), values: [[safeVal]] };
  });
  if (data.length === 0) return;
  const res = await writeOrQueue(token, {
    url: `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(
      spreadsheetId
    )}/values:batchUpdate`,
    method: "POST",
    body: JSON.stringify({ valueInputOption: "USER_ENTERED", data }),
    spreadsheetId,
    tabTitle,
    kind: "cells",
    rowNumber,
    changes: safeChanges,
  });
  if (res && !res.ok) {
    await throwWorkspaceError(res, t("No se pudo guardar la fila {n} en Google Sheets", { n: rowNumber }));
  }
}

/** Adds one row at the end of the tab's data (values entered as if typed). */
export async function appendSheetRow(
  token: string,
  spreadsheetId: string,
  tabTitle: string,
  values: Array<string | number>
): Promise<number | null> {
  const safeValues = values.map((v) => sanitizeSheetCell(v));
  const res = await writeOrQueue(token, {
    url: `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(
      spreadsheetId
    )}/values/${encodeURIComponent(
      tabRange(tabTitle, "A1")
    )}:append?valueInputOption=USER_ENTERED&insertDataOption=INSERT_ROWS`,
    method: "POST",
    body: JSON.stringify({ values: [safeValues] }),
    spreadsheetId,
    tabTitle,
    kind: "append",
    values: safeValues,
  });
  if (!res) return null; // kept for later: its row number isn't known yet
  if (!res.ok) {
    await throwWorkspaceError(res, t("No se pudo añadir la fila en Google Sheets"));
  }
  // Row number where it was written ("'Tab'!A12:K12" → 12).
  const data = (await res.json().catch(() => null)) as { updates?: { updatedRange?: string } } | null;
  const m = data?.updates?.updatedRange?.match(/![A-Z]+(\d+)/);
  return m ? Number(m[1]) : null;
}

/** Shows a cell as a number with two decimals (0.00). */
export async function setCellNumberFormat(
  token: string,
  spreadsheetId: string,
  sheetId: number,
  rowNumber: number,
  col: number,
  pattern = "0.00"
): Promise<void> {
  const res = await writeOrQueue(token, {
    url: `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}:batchUpdate`,
    method: "POST",
    spreadsheetId,
    tabTitle: "",
    kind: "format",
    body: JSON.stringify({
        requests: [
          {
            repeatCell: {
              range: {
                sheetId,
                startRowIndex: rowNumber - 1,
                endRowIndex: rowNumber,
                startColumnIndex: col,
                endColumnIndex: col + 1,
              },
              cell: { userEnteredFormat: { numberFormat: { type: "NUMBER", pattern } } },
              fields: "userEnteredFormat.numberFormat",
            },
          },
        ],
      }),
  });
  if (res && !res.ok) {
    await throwWorkspaceError(res, t("No se pudo dar formato a la celda"));
  }
}

/** Adds an empty tab to a spreadsheet. */
export async function addSheetTab(
  token: string,
  spreadsheetId: string,
  title: string
): Promise<void> {
  const res = await workspaceFetch(
    `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}:batchUpdate`,
    token,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ requests: [{ addSheet: { properties: { title } } }] }),
    }
  );
  if (!res.ok) {
    await throwWorkspaceError(res, t("No se pudo crear la pestaña «{name}»", { name: title }));
  }
}

/**
 * Rows for showing on screen: the visible values, except =IMAGE(...) cells,
 * which keep their formula so the photo can be shown.
 */
export async function readSheetTabRowsForDisplay(
  token: string,
  spreadsheetId: string,
  tabTitle: string
): Promise<string[][]> {
  const [shown, formulas] = await Promise.all([
    readSheetTabRows(token, spreadsheetId, tabTitle, "FORMATTED_VALUE"),
    readSheetTabRows(token, spreadsheetId, tabTitle, "FORMULA"),
  ]);
  const rowCount = Math.max(shown.length, formulas.length);
  return Array.from({ length: rowCount }, (_, r) => {
    const a = shown[r] || [];
    const b = formulas[r] || [];
    return Array.from({ length: Math.max(a.length, b.length) }, (_, c) => {
      const f = String(b[c] ?? "");
      return isImageFormula(f) ? f : String(a[c] ?? "");
    });
  });
}

export async function loadAllCollectionsCatalog(
  token: string,
  folderFiles: FolderSpreadsheetFile[]
): Promise<CatalogIndexEntry[]> {
  // Prefer individual collection files; exclude consolidated Copia_* backups if collection files exist
  const collectionFiles = folderFiles.filter(
    (f) => !f.name.startsWith("Copia_")
  );
  const targetFiles =
    collectionFiles.length > 0 ? collectionFiles : folderFiles;

  const entries: CatalogIndexEntry[] = [];

  for (const file of targetFiles) {
    const meta = await getSpreadsheetMetadata(token, file.id);
    for (const sheet of meta.sheets) {
      const rows = await readSheetTabRows(token, file.id, sheet.title);
      if (rows.length < 2) continue;

      const headers = rows[0];
      const baseCollectionName = file.name.replace(
        /-(MrSheetsCollector|inventarioIA)$/i,
        ""
      );
      const collectionLabel =
        meta.sheets.length > 1
          ? `${baseCollectionName} (${sheet.title})`
          : baseCollectionName;

      for (let i = 1; i < rows.length; i++) {
        const row = rows[i];
        if (!row.some((cell) => String(cell).trim() !== "")) continue;

        let fotoUrl = "";
        const pairs: string[] = [];
        const campos: Record<string, string> = {};

        for (let c = 0; c < headers.length; c++) {
          const h = (headers[c] || `Col_${c + 1}`).trim();
          const val = String(row[c] ?? "").trim();
          if (!val) continue;
          if (h === "Foto URL") {
            const safe = safeExternalHref(val);
            if (!fotoUrl && safe) fotoUrl = safe;
          } else if (val.startsWith("https://") && !fotoUrl) {
            const safe = safeExternalHref(val);
            if (safe) fotoUrl = safe;
          } else if (h !== "Fecha Registro" && h !== "Vista Previa") {
            pairs.push(`${h}: ${val}`);
            campos[h] = val;
          }
        }

        if (pairs.length === 0) continue;

        entries.push({
          id: `${file.id}-${sheet.sheetId}-${i + 1}`,
          coleccion: collectionLabel,
          baseColeccion: baseCollectionName,
          fila: i + 1,
          resumen: pairs.join(" · "),
          campos,
          fotoUrl: fotoUrl || undefined,
          spreadsheetId: file.id,
          tabTitle: sheet.title,
        });
      }
    }
  }

  return entries;
}

