import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  aiBusyCallbacks: new Set<(busy: boolean) => void>(),
}));

vi.mock("../../src/lib/firebaseAuth", () => ({
  initAuth: vi.fn((_onUser: unknown, onSignedOut: () => void) => {
    onSignedOut();
    return vi.fn();
  }),
  googleSignIn: vi.fn(),
  googleSignInDirect: vi.fn(),
  logout: vi.fn().mockResolvedValue(undefined),
  clearCachedToken: vi.fn(),
  getGoogleProjectId: vi.fn(() => "proj-123"),
  requestGeminiPermission: vi.fn(),
  preloadGoogleIdentity: vi.fn(),
}));

vi.mock("../../src/lib/offline", () => ({
  OFFLINE_TOKEN: "__offline__",
  getRememberedUser: vi.fn(() => null),
  rememberUser: vi.fn(),
  forgetUser: vi.fn(),
  useLastSheetsSync: vi.fn(() => 1700000000000),
  formatSyncTime: vi.fn(() => "14 nov"),
  isOnline: vi.fn(() => true),
  useOnline: vi.fn(() => true),
  onOnlineChange: vi.fn(() => () => {}),
  idbGet: vi.fn().mockResolvedValue(undefined),
  idbSet: vi.fn().mockResolvedValue(undefined),
  idbEntries: vi.fn().mockResolvedValue([]),
  idbDelete: vi.fn().mockResolvedValue(undefined),
  idbDeletePrefix: vi.fn().mockResolvedValue(undefined),
  GOOGLE_CACHE_PREFIX: "gapi:",
  markSheetsSynced: vi.fn(),
}));

vi.mock("../../src/lib/aiProvider", () => ({
  aiFetch: vi.fn(),
  aiHeaders: vi.fn(() => ({ "X-AI": "1" })),
  isAiBusy: vi.fn(() => false),
  onAiBusyChange: vi.fn((cb: (busy: boolean) => void) => {
    mocks.aiBusyCallbacks.add(cb);
    return () => {
      mocks.aiBusyCallbacks.delete(cb);
    };
  }),
  connectGoogleAccountGemini: vi.fn().mockResolvedValue(false),
  useAiEnabled: vi.fn(() => false),
  isAiEnabled: vi.fn(() => false),
}));

vi.mock("../../src/lib/aiSuggest", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/lib/aiSuggest")>();
  return {
    ...actual,
    suggestWithAi: vi.fn().mockResolvedValue("Título IA Sugerido"),
    suggestLocally: vi.fn().mockResolvedValue("Título Local Sugerido"),
  };
});

vi.mock("../../src/lib/workspaceApi", () => ({
  setApiAuthToken: vi.fn(),
  getDefaultCollectorFolder: vi.fn().mockResolvedValue({
    id: "folder-default",
    name: "MrSheetsCollector",
    url: "https://drive.google.com/drive/folders/folder-default",
  }),
  ensureMrSheetsCollectorFolder: vi.fn().mockResolvedValue({
    id: "folder-1",
    name: "MrSheetsCollector",
    url: "https://drive.google.com/drive/folders/folder-1",
  }),
  ensureFotosSubfolder: vi.fn().mockResolvedValue({
    id: "fotos-1",
    name: "Fotos",
    url: "https://drive.google.com/drive/folders/fotos-1",
  }),
  uploadPhotoToDrive: vi.fn().mockResolvedValue({
    fileId: "drive-photo-1",
    viewUrl: "https://drive.google.com/file/d/drive-photo-1/view",
    directImageUrl: "https://lh3.googleusercontent.com/d/drive-photo-1",
  }),
  findOrCreateCategorySpreadsheet: vi.fn().mockResolvedValue({
    spreadsheetId: "cat-sheet-1",
    title: "Cómics",
    spreadsheetUrl: "https://docs.google.com/spreadsheets/d/cat-sheet-1/edit",
    sheets: [{ sheetId: 1, title: "Cómics" }],
  }),
  ensureCategoryTabAndAppend: vi.fn().mockResolvedValue({
    tabTitle: "Cómics",
    appendedCount: 1,
  }),
  createDriveFolder: vi.fn().mockResolvedValue({
    id: "folder-created",
    name: "Manga",
    url: "https://drive.google.com/drive/folders/folder-created",
  }),
  listAppSpreadsheets: vi.fn().mockResolvedValue([]),
  listDriveFolders: vi.fn().mockResolvedValue([]),
  listSpreadsheetsInFolder: vi.fn().mockResolvedValue([]),
  getChosenFolder: vi.fn(() => null),
  setChosenFolder: vi.fn(),
  getSpreadsheetMetadata: vi.fn().mockResolvedValue({
    spreadsheetId: "sheet-1",
    title: "Colección",
    spreadsheetUrl: "https://docs.google.com/spreadsheets/d/sheet-1/edit",
    sheets: [{ sheetId: 1, title: "Principal" }],
  }),
  readSheetTabRows: vi.fn().mockResolvedValue([]),
  buildCollectionSpreadsheetName: vi.fn((name: string) => `${name}-MrSheetsCollector`),
  extractSpreadsheetId: vi.fn((value: string) => {
    const trimmed = value.trim();
    const match = trimmed.match(/\/d\/([a-zA-Z0-9-_]+)/);
    return match ? match[1] : trimmed;
  }),
  loadAllCollectionsCatalog: vi.fn().mockResolvedValue([]),
  areDrivePhotosPublic: vi.fn(() => true),
  setDrivePhotosPublic: vi.fn(),
  displaySheetName: vi.fn((name: string) => name.replace(/-MrSheetsCollector$/i, "")),
  WorkspaceAuthError: class WorkspaceAuthError extends Error {
    constructor(msg = "Auth expired") {
      super(msg);
      this.name = "WorkspaceAuthError";
    }
  },
  WorkspaceServiceDisabledError: class WorkspaceServiceDisabledError extends Error {
    activationUrl: string;
    projectNumber: string;
    constructor(msg: string, activationUrl: string, projectNumber: string) {
      super(msg);
      this.name = "WorkspaceServiceDisabledError";
      this.activationUrl = activationUrl;
      this.projectNumber = projectNumber;
    }
  },
}));

vi.mock("../../src/lib/pendingWrites", () => ({
  clearPendingWrites: vi.fn().mockResolvedValue(undefined),
  flushPendingWrites: vi.fn().mockResolvedValue({ sent: 0, failed: 0, left: 0, authExpired: false }),
  queueWrite: vi.fn().mockResolvedValue(undefined),
  usePendingWritesCount: vi.fn(() => 0),
}));

