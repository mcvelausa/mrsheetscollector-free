import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

vi.mock("../../src/lib/firebaseAuth", () => ({
  initAuth: vi.fn((_onUser: unknown, onSignedOut: () => void) => {
    onSignedOut();
    return vi.fn();
  }),
  googleSignIn: vi.fn(),
  googleDirectSignIn: vi.fn(),
  logout: vi.fn().mockResolvedValue(undefined),
  getGoogleProjectId: vi.fn(() => ""),
  requestGeminiPermission: vi.fn(),
  preloadGoogleIdentity: vi.fn(),
}));

vi.mock("../../src/lib/offline", () => ({
  OFFLINE_TOKEN: "__offline__",
  getRememberedUser: vi.fn(() => null),
  rememberUser: vi.fn(),
  forgetUser: vi.fn(),
  useLastSheetsSync: vi.fn(() => null),
  formatSyncTime: vi.fn(() => "Nunca"),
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
  aiHeaders: vi.fn(() => ({})),
  isAiBusy: vi.fn(() => false),
  onAiBusyChange: vi.fn(() => () => {}),
  connectGoogleAccountGemini: vi.fn().mockResolvedValue(false),
  useAiEnabled: vi.fn(() => false),
  isAiEnabled: vi.fn(() => false),
}));

vi.mock("../../src/lib/workspaceApi", () => ({
  setApiAuthToken: vi.fn(),
  getDefaultCollectorFolder: vi.fn().mockResolvedValue({
    id: "folder-1",
    name: "Colecciones",
    url: "https://drive.google.com/drive/folders/folder-1",
  }),
  ensureMrSheetsCollectorFolder: vi.fn().mockResolvedValue({
    id: "folder-1",
    name: "Colecciones",
    url: "https://drive.google.com/drive/folders/folder-1",
  }),
  listAppSpreadsheets: vi.fn().mockResolvedValue([]),
  listDriveFolders: vi.fn().mockResolvedValue([]),
  listSpreadsheetsInFolder: vi.fn().mockResolvedValue([]),
  setChosenFolder: vi.fn(),
  listFolderSpreadsheetFiles: vi.fn().mockResolvedValue([]),
  getSpreadsheetMetadata: vi.fn(),
  readSheetTabRows: vi.fn().mockResolvedValue([]),
  readSheetTabRowsForDisplay: vi.fn().mockResolvedValue([]),
  buildCollectionSpreadsheetName: vi.fn((name: string) => name),
  extractSpreadsheetId: vi.fn((value: string) =>
    value.includes("/d/") ? "source-sheet" : value
  ),
  loadAllCollectionsCatalog: vi.fn().mockResolvedValue([]),
  rememberCatalogHeaders: vi.fn(),
  areDrivePhotosPublic: vi.fn(() => true),
  setDrivePhotosPublic: vi.fn(),
  displaySheetName: vi.fn((name: string) => name),
  WorkspaceAuthError: class WorkspaceAuthError extends Error {},
  WorkspaceServiceDisabledError: class WorkspaceServiceDisabledError extends Error {},
}));

vi.mock("../../src/lib/pendingWrites", () => ({
  clearPendingWrites: vi.fn().mockResolvedValue(undefined),
  flushPendingWrites: vi.fn().mockResolvedValue({ sent: 0, failed: 0, waiting: 0 }),
  queueWrite: vi.fn().mockResolvedValue(undefined),
  usePendingWritesCount: vi.fn(() => 0),
}));

vi.mock("../../src/components/SignedOutScreen", () => ({
  SignedOutScreen: ({ onSignIn }: { onSignIn: () => void }) => (
    <button onClick={onSignIn}>Iniciar sesión con Google</button>
  ),
}));

vi.mock("../../src/components/CollectionChecker", () => ({
  CollectionChecker: ({
    onAddMissingProduct,
  }: {
    onAddMissingProduct: (draft: { queryText?: string; file?: File }) => void;
  }) => (
    <div>
      <div>Comprobador</div>
      <button
        onClick={() =>
          onAddMissingProduct({ queryText: "  Batman Año Uno  \n\n Superman #1 " })
        }
      >
        Añadir producto faltante
      </button>
    </div>
  ),
}));

vi.mock("../../src/components/SheetViewer", () => ({
  SheetViewer: () => <div>Hojas</div>,
}));

vi.mock("../../src/components/AdminPage", () => ({
  default: ({
    onUpload,
    onLogout,
    onLoadFolders,
    onSelectFolder,
    folderOptions = [],
  }: {
    onUpload: () => void;
    onLogout: () => void;
    onLoadFolders: () => void;
    onSelectFolder: (
      folder: { id: string; name: string; url: string },
      isDefault: boolean
    ) => void;
    folderOptions?: Array<{ id: string; name: string; url: string }>;
  }) => (
    <div>
      <div>Administración</div>
      <button onClick={onUpload}>Ir a importar</button>
      <button onClick={onLoadFolders}>Cargar carpetas</button>
      {folderOptions.map((folder) => (
        <button key={folder.id} onClick={() => onSelectFolder(folder, false)}>
          Usar {folder.name}
        </button>
      ))}
      <button onClick={onLogout}>Cerrar sesión</button>
    </div>
  ),
}));

