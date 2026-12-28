import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

vi.mock("../../src/lib/firebaseAuth", () => ({
  initAuth: vi.fn((_onUser: unknown, onSignedOut: () => void) => {
    onSignedOut();
    return vi.fn();
  }),
  googleSignIn: vi.fn(),
  googleDirectSignIn: vi.fn(),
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
  idbDeletePrefix: vi.fn().mockResolvedValue(undefined),
  markSheetsSynced: vi.fn(),
}));

vi.mock("../../src/lib/aiProvider", () => ({
  isAiBusy: vi.fn(() => false),
  onAiBusyChange: vi.fn(() => () => {}),
  connectGoogleAccountGemini: vi.fn().mockResolvedValue(false),
  useAiEnabled: vi.fn(() => true),
}));

vi.mock("../../src/lib/workspaceApi", () => ({
  setApiAuthToken: vi.fn(),
  getDefaultCollectorFolder: vi.fn().mockResolvedValue({
    id: "folder-1",
    name: "Colecciones",
    url: "https://drive.google.com/drive/folders/folder-1",
  }),
  listDriveFolders: vi.fn().mockResolvedValue([]),
  listFolderSpreadsheetFiles: vi.fn().mockResolvedValue([]),
  getSpreadsheetMetadata: vi.fn(),
  readSheetTabRowsForDisplay: vi.fn().mockResolvedValue([]),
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
  CollectionChecker: () => <div>Comprobador</div>,
}));

vi.mock("../../src/components/SheetViewer", () => ({
  SheetViewer: () => <div>Hojas</div>,
}));

vi.mock("../../src/components/AdminPage", () => ({
  default: ({ onUpload }: { onUpload: () => void }) => (
    <div>
      <div>Administración</div>
      <button onClick={onUpload}>Ir a importar</button>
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
import { googleSignIn, initAuth } from "../../src/lib/firebaseAuth";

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
});