vi.mock("../../src/lib/imageSearch", () => ({
  clearImageIndex: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("../../src/components/SignedOutScreen", () => ({
  SignedOutScreen: ({
    onSignIn,
    onDirectSignIn,
    notice,
  }: {
    onSignIn: () => void;
    onDirectSignIn: () => void;
    notice?: string | null;
  }) => (
    <div>
      {notice && <p role="alert">{notice}</p>}
      <button onClick={onSignIn}>Iniciar sesión con Google</button>
      <button onClick={onDirectSignIn}>Acceso directo Google</button>
    </div>
  ),
}));

vi.mock("../../src/components/CollectionChecker", () => ({
  CollectionChecker: ({
    onAddMissingProduct,
    onAuthExpired,
    onOpenRowInSheets,
    driveStrip,
  }: {
    onAddMissingProduct: (draft: { queryText?: string; file?: File }) => void;
    onAuthExpired: () => void;
    onOpenRowInSheets: (target: {
      spreadsheetId: string;
      tabTitle: string;
      rowNumber: number;
    }) => void;
    driveStrip?: React.ReactNode;
  }) => (
    <div>
      {driveStrip}
      <div>Vista Comprobador</div>
      <button
        onClick={() =>
          onAddMissingProduct({
            file: new File(["png-bytes"], "spiderman.png", { type: "image/png" }),
          })
        }
      >
        Añadir foto faltante
      </button>
      <button
        onClick={() =>
          onAddMissingProduct({
            queryText: "Akira #1",
          })
        }
      >
        Añadir texto faltante
      </button>
      <button
        onClick={() =>
          onOpenRowInSheets({
            spreadsheetId: "sheet-1",
            tabTitle: "Principal",
            rowNumber: 3,
          })
        }
      >
        Abrir fila en Sheets
      </button>
      <button onClick={onAuthExpired}>Forzar expiración Checker</button>
    </div>
  ),
}));

vi.mock("../../src/components/SheetViewer", () => ({
  SheetViewer: ({
    onGoToUpload,
    onRefreshFolder,
    openRow,
    onOpenRowDone,
    driveStrip,
  }: {
    onGoToUpload: () => void;
    onRefreshFolder: () => void;
    openRow: { spreadsheetId: string; tabTitle: string; rowNumber: number } | null;
    onOpenRowDone: () => void;
    driveStrip?: React.ReactNode;
  }) => (
    <div>
      {driveStrip}
      <div>Vista Hojas</div>
      {openRow && <div>Editando fila {openRow.rowNumber}</div>}
      <button onClick={onGoToUpload}>Ir a subida desde Hojas</button>
      <button onClick={onRefreshFolder}>Refrescar carpeta</button>
      <button onClick={onOpenRowDone}>Cerrar edición fila</button>
    </div>
  ),
}));

vi.mock("../../src/components/AdminPage", () => ({
  default: ({
    onUpload,
    onOpenFiles,
    onLogout,
    onLoadFolders,
    onChangeFolder,
    onSelectFolder,
    folderOptions = [],
    driveStrip,
  }: {
    onUpload: () => void;
    onOpenFiles: () => void;
    onLogout: () => void;
    onLoadFolders: () => void;
    onChangeFolder: () => void;
    onSelectFolder: (
      folder: { id: string; name: string; url: string },
      isDefault: boolean
    ) => void;
    folderOptions?: Array<{ id: string; name: string; url: string }>;
    driveStrip?: React.ReactNode;
  }) => (
    <div>
      {driveStrip}
      <div>Vista Administración</div>
      <button onClick={onUpload}>Ir a importar</button>
      <button onClick={onOpenFiles}>Ver hojas desde Admin</button>
      <button onClick={onLoadFolders}>Cargar carpetas</button>
      <button onClick={onChangeFolder}>Abrir selector de carpetas</button>
      {folderOptions.map((folder) => (
        <button key={folder.id} onClick={() => onSelectFolder(folder, false)}>
          Elegir {folder.name}
        </button>
      ))}
      <button
        onClick={() =>
          onSelectFolder({ id: "def", name: "MrSheetsCollector", url: "" }, true)
        }
      >
        Elegir carpeta por defecto
      </button>
      <button onClick={onLogout}>Cerrar sesión</button>
    </div>
  ),
}));

vi.mock("../../src/components/PhotoBatchImport", () => ({
  default: ({ onInserted }: { onInserted: () => void }) => (
    <div>
      <div>Importación por lote activa</div>
      <button onClick={onInserted}>Notificar inserción lote</button>
    </div>
  ),
}));

import React from "react";
import App from "../../src/App";
import {
  googleSignIn,
  googleSignInDirect,
  initAuth,
  logout,
} from "../../src/lib/firebaseAuth";
import { aiFetch, isAiEnabled, useAiEnabled } from "../../src/lib/aiProvider";
import {
  getRememberedUser,
  idbDelete,
  idbGet,
  idbSet,
  isOnline,
  OFFLINE_TOKEN,
  useOnline,
} from "../../src/lib/offline";
import {
  flushPendingWrites,
  usePendingWritesCount,
} from "../../src/lib/pendingWrites";
import {
  createDriveFolder,
  ensureCategoryTabAndAppend,
  ensureFotosSubfolder,
  ensureMrSheetsCollectorFolder,
  findOrCreateCategorySpreadsheet,
  getChosenFolder,
  getSpreadsheetMetadata,
  listAppSpreadsheets,
  listDriveFolders,
  listSpreadsheetsInFolder,
  readSheetTabRows,
  uploadPhotoToDrive,
  WorkspaceAuthError,
  WorkspaceServiceDisabledError,
} from "../../src/lib/workspaceApi";
import { suggestLocally, suggestWithAi } from "../../src/lib/aiSuggest";

function mockSignedInSession(email = "collector@example.com", token = "google-token") {
  vi.mocked(initAuth).mockImplementation(((
    onUser: (user: { email: string; displayName: string }, tok: string) => void
  ) => {
    onUser({ email, displayName: "Collector" }, token);
    return vi.fn();
  }) as typeof initAuth);
}

describe("App.tsx deep flows coverage", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.aiBusyCallbacks.clear();
    vi.mocked(aiFetch).mockReset();
    vi.mocked(readSheetTabRows).mockReset().mockResolvedValue([]);
    vi.mocked(getSpreadsheetMetadata).mockReset().mockResolvedValue({
      spreadsheetId: "sheet-1",
      title: "Colección",
      spreadsheetUrl: "https://docs.google.com/spreadsheets/d/sheet-1/edit",
      sheets: [{ sheetId: 1, title: "Principal" }],
    });
    vi.mocked(initAuth).mockImplementation(((_onUser: unknown, onSignedOut?: () => void) => {
      onSignedOut?.();
      return vi.fn();
    }) as typeof initAuth);
    vi.mocked(isOnline).mockReturnValue(true);
    vi.mocked(useOnline).mockReturnValue(true);
    vi.mocked(getRememberedUser).mockReturnValue(null);
    vi.mocked(isAiEnabled).mockReturnValue(false);
    vi.mocked(useAiEnabled).mockReturnValue(false);
    vi.mocked(idbGet).mockReset().mockResolvedValue(undefined);
    vi.mocked(idbSet).mockReset().mockResolvedValue(undefined);
    vi.mocked(usePendingWritesCount).mockReturnValue(0);
    vi.mocked(flushPendingWrites)
      .mockReset()
      .mockResolvedValue({ sent: 0, failed: 0, left: 0, authExpired: false });
    vi.mocked(ensureMrSheetsCollectorFolder).mockReset().mockResolvedValue({
      id: "folder-1",
      name: "MrSheetsCollector",
      url: "https://drive.google.com/drive/folders/folder-1",
    });
    vi.mocked(listAppSpreadsheets).mockReset().mockResolvedValue([]);
    vi.mocked(listSpreadsheetsInFolder).mockReset().mockResolvedValue([]);
    vi.mocked(listDriveFolders).mockReset().mockResolvedValue([]);
    vi.mocked(getChosenFolder).mockReset().mockReturnValue(null);
    vi.mocked(ensureCategoryTabAndAppend).mockReset().mockResolvedValue({
      tabTitle: "Cómics",
      appendedCount: 1,
    });
  });

  it("handles offline initial boot notices, login/direct-login errors, account switch cache purge, and offline session banner", async () => {
    const user = userEvent.setup();

    // 1. Offline without remembered user -> shows offline first-time notice
    vi.mocked(isOnline).mockReturnValue(false);
    vi.mocked(useOnline).mockReturnValue(false);
    const { unmount } = render(<App />);

    expect(
      await screen.findByText(/La primera vez necesitas internet para iniciar sesión/i)
    ).toBeInTheDocument();

    // 2. Login error & direct login error -> surfaces notices
    vi.mocked(isOnline).mockReturnValue(true);
    vi.mocked(googleSignIn).mockRejectedValueOnce(new Error("Popup bloqueado"));
    await user.click(screen.getByRole("button", { name: "Iniciar sesión con Google" }));
    expect(await screen.findByText("Popup bloqueado")).toBeInTheDocument();

    vi.mocked(googleSignInDirect).mockRejectedValueOnce("raw failure");
    await user.click(screen.getByRole("button", { name: "Acceso directo Google" }));
    expect(
      await screen.findByText(/No se pudo abrir la ventana de Google/i)
    ).toBeInTheDocument();

    // 3. Direct login succeeds with a DIFFERENT account -> purges previous account caches
    vi.mocked(getRememberedUser).mockReturnValue({
      email: "old@example.com",
      displayName: "Old",
    });
    vi.mocked(googleSignInDirect).mockResolvedValueOnce({
      user: { email: "new@example.com", displayName: "New" },
      accessToken: "new-token",
    });
    await user.click(screen.getByRole("button", { name: "Acceso directo Google" }));
    expect(await screen.findByText("Vista Comprobador")).toBeInTheDocument();
    expect(idbDelete).toHaveBeenCalledWith("batchItems");
    unmount();

    // 4. Offline boot WITH remembered user -> enters OFFLINE_TOKEN session and toggles OfflineBanner details
    vi.mocked(isOnline).mockReturnValue(false);
    vi.mocked(useOnline).mockReturnValue(false);
    vi.mocked(getRememberedUser).mockReturnValue({
      email: "saved@example.com",
      displayName: "Saved",
    });
    const { rerender } = render(<App />);
    expect(await screen.findByText(/Sin conexión\./)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "¿Qué funciona?" }));
    expect(screen.getByText(/Funciona/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Ocultar" }));

    // 5. Connection comes back while still in OFFLINE_TOKEN session -> shows "Conectar con Google"
    vi.mocked(isOnline).mockReturnValue(true);
    vi.mocked(useOnline).mockReturnValue(true);
    rerender(<App />);
    const connectBtn = await screen.findByRole("button", { name: "Conectar con Google" });
    vi.mocked(googleSignIn).mockResolvedValueOnce({
      user: { email: "saved@example.com", displayName: "Saved" },
      accessToken: "reconnected-token",
    });
    await user.click(connectBtn);
    await waitFor(() =>
      expect(ensureMrSheetsCollectorFolder).toHaveBeenCalledWith("reconnected-token")
    );
  });

  it("restores interrupted IndexedDB batch items, flushes pending writes, and handles Drive disabled/error/auth-expiry states", async () => {
    const user = userEvent.setup();
    mockSignedInSession();

    // Restore 3 batch items from IDB (analyzing -> error, uploading -> error, ready -> kept)
    vi.mocked(idbGet).mockResolvedValueOnce([
      {
        id: "restored-1",
        sourceType: "photo",
        file: new File(["x"], "cut.jpg", { type: "image/jpeg" }),
        fileName: "cut.jpg",
        mimeType: "image/jpeg",
        status: "analyzing",
        categoria: "Cómics",
        campos: {},
      },
      {
        id: "restored-2",
        sourceType: "text_entry",
        fileName: "uploading-item",
        mimeType: "text/plain",
        previewUrl: "blob:stale-url",
        status: "uploading",
        categoria: "Cómics",
        campos: {},
      },
      {
        id: "restored-3",
        sourceType: "text_entry",
        fileName: "ready-item",
        mimeType: "text/plain",
        previewUrl: "https://example.com/ok.jpg",
        status: "ready",
        categoria: "Cómics",
        campos: { titulo: "Ready Comic" },
      },
    ]);

    // Pending writes flush succeeds with partial failure notice
    vi.mocked(usePendingWritesCount).mockReturnValue(2);
    vi.mocked(flushPendingWrites).mockResolvedValueOnce({
      sent: 1,
      failed: 1,
      left: 0,
      authExpired: false,
    });

    // First Drive workspace init fails with WorkspaceServiceDisabledError
    vi.mocked(ensureMrSheetsCollectorFolder).mockRejectedValueOnce(
      new WorkspaceServiceDisabledError(
        "Google Drive API está deshabilitada",
        "https://console.developers.google.com",
        "987654"
      )
    );

    render(<App />);

    // Disabled API banner is shown with activation links & retry button
    expect(
      await screen.findByText("Google Drive API está deshabilitada")
    ).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: /1\. Habilitar Google Drive API/i })
    ).toBeInTheDocument();

    // Offline writes sync notice is displayed and can be dismissed
    expect(
      await screen.findByText(/Se enviaron 1 cambios hechos sin conexión; 1 no se pudieron guardar/i)
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Cerrar" }));

    // Retry Drive init -> hits generic Error branch -> shows folderError
    vi.mocked(ensureMrSheetsCollectorFolder).mockRejectedValueOnce(
      new Error("Fallo temporal de red en Drive")
    );
    await user.click(screen.getByRole("button", { name: "Reintentar conexión" }));
    expect(
      await screen.findByText("Fallo temporal de red en Drive")
    ).toBeInTheDocument();

    // Toggle AI busy indicator on header
    act(() => {
      for (const cb of mocks.aiBusyCallbacks) cb(true);
    });
    expect(
      screen.getByTitle("Administración · la IA está trabajando…")
    ).toBeInTheDocument();

    // Navigate to upload tab to see restored batch items
    await user.click(screen.getByRole("button", { name: /Administración/i }));
    await user.click(screen.getByRole("button", { name: "Ir a importar" }));
    expect(await screen.findByText("cut.jpg")).toBeInTheDocument();
    expect(
      screen.getByText(/Se interrumpió el análisis/i)
    ).toBeInTheDocument();
    expect(screen.getByText("ready-item")).toBeInTheDocument();

    // Wait for debounced idbSet persistence
    await waitFor(() => expect(idbSet).toHaveBeenCalledWith("batchItems", expect.any(Array)));

    // Logout confirmation when unsaved items exist: cancel first, then confirm
    await user.click(screen.getByRole("button", { name: /Administración/i }));
    const confirmSpy = vi.spyOn(window, "confirm").mockReturnValueOnce(false);
    await user.click(screen.getByRole("button", { name: "Cerrar sesión" }));
    expect(logout).not.toHaveBeenCalled();

    confirmSpy.mockReturnValueOnce(true);
    await user.click(screen.getByRole("button", { name: "Cerrar sesión" }));
    expect(logout).toHaveBeenCalledOnce();
    expect(
      await screen.findByRole("button", { name: "Iniciar sesión con Google" })
    ).toBeInTheDocument();
  });

  it("analyzes dropped/missing photos with AI, edits batch fields/categories/images/suggestions, and syncs to Sheets", async () => {
    const user = userEvent.setup();
    mockSignedInSession();
    vi.mocked(isAiEnabled).mockReturnValue(true);
    vi.mocked(useAiEnabled).mockReturnValue(true);

    // Photo analysis via /api/analyze succeeds with custom currency "Libras"
    vi.mocked(aiFetch).mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        categoria: "Cómics",
        campos: {
          titulo: "Spider-Man #1",
          cantidad: 2,
          precio: 19.5,
          moneda: "Libras",
        },
      }),
    } as Response);

    const fetchSpy = vi.spyOn(globalThis, "fetch");

    render(<App />);
    expect(await screen.findByText("Vista Comprobador")).toBeInTheDocument();

    // Add missing photo from CollectionChecker -> processFiles -> /api/analyze
    await user.click(screen.getByRole("button", { name: "Añadir foto faltante" }));
    expect(await screen.findByText("spiderman.png")).toBeInTheDocument();
    expect(await screen.findByDisplayValue("Spider-Man #1")).toBeInTheDocument();

    // Trigger image preview onError -> broken preview fallback
    const previewImg = screen.getByAltText("spiderman.png");
    fireEvent.error(previewImg);

    // Click AI suggest button for Título -> updates field via suggestWithAi
    await user.click(screen.getByRole("button", { name: "Proponer nombre con IA" }));
    expect(suggestWithAi).toHaveBeenCalled();
    expect(await screen.findByDisplayValue("Título IA Sugerido")).toBeInTheDocument();

    // Edit number field (clear then set) and currency select (custom "Libras" -> "Euros")
    const qtyInput = screen.getByDisplayValue("2");
    fireEvent.change(qtyInput, { target: { value: "" } });
    fireEvent.change(qtyInput, { target: { value: "4" } });
    expect(screen.getByDisplayValue("4")).toBeInTheDocument();

    const currencySelect = screen.getByDisplayValue("Libras");
    await user.selectOptions(currencySelect, "Euros");
    expect(screen.getByDisplayValue("Euros")).toBeInTheDocument();

    // Switch item category ("Cómics" -> "Collection" -> "Cómics") and destination tab
    const catSelect = screen.getByDisplayValue("Cómics");
    await user.selectOptions(catSelect, "Collection");
    expect(screen.getByDisplayValue("Collection")).toBeInTheDocument();
    await user.selectOptions(screen.getByDisplayValue("Collection"), "Cómics");

    const cardTabInput = screen.getByPlaceholderText("Cómics");
    fireEvent.change(cardTabInput, { target: { value: "Grapas Marvel" } });

    // Image URL input: valid URL -> clear -> invalid URL + Enter -> valid URL + "Usar" (/api/fetch-image-url)
    const urlInput = screen.getByPlaceholderText("Pega la URL de una imagen...");
    fireEvent.change(urlInput, { target: { value: "https://example.com/manual.jpg" } });
    expect(await screen.findByText(/Enlace manual/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Abrir enlace/i })).toBeInTheDocument();

    fireEvent.change(urlInput, { target: { value: "" } });
    fireEvent.change(urlInput, { target: { value: "ftp://invalid" } });
    fireEvent.keyDown(urlInput, { key: "Enter" });
    expect(
      await screen.findByText(/Introduce un enlace válido/i)
    ).toBeInTheDocument();

    // Valid URL with /api/fetch-image-url returning webp base64
    fetchSpy.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          imageBase64: "YWJj",
          mimeType: "image/webp",
          sourceUrl: "https://example.com/copied.webp",
        }),
        { status: 200 }
      )
    );
    fireEvent.change(urlInput, { target: { value: "https://example.com/source.webp" } });
    await user.click(screen.getByRole("button", { name: "Usar" }));
    expect(await screen.findByText(/Copia desde tu enlace/)).toBeInTheDocument();

    // Also test /api/fetch-image-url network error fallback -> manual link
    fetchSpy.mockRejectedValueOnce(new Error("fetch failed"));
    await user.click(screen.getByRole("button", { name: "Usar" }));
    expect(await screen.findByText(/Enlace manual/)).toBeInTheDocument();

    // Upload custom local image to card ("Subir mi imagen")
    const cardArticle = screen.getByText("spiderman.png").closest("article")!;
    const cardFileInput = cardArticle.querySelector('input[type="file"]') as HTMLInputElement;
    const replacementFile = new File(["img-bytes"], "custom.jpg", { type: "image/jpeg" });
    fireEvent.change(cardFileInput, { target: { files: [replacementFile] } });
    expect(await screen.findByText(/Imagen subida por ti/)).toBeInTheDocument();

    // Re-search image on card ("Buscar otra foto"): error first, then GIF success
    vi.mocked(aiFetch).mockResolvedValueOnce({
      ok: false,
      json: async () => ({ error: "Límite de búsqueda alcanzado" }),
    } as Response);
    await user.click(screen.getByRole("button", { name: /Buscar otra foto/i }));
    expect(await screen.findByText("Límite de búsqueda alcanzado")).toBeInTheDocument();

    vi.mocked(aiFetch).mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        imageBase64: "YWJj",
        mimeType: "image/gif",
        sourceUrl: "https://example.com/auto.gif",
      }),
    } as Response);
    await user.click(screen.getByRole("button", { name: /Buscar otra foto/i }));
    expect(await screen.findByText(/Copia buscada automáticamente/)).toBeInTheDocument();

    // Open ConfirmSyncModal, cancel once, then fail once, then succeed!
    await user.click(screen.getByRole("button", { name: /Guardar \(1\)/ }));
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getAllByRole("button", { name: "Cancelar" })[0]);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    // Sync failure reverts item to ready and shows error banner
    vi.mocked(ensureCategoryTabAndAppend).mockRejectedValueOnce(
      new Error("Error temporal de Google Sheets")
    );
    await user.click(screen.getByRole("button", { name: /Guardar \(1\)/ }));
    await user.click(
      await screen.findByRole("button", { name: "Confirmar y guardar" })
    );
    expect(
      await screen.findByText("Error temporal de Google Sheets")
    ).toBeInTheDocument();

    // Sync success uploads photo to Fotos subfolder, creates/finds spreadsheet, appends row
    await user.click(screen.getByRole("button", { name: /Guardar \(1\)/ }));
    await user.click(
      await screen.findByRole("button", { name: "Confirmar y guardar" })
    );
    expect(ensureFotosSubfolder).toHaveBeenCalled();
    expect(uploadPhotoToDrive).toHaveBeenCalled();
    expect(findOrCreateCategorySpreadsheet).toHaveBeenCalled();
    expect(
      await screen.findByText(/Se guardaron 1 productos en sus archivos por colección/i)
    ).toBeInTheDocument();

    // Clean saved items ("Limpiar") and navigate via banner link
    await user.click(screen.getByRole("button", { name: /Limpiar/i }));
    expect(screen.queryByText("spiderman.png")).not.toBeInTheDocument();
    await user.click(
      screen.getByRole("button", { name: /Ver archivos en MrSheetsCollector/i })
    );
    expect(await screen.findByText("Vista Hojas")).toBeInTheDocument();
  });

  it("handles text entry with AI + reference image file/URL, empty/error lines, target sheet selection, and local suggest", async () => {
    const user = userEvent.setup();
    mockSignedInSession();
    vi.mocked(isAiEnabled).mockReturnValue(true);
    vi.mocked(useAiEnabled).mockReturnValue(true);

    // Populate folderFiles so Target Sheet & Target Tabs selectors are exercised
    vi.mocked(listSpreadsheetsInFolder).mockResolvedValue([
      {
        id: "sheet-comics",
        name: "Cómics-MrSheetsCollector",
        webViewLink: "https://docs.google.com/spreadsheets/d/sheet-comics/edit",
      },
    ]);
    vi.mocked(getSpreadsheetMetadata).mockResolvedValue({
      spreadsheetId: "sheet-comics",
      title: "Cómics",
      spreadsheetUrl: "https://docs.google.com/spreadsheets/d/sheet-comics/edit",
      sheets: [{ sheetId: 10, title: "Tomo Único" }],
    });

    // First call triggered by CollectionChecker's "Añadir texto faltante" ("Akira #1")
    vi.mocked(aiFetch).mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        categoria: "Cómics",
        campos: { titulo: "Akira #1" },
      }),
    } as Response);

    render(<App />);
    await user.click(await screen.findByRole("button", { name: "Añadir texto faltante" }));
    expect(await screen.findByDisplayValue("Akira #1")).toBeInTheDocument();

    // Target sheet auto-selected -> switch to "" and back to "sheet-comics"
    const targetSheetSelect = screen.getByLabelText("Sheet destino");
    await waitFor(() => expect(targetSheetSelect).toHaveValue("sheet-comics"));
    await user.selectOptions(targetSheetSelect, "");
    expect(targetSheetSelect).toHaveValue("");
    await user.selectOptions(targetSheetSelect, "sheet-comics");
    expect(targetSheetSelect).toHaveValue("sheet-comics");

    // Submit empty text via form submit -> shows validation error
    const textarea = screen.getByPlaceholderText(/Spider-Man #1 Marvel/);
    fireEvent.change(textarea, { target: { value: "   " } });
    fireEvent.submit(textarea.closest("form")!);
    expect(
      await screen.findByText("Escribe al menos un producto (uno por línea).")
    ).toBeInTheDocument();

    // Enable autoSearchImagesOnImport & useReferenceImage (upload example file, clear it, upload again)
    await user.click(
      screen.getByRole("checkbox", { name: /Buscar imágenes automáticamente al añadir/i })
    );
    await user.click(
      screen.getByRole("checkbox", { name: /Dar imagen de ejemplo como referencia/i })
    );

    const refUrlInput = screen.getByPlaceholderText(
      /Pega enlace de tu imagen de ejemplo/i
    );
    const refSection = refUrlInput.closest("div")!.parentElement!;
    const refFileInput = refSection.querySelector('input[type="file"]') as HTMLInputElement;
    const refFile = new File(["ref"], "ejemplo.png", { type: "image/png" });
    fireEvent.change(refFileInput, { target: { files: [refFile] } });
    expect(await screen.findByAltText("Imagen de ejemplo")).toBeInTheDocument();

    // Clear reference image, then re-upload so fileToBase64 runs during attachAutoImageToItem
    await user.click(screen.getByRole("button", { name: "Quitar imagen de ejemplo" }));
    fireEvent.change(refFileInput, { target: { files: [refFile] } });
    expect(await screen.findByAltText("Imagen de ejemplo")).toBeInTheDocument();

    // Submit 2 lines: "!!!" (succeeds + auto-searches image with reference file) & "Fallo" (fails AI)
    vi.mocked(aiFetch)
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          categoria: "Cómics",
          campos: {},
        }),
      } as Response)
      .mockResolvedValueOnce({
        ok: false,
        json: async () => ({ error: "Error clasificando línea" }),
      } as Response)
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          imageBase64: "YWJj",
          mimeType: "image/png",
          sourceUrl: "https://example.com/ref-match.png",
        }),
      } as Response);

    fireEvent.change(textarea, { target: { value: "!!!\nFallo" } });
    await user.click(
      screen.getByRole("button", { name: /Clasificar y buscar imágenes/i })
    );

    expect(
      await screen.findByText(/Buscada con tu imagen de ejemplo/)
    ).toBeInTheDocument();
    expect(await screen.findByText("Error clasificando línea")).toBeInTheDocument();

    // Switch AI off so AiSuggestButton uses local wand -> click local suggest on Akira #1
    vi.mocked(isAiEnabled).mockReturnValue(false);
    vi.mocked(useAiEnabled).mockReturnValue(false);
    fireEvent.change(textarea, { target: { value: "Manual Item" } });
    await user.click(screen.getByRole("button", { name: "Añadir" }));
    expect(await screen.findByDisplayValue("Manual Item")).toBeInTheDocument();

    const localSuggestBtns = screen.getAllByRole("button", {
      name: /Sugerir el nombre con la foto \(sin IA\)/i,
    });
    await user.click(localSuggestBtns[0]);
    expect(suggestLocally).toHaveBeenCalled();

    // Save ready items into chosen targetSheet ("Cómics")
    await user.click(screen.getByRole("button", { name: /Guardar \(/ }));
    await user.click(
      await screen.findByRole("button", { name: "Confirmar y guardar" })
    );
    expect(
      await screen.findByText(/Se guardaron \d+ productos en «Cómics»\./)
    ).toBeInTheDocument();
  });

  it("imports Google Sheets with AI, reference URL, skipped rows, group edits, recent sheets, and error states", async () => {
    const user = userEvent.setup();
    mockSignedInSession();
    vi.mocked(isAiEnabled).mockReturnValue(true);
    vi.mocked(useAiEnabled).mockReturnValue(true);
    vi.mocked(listAppSpreadsheets).mockResolvedValue([
      { id: "recent-1", name: "Inventario Antiguo" },
    ]);

    render(<App />);
    await user.click(await screen.findByRole("button", { name: /Administración/i }));
    await user.click(screen.getByRole("button", { name: "Ir a importar" }));
    await user.click(screen.getByRole("button", { name: /Google Sheet/i }));

    // 1. Inspect via recent sheets dropdown -> error branch first
    vi.mocked(getSpreadsheetMetadata).mockRejectedValueOnce(
      new Error("No tienes permiso para ver este Sheet")
    );
    const recentSelect = await screen.findByLabelText("Hojas de Google recientes");
    await user.selectOptions(recentSelect, "recent-1");
    expect(
      await screen.findByText("No tienes permiso para ver este Sheet")
    ).toBeInTheDocument();

    // 2. Inspect succeeds with single tab -> test skipped-only error, then categorize error, then AI import + auto image search
    vi.mocked(getSpreadsheetMetadata).mockResolvedValueOnce({
      spreadsheetId: "recent-1",
      title: "Inventario Antiguo",
      spreadsheetUrl: "https://docs.google.com/spreadsheets/d/recent-1/edit",
      sheets: [{ sheetId: 1, title: "Manga" }],
    });
    await user.type(
      screen.getByPlaceholderText("Pega la URL o ID del Google Sheet origen..."),
      "recent-1"
    );
    await user.click(screen.getByRole("button", { name: "Cargar pestañas" }));
    expect(await screen.findByText("Origen:")).toBeInTheDocument();

    // Customize destination tab name & collection mapping
    const destTabInput = screen.getByLabelText("Pestaña destino para Manga");
    fireEvent.change(destTabInput, { target: { value: "Shonen" } });
    const colSelect = screen.getByLabelText("Colección para pestaña Manga");
    await user.selectOptions(colSelect, "Cómics");

    // Case A: All rows skipped -> surfaces skipped message
    vi.mocked(readSheetTabRows).mockResolvedValueOnce([
      ["Título"],
      ["   ", "nota"],
    ]);
    vi.mocked(aiFetch).mockResolvedValueOnce({
      ok: true,
      json: async () => ({ items: [], skippedCount: 1 }),
    } as Response);
    await user.click(screen.getByRole("button", { name: "Importar pestaña(s)" }));
    expect(
      await screen.findByText(/1 fila revisada no tenía título/i)
    ).toBeInTheDocument();

    // Case B: Server error from /api/categorize-rows
    vi.mocked(readSheetTabRows).mockResolvedValueOnce([
      ["Título"],
      ["Naruto #1"],
    ]);
    vi.mocked(aiFetch).mockResolvedValueOnce({
      ok: false,
      json: async () => ({ error: "Fallo IA en pestaña" }),
    } as Response);
    await user.click(screen.getByRole("button", { name: "Importar pestaña(s)" }));
    expect(await screen.findByText("Fallo IA en pestaña")).toBeInTheDocument();

    // Case C: Enable auto image search + reference URL -> imports 2 rows (1 with existing https image, 1 searched) + 2 skipped
    await user.click(
      screen.getByRole("checkbox", { name: /Buscar imágenes automáticamente al importar/i })
    );
    await user.click(
      screen.getByRole("checkbox", { name: /Dar imagen de ejemplo como referencia/i })
    );
    const refUrlInput = screen.getByPlaceholderText(
      /Pega enlace de tu imagen de ejemplo/i
    );
    fireEvent.change(refUrlInput, {
      target: { value: "https://example.com/ref-style.jpg" },
    });

    vi.mocked(readSheetTabRows).mockResolvedValueOnce([
      ["Título"],
      ["One Piece #1"],
      ["Bleach #1"],
    ]);
    vi.mocked(aiFetch)
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          items: [
            {
              rowIndex: 0,
              categoria: "Cómics",
              campos: { titulo: "One Piece #1" },
              imageUrl: "https://example.com/op1.jpg",
            },
            {
              rowIndex: 1,
              categoria: "Cómics",
              campos: { titulo: "Bleach #1" },
            },
          ],
          skippedCount: 2,
        }),
      } as Response)
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          imageBase64: "YWJj",
          mimeType: "image/jpeg",
          sourceUrl: "https://example.com/bleach.jpg",
        }),
      } as Response);

    await user.click(screen.getByRole("button", { name: "Importar pestaña(s)" }));
    expect(
      await screen.findByText(/Se importaron 2 productos \(se omitieron 2 filas sin título\)/i)
    ).toBeInTheDocument();

    // Updating category/tab on one grouped sheet card updates both cards in the group
    const groupCatSelects = screen.getAllByDisplayValue("Cómics");
    await user.selectOptions(groupCatSelects[0], "Collection");
    expect(screen.getAllByDisplayValue("Collection").length).toBeGreaterThanOrEqual(2);
  });

  it("navigates FolderPickerModal (create/choose/reset default), opens rows in Sheets, refreshes folder, and handles auth expiry", async () => {
    const user = userEvent.setup();
    mockSignedInSession();
    vi.mocked(getChosenFolder).mockReturnValue({
      id: "custom-1",
      name: "CustomFolder",
      url: "https://drive.google.com/drive/folders/custom-1",
    });
    vi.mocked(listDriveFolders).mockResolvedValue([
      { id: "sub-1", name: "Figuras", url: "" },
    ]);

    render(<App />);
    expect(await screen.findByText("Vista Comprobador")).toBeInTheDocument();

    // Open row from CollectionChecker -> switches to SheetViewer with openRow
    await user.click(screen.getByRole("button", { name: "Abrir fila en Sheets" }));
    expect(await screen.findByText("Editando fila 3")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Cerrar edición fila" }));
    expect(screen.queryByText("Editando fila 3")).not.toBeInTheDocument();

    // Refresh folder & go to upload from SheetViewer
    await user.click(screen.getByRole("button", { name: "Refrescar carpeta" }));
    expect(listSpreadsheetsInFolder).toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Ir a subida desde Hojas" }));
    expect(await screen.findByText("Importación por lote activa")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Notificar inserción lote" }));

    // Open FolderPickerModal from AdminPage -> create new folder & choose it
    await user.click(screen.getByRole("button", { name: /Administración/i }));
    await user.click(screen.getByRole("button", { name: "Abrir selector de carpetas" }));
    expect(await screen.findByRole("dialog")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Nueva carpeta aquí" }));
    const folderInput = screen.getByLabelText("Nombre de la carpeta");
    await user.type(folderInput, "Manga");
    await user.click(screen.getByRole("button", { name: "Crear" }));
    expect(createDriveFolder).toHaveBeenCalledWith("google-token", "Manga", expect.any(String));

    const chooseMangaBtn = await screen.findByRole("button", { name: /Usar «Manga»/ });
    await user.click(chooseMangaBtn);
    expect(await screen.findByText("Vista Hojas")).toBeInTheDocument();

    // Re-open FolderPickerModal and reset to default folder ("Volver a MrSheetsCollector")
    await user.click(screen.getByRole("button", { name: /Administración/i }));
    await user.click(screen.getByRole("button", { name: "Abrir selector de carpetas" }));
    await user.click(
      await screen.findByRole("button", { name: "Volver a MrSheetsCollector" })
    );
    expect(await screen.findByText("Vista Hojas")).toBeInTheDocument();

    // Auth expiry without remembered user -> returns to SignedOutScreen with expired notice
    vi.mocked(getRememberedUser).mockReturnValue(null);
    await user.click(screen.getByRole("button", { name: /¿Lo tengo\?/i }));
    await user.click(screen.getByRole("button", { name: "Forzar expiración Checker" }));
    expect(
      await screen.findByText(/Tu sesión de Google Workspace expiró/i)
    ).toBeInTheDocument();
  });

  it("covers photo non-AI & AI error, blob suggest input, attachAutoImage throw/empty, sync auth-expiry, and online reconnect", async () => {
    const user = userEvent.setup();
    mockSignedInSession();
    vi.mocked(getRememberedUser).mockReturnValue({
      email: "collector@example.com",
      displayName: "Collector",
    });

    // Start offline then transition online with 0 pending writes -> cameBack refreshes folder
    vi.mocked(useOnline).mockReturnValue(false);
    const { rerender } = render(<App />);
    expect(await screen.findByText("Vista Comprobador")).toBeInTheDocument();

    vi.mocked(useOnline).mockReturnValue(true);
    rerender(<App />);
    await waitFor(() => expect(listSpreadsheetsInFolder).toHaveBeenCalled());

    // Flush pending writes with 0 failed -> clean success notice
    vi.mocked(usePendingWritesCount).mockReturnValue(3);
    vi.mocked(flushPendingWrites).mockResolvedValueOnce({
      sent: 3,
      failed: 0,
      left: 0,
      authExpired: false,
    });
    rerender(<App />);
    expect(
      await screen.findByText("Se enviaron a Google Sheets 3 cambios hechos sin conexión.")
    ).toBeInTheDocument();
    vi.mocked(usePendingWritesCount).mockReturnValue(0);

    // 1. Add photo WITHOUT AI -> immediately ready
    vi.mocked(isAiEnabled).mockReturnValue(false);
    vi.mocked(useAiEnabled).mockReturnValue(false);
    await user.click(screen.getByRole("button", { name: "Añadir foto faltante" }));
    expect(await screen.findByText("spiderman.png")).toBeInTheDocument();
    expect(screen.getByText(/Listo para guardar/)).toBeInTheDocument();

    // 2. Add photo WITH AI that fails -> marks status error
    vi.mocked(isAiEnabled).mockReturnValue(true);
    vi.mocked(useAiEnabled).mockReturnValue(true);
    vi.mocked(aiFetch).mockRejectedValueOnce(new Error("Fallo red IA foto"));
    await user.click(screen.getByRole("button", { name: /¿Lo tengo\?/i }));
    await user.click(screen.getByRole("button", { name: "Añadir foto faltante" }));
    expect(await screen.findByText("Fallo red IA foto")).toBeInTheDocument();

    // 3. attachAutoImageToItem: network throw & empty response
    vi.mocked(aiFetch).mockRejectedValueOnce(new Error("Timeout buscando imagen"));
    const searchBtns = screen.getAllByRole("button", { name: /Buscar otra foto/i });
    await user.click(searchBtns[0]);
    expect(await screen.findByText("Timeout buscando imagen")).toBeInTheDocument();

    vi.mocked(aiFetch).mockResolvedValueOnce({
      ok: true,
      json: async () => ({ imageBase64: null, mimeType: null }),
    } as Response);
    await user.click(searchBtns[0]);

    // 4. ConfirmSyncModal -> WorkspaceAuthError downgrades session to OFFLINE_TOKEN when remembered user exists
    vi.mocked(ensureCategoryTabAndAppend).mockRejectedValueOnce(
      new WorkspaceAuthError("Token vencido")
    );
    await user.click(screen.getByRole("button", { name: /Guardar \(1\)/ }));
    await user.click(
      await screen.findByRole("button", { name: "Confirmar y guardar" })
    );
    expect(
      await screen.findByRole("button", { name: "Conectar con Google" })
    ).toBeInTheDocument();
    expect(OFFLINE_TOKEN).toBe("__offline__");
  });

  it("covers sheet-mode reference image controls, changeImportTab, chooseTargetSheet sync, and multi-tab empty/skipped edge cases", async () => {
    const user = userEvent.setup();
    mockSignedInSession();
    vi.mocked(isAiEnabled).mockReturnValue(true);
    vi.mocked(useAiEnabled).mockReturnValue(true);
    vi.mocked(listSpreadsheetsInFolder).mockResolvedValue([
      {
        id: "sheet-comics",
        name: "Cómics-MrSheetsCollector",
        webViewLink: "https://docs.google.com/spreadsheets/d/sheet-comics/edit",
      },
    ]);
    vi.mocked(getSpreadsheetMetadata).mockResolvedValue({
      spreadsheetId: "sheet-comics",
      title: "Cómics",
      spreadsheetUrl: "https://docs.google.com/spreadsheets/d/sheet-comics/edit",
      sheets: [{ sheetId: 1, title: "Grapas" }],
    });

    render(<App />);
    await user.click(await screen.findByRole("button", { name: /Administración/i }));
    await user.click(screen.getByRole("button", { name: "Ir a importar" }));
    await user.click(screen.getByRole("button", { name: /Google Sheet/i }));

    // Switch target sheet to "" so default-import-tab is a text input
    const targetSheetSelect = screen.getByLabelText("Sheet destino");
    await waitFor(() => expect(targetSheetSelect).toHaveValue("sheet-comics"));
    await user.selectOptions(targetSheetSelect, "");

    // Inspect a single-tab source sheet -> changeImportTab updates tabTargetNameMap, chooseTargetSheet updates tabCollectionMap
    vi.mocked(getSpreadsheetMetadata).mockResolvedValueOnce({
      spreadsheetId: "single-src",
      title: "Origen Único",
      spreadsheetUrl: "https://docs.google.com/spreadsheets/d/single-src/edit",
      sheets: [{ sheetId: 1, title: "HojaOrigen" }],
    });
    await user.type(
      screen.getByPlaceholderText("Pega la URL o ID del Google Sheet origen..."),
      "single-src"
    );
    await user.click(screen.getByRole("button", { name: "Cargar pestañas" }));
    expect(await screen.findByText("HojaOrigen")).toBeInTheDocument();

    const defaultTabInput = screen.getByLabelText("Pestaña destino");
    fireEvent.change(defaultTabInput, { target: { value: "DestinoGlobal" } });
    expect(screen.getByLabelText("Pestaña destino para HojaOrigen")).toHaveValue(
      "DestinoGlobal"
    );

    // Choose target sheet "sheet-comics" while sourceSheetMeta is open -> syncs collection map to "Cómics"
    await user.selectOptions(targetSheetSelect, "sheet-comics");
    expect(screen.getByLabelText("Colección para pestaña HojaOrigen")).toHaveValue(
      "Cómics"
    );

    // Exercise sheet-mode reference image upload, URL replacement, and clear button
    await user.click(
      screen.getByRole("checkbox", { name: /Dar imagen de ejemplo como referencia/i })
    );
    const refUrlInput = screen.getByPlaceholderText(
      /Pega enlace de tu imagen de ejemplo/i
    );
    const refFileInput = refUrlInput
      .closest("div")!
      .parentElement!.querySelector('input[type="file"]') as HTMLInputElement;
    const refImg = new File(["img"], "ref-sheet.jpg", { type: "image/jpeg" });
    fireEvent.change(refFileInput, { target: { files: [refImg] } });
    expect(await screen.findByAltText("Imagen de ejemplo")).toBeInTheDocument();
    // Typing URL while referenceImageFile is set clears the file and keeps URL
    fireEvent.change(refUrlInput, {
      target: { value: "https://example.com/sheet-ref.jpg" },
    });
    await user.click(screen.getByRole("button", { name: "Quitar imagen de ejemplo" }));

    // Single tab with header + blank row -> "No se encontraron filas con datos en la pestaña"
    vi.mocked(readSheetTabRows).mockResolvedValueOnce([
      ["Título"],
      ["   ", ""],
    ]);
    await user.click(screen.getByRole("button", { name: "Importar pestaña(s)" }));
    expect(
      await screen.findByText(/No se encontraron filas con datos en la pestaña «HojaOrigen»/i)
    ).toBeInTheDocument();

    // Multiple skipped rows (totalSkipped = 3) -> plural skipped error
    vi.mocked(readSheetTabRows).mockResolvedValueOnce([
      ["Título"],
      ["x"],
    ]);
    vi.mocked(aiFetch).mockResolvedValueOnce({
      ok: true,
      json: async () => ({ items: [], skippedCount: 3 }),
    } as Response);
    await user.click(screen.getByRole("button", { name: "Importar pestaña(s)" }));
    expect(
      await screen.findByText(/3 filas revisadas no tenían título/i)
    ).toBeInTheDocument();

    // Multi-tab source sheet where all tabs are empty -> "No se encontraron filas con datos en las pestañas seleccionadas."
    vi.mocked(getSpreadsheetMetadata).mockResolvedValueOnce({
      spreadsheetId: "multi-empty",
      title: "Multi Vacío",
      spreadsheetUrl: "https://docs.google.com/spreadsheets/d/multi-empty/edit",
      sheets: [
        { sheetId: 1, title: "T1" },
        { sheetId: 2, title: "T2" },
      ],
    });
    const srcInput = screen.getByPlaceholderText(
      "Pega la URL o ID del Google Sheet origen..."
    );
    fireEvent.change(srcInput, { target: { value: "multi-empty" } });
    await user.click(screen.getByRole("button", { name: "Cargar pestañas" }));
    expect(await screen.findByText("Multi Vacío")).toBeInTheDocument();

    vi.mocked(readSheetTabRows)
      .mockResolvedValueOnce([["Header"]])
      .mockResolvedValueOnce([["Header"], ["  "]]);
    await user.click(screen.getByRole("button", { name: "Importar pestaña(s)" }));
    expect(
      await screen.findByText(
        "No se encontraron filas con datos en las pestañas seleccionadas."
      )
    ).toBeInTheDocument();

    // Admin folder switch error branch
    await user.click(screen.getByRole("button", { name: /Administración/i }));
    vi.mocked(listDriveFolders).mockResolvedValueOnce([
      { id: "broken-folder", name: "Rota", url: "" },
    ]);
    await user.click(screen.getByRole("button", { name: "Cargar carpetas" }));
    vi.mocked(listSpreadsheetsInFolder).mockRejectedValueOnce(
      new Error("Carpeta inaccesible")
    );
    await user.click(await screen.findByRole("button", { name: "Elegir Rota" }));
    expect(await screen.findByText("Carpeta inaccesible")).toBeInTheDocument();
  });
});