vi.mock("../../src/components/PhotoBatchImport", () => ({
  default: () => <div>Importación por lote</div>,
}));

vi.mock("../../src/components/AiProviderPicker", () => ({
  default: () => null,
}));

import App from "../../src/App";
import { googleSignIn, initAuth, logout } from "../../src/lib/firebaseAuth";
import { aiFetch, isAiEnabled, useAiEnabled } from "../../src/lib/aiProvider";
import {
  getSpreadsheetMetadata,
  listDriveFolders,
  listSpreadsheetsInFolder,
  readSheetTabRows,
} from "../../src/lib/workspaceApi";

describe("App boot", () => {
  it("starts in the signed-out state and routes to sign-in", async () => {
    const user = userEvent.setup();
    render(<App />);

    const signIn = await screen.findByRole("button", {
      name: "Iniciar sesión con Google",
    });
    await waitFor(() => expect(signIn).toBeEnabled());

    await user.click(signIn);
    expect(googleSignIn).toHaveBeenCalledTimes(1);
  });

  it("starts the signed-in experience and renders the main collection checker", async () => {
    const user = userEvent.setup();
    vi.mocked(initAuth).mockImplementationOnce(((onUser: (user: unknown, token: string) => void) => {
      onUser(
        {
          uid: "user-1",
          email: "collector@example.com",
          displayName: "Collector",
        },
        "google-token"
      );
      return vi.fn();
    }) as typeof initAuth);

    render(<App />);

    expect(await screen.findByText("Comprobador")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /Administración/i }));
    expect(await screen.findByText("Administración")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Ir a importar" }));
    expect(await screen.findByText("Importación por lote")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /Google Sheet/ }));
    expect(
      await screen.findByText("Importar desde un Google Sheet a tu colección")
    ).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /Sheets|Carpeta Sheets/i }));
    expect(await screen.findByText("Hojas")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /¿Lo tengo\?/i }));
    expect(await screen.findByText("Comprobador")).toBeInTheDocument();
  });

  it("loads folder options, excludes the photos folder, and switches collections", async () => {
    const user = userEvent.setup();
    vi.mocked(listDriveFolders).mockResolvedValueOnce([
      { id: "photos", name: " Fotos ", url: "" },
      { id: "subfolder", name: "Videojuegos", url: "" },
    ]);
    vi.mocked(initAuth).mockImplementationOnce(((onUser: (user: unknown, token: string) => void) => {
      onUser(
        { uid: "user-1", email: "collector@example.com", displayName: "Collector" },
        "google-token"
      );
      return vi.fn();
    }) as typeof initAuth);

    render(<App />);
    await user.click(screen.getByRole("button", { name: /Administración/i }));
    await user.click(screen.getByRole("button", { name: "Cargar carpetas" }));
    expect(await screen.findByRole("button", { name: "Usar Videojuegos" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Usar Fotos/i })).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Usar Videojuegos" }));
    expect(await screen.findByText("Hojas")).toBeInTheDocument();
    expect(listSpreadsheetsInFolder).toHaveBeenCalledWith("google-token", "subfolder");
  });

  it("imports rows from a Google Sheet and removes a batch item", async () => {
    const user = userEvent.setup();
    vi.mocked(getSpreadsheetMetadata).mockResolvedValueOnce({
      spreadsheetId: "source-sheet",
      title: "Origen",
      spreadsheetUrl: "https://docs.google.com/spreadsheets/d/source-sheet",
      sheets: [
        { sheetId: 1, title: "Cómics" },
        { sheetId: 2, title: "Vacía" },
      ],
    });
    vi.mocked(readSheetTabRows).mockResolvedValueOnce([
      ["Nombre", "Stock"],
      ["Batman", "1"],
    ]).mockResolvedValueOnce([["Nombre", "Stock"]]);
    vi.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: true,
      json: async () => ({
        items: [{ rowIndex: 0, categoria: "Cómics", campos: { Nombre: "Batman" } }],
        skippedCount: 1,
      }),
    } as Response);
    vi.mocked(initAuth).mockImplementationOnce(((onUser: (user: unknown, token: string) => void) => {
      onUser(
        { uid: "user-1", email: "collector@example.com", displayName: "Collector" },
        "google-token"
      );
      return vi.fn();
    }) as typeof initAuth);

    render(<App />);
    await user.click(screen.getByRole("button", { name: /Administración/i }));
    await user.click(screen.getByRole("button", { name: "Ir a importar" }));
    await user.click(screen.getByRole("button", { name: /Google Sheet/ }));
    await user.type(
      screen.getByPlaceholderText("Pega la URL o ID del Google Sheet origen..."),
      "https://docs.google.com/spreadsheets/d/source-sheet/edit"
    );
    await user.click(screen.getByRole("button", { name: "Cargar pestañas" }));
    expect(await screen.findAllByText("Origen:")).not.toHaveLength(0);

    await user.click(screen.getByRole("button", { name: "Importar pestaña(s)" }));
    expect(await screen.findByText("Origen · Cómics · Fila 2")).toBeInTheDocument();
    expect(readSheetTabRows).toHaveBeenNthCalledWith(1, "google-token", "source-sheet", "Cómics");
    expect(readSheetTabRows).toHaveBeenNthCalledWith(2, "google-token", "source-sheet", "Vacía");

    await user.click(screen.getByRole("button", { name: "Quitar Origen · Cómics · Fila 2" }));
    expect(screen.queryByText("Origen · Cómics · Fila 2")).not.toBeInTheDocument();
  });

  it("reports an empty Google Sheet tab instead of adding blank rows", async () => {
    const user = userEvent.setup();
    vi.mocked(getSpreadsheetMetadata).mockResolvedValueOnce({
      spreadsheetId: "empty-sheet",
      title: "Vacía",
      spreadsheetUrl: "https://docs.google.com/spreadsheets/d/empty-sheet",
      sheets: [{ sheetId: 1, title: "Cómics" }],
    });
    vi.mocked(readSheetTabRows).mockResolvedValueOnce([["Nombre", "Stock"]]);
    vi.mocked(initAuth).mockImplementationOnce(((onUser: (user: unknown, token: string) => void) => {
      onUser(
        { uid: "user-1", email: "collector@example.com", displayName: "Collector" },
        "google-token"
      );
      return vi.fn();
    }) as typeof initAuth);

    render(<App />);
    await user.click(screen.getByRole("button", { name: /Administración/i }));
    await user.click(screen.getByRole("button", { name: "Ir a importar" }));
    await user.click(screen.getByRole("button", { name: /Google Sheet/ }));
    await user.type(
      screen.getByPlaceholderText("Pega la URL o ID del Google Sheet origen..."),
      "https://docs.google.com/spreadsheets/d/empty-sheet/edit"
    );
    await user.click(screen.getByRole("button", { name: "Cargar pestañas" }));
    await screen.findByText("Origen:");
    await user.click(screen.getByRole("button", { name: "Importar pestaña(s)" }));

    expect(
      await screen.findByText(/no tiene filas de datos para importar/)
    ).toBeInTheDocument();
    expect(readSheetTabRows).toHaveBeenCalledTimes(1);
  });

  it("logs out from administration when there are no pending edits", async () => {
    const user = userEvent.setup();
    vi.mocked(initAuth).mockImplementationOnce(((onUser: (user: unknown, token: string) => void) => {
      onUser(
        { uid: "user-1", email: "collector@example.com", displayName: "Collector" },
        "google-token"
      );
      return vi.fn();
    }) as typeof initAuth);

    render(<App />);
    await user.click(screen.getByRole("button", { name: /Administración/i }));
    await user.click(screen.getByRole("button", { name: "Cerrar sesión" }));

    expect(logout).toHaveBeenCalledTimes(1);
    expect(await screen.findByRole("button", { name: "Iniciar sesión con Google" })).toBeInTheDocument();
  });

  it("adds missing products from the checker and rejects more than 200 text rows", async () => {
    const user = userEvent.setup();
    vi.mocked(initAuth).mockImplementationOnce(((onUser: (user: unknown, token: string) => void) => {
      onUser(
        { uid: "user-1", email: "collector@example.com", displayName: "Collector" },
        "google-token"
      );
      return vi.fn();
    }) as typeof initAuth);

    render(<App />);
    await user.click(screen.getByRole("button", { name: "Añadir producto faltante" }));
    expect(await screen.findByText("Batman Año Uno")).toBeInTheDocument();
    expect(screen.getByText("Superman #1")).toBeInTheDocument();

    const textArea = screen.getByPlaceholderText(/Spider-Man #1 Marvel/);
    const tooManyRows = Array.from({ length: 201 }, (_, index) => `Producto ${index + 1}`).join("\n");
    fireEvent.change(textArea, { target: { value: tooManyRows } });
    await user.click(screen.getByRole("button", { name: "Añadir" }));
    expect(await screen.findByText(/Máximo 200 líneas a la vez/)).toBeInTheDocument();
  });

  it("classifies text-entry products with the AI provider", async () => {
    const user = userEvent.setup();
    vi.mocked(isAiEnabled).mockReturnValue(true);
    vi.mocked(useAiEnabled).mockReturnValue(true);
    vi.mocked(aiFetch).mockResolvedValue({
      ok: true,
      json: async () => ({
        categoria: "Cómics",
        campos: { Nombre: "Batman Año Uno" },
      }),
    } as Response);
    vi.mocked(initAuth).mockImplementationOnce(((onUser: (user: unknown, token: string) => void) => {
      onUser(
        { uid: "user-1", email: "collector@example.com", displayName: "Collector" },
        "google-token"
      );
      return vi.fn();
    }) as typeof initAuth);

    render(<App />);
    await user.click(screen.getByRole("button", { name: "Añadir producto faltante" }));
    expect(await screen.findByText("Batman Año Uno")).toBeInTheDocument();
    expect(await screen.findByText("Superman #1")).toBeInTheDocument();
    expect(aiFetch).toHaveBeenCalledTimes(2);
  });
});
