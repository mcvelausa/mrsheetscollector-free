import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

vi.mock("../../src/components/AiProviderSelect", () => ({
  default: () => <select aria-label="Proveedor de IA"><option>Gemini</option></select>,
}));

vi.mock("../../src/components/IphoneAppModal", () => ({
  default: ({ onClose }: { onClose: () => void }) => (
    <button onClick={onClose}>Cerrar App iPhone</button>
  ),
}));

vi.mock("../../src/lib/firebaseAuth", () => ({
  getGoogleProjectId: vi.fn(() => ""),
  preloadGoogleIdentity: vi.fn(),
  requestGeminiPermission: vi.fn().mockResolvedValue("permission-token"),
}));

vi.mock("../../src/lib/workspaceApi", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/lib/workspaceApi")>();
  return {
    ...actual,
    areDrivePhotosPublic: vi.fn(() => true),
    setDrivePhotosPublic: vi.fn(),
  };
});

vi.mock("../../src/lib/aiProvider", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/lib/aiProvider")>();
  return {
    ...actual,
    useAiEnabled: vi.fn(() => true),
    useGeminiAccountStatus: vi.fn(() => ({
      ready: false,
      signedIn: false,
      reason: null,
    })),
    onAiProviderChange: vi.fn(() => () => {}),
    getSelectedAiProvider: vi.fn(() => "google"),
  };
});

import AdminPage from "../../src/components/AdminPage";
import PhotoBatchImport from "../../src/components/PhotoBatchImport";

describe("AdminPage", () => {
  it("renders account, folder, AI, language, search, and supplier settings", async () => {
    const user = userEvent.setup();
    const onLoadFolders = vi.fn();
    const onLogout = vi.fn();
    const onUpload = vi.fn();

    render(
      <AdminPage
        email="collector@example.com"
        folder={{ id: "folder-1", name: "Colecciones", url: "https://drive.google.com/drive/folders/folder-1" }}
        folderOptions={[
          { id: "folder-1", name: "Colecciones", url: "https://drive.google.com/drive/folders/folder-1" },
          { id: "folder-2", name: "Otros", url: "https://drive.google.com/drive/folders/folder-2" },
        ]}
        onLoadFolders={onLoadFolders}
        onSelectFolder={vi.fn()}
        folderLoading={false}
        fileCount={2}
        onUpload={onUpload}
        onOpenFiles={vi.fn()}
        onChangeFolder={vi.fn()}
        onLogout={onLogout}
      />
    );

    expect(onLoadFolders).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("heading", { name: /Administración|Settings/i })).toBeInTheDocument();
    expect(screen.getByText("collector@example.com")).toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: /Idioma|Language/i })).toHaveValue("es");

    await user.selectOptions(screen.getByRole("combobox", { name: /Idioma|Language/i }), "en");
    expect(screen.getByRole("combobox", { name: /Idioma|Language/i })).toHaveValue("en");

    await user.click(screen.getByRole("button", { name: /Subir \/ Importar|Upload \/ Import/i }));
    expect(onUpload).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole("button", { name: /App para iPhone|iPhone app/i }));
    await user.click(screen.getByRole("button", { name: "Cerrar App iPhone" }));

    await user.type(screen.getByRole("textbox", { name: /Proveedores|Suppliers/i }), "Mi tienda");
    await user.type(screen.getByRole("textbox", { name: /Columns .*searches|Columnas .*busca/i }), "Nombre");

    await user.click(screen.getByRole("button", { name: /Cerrar sesión|Sign out/i }));
    expect(onLogout).toHaveBeenCalledTimes(1);
  });

  it("allows toggling AI and public photo links", async () => {
    const user = userEvent.setup();
    render(
      <AdminPage
        email="collector@example.com"
        folder={null}
        folderOptions={[]}
        onSelectFolder={vi.fn()}
        folderLoading={false}
        fileCount={0}
        onUpload={vi.fn()}
        onOpenFiles={vi.fn()}
        onChangeFolder={vi.fn()}
        onLogout={vi.fn()}
      />
    );

    const aiSwitch = screen.getAllByRole("switch")[1];
    await user.click(aiSwitch);

    const publicSwitch = screen.getByRole("switch", {
      name: /Fotos visibles por enlace|Link-shared photos/i,
    });
    await user.click(publicSwitch);

    await waitFor(() => {
      expect(publicSwitch).not.toBeChecked();
    });
  });
});

describe("PhotoBatchImport", () => {
  it("renders the target prompt and disables file selection until a Sheet is chosen", () => {
    render(
      <PhotoBatchImport
        token="token"
        folderFiles={[]}
        targetSheet={null}
        tabName=""
        onAuthExpired={vi.fn()}
        onInserted={vi.fn()}
      />
    );

    expect(screen.getByText(/Sube o haz fotos de tu lote aquí/i)).toBeInTheDocument();
    expect(screen.getByText(/Elige arriba el Sheet/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/Seleccionar o hacer fotos/i)).toBeDisabled();
  });

  it("enables file selection for a target Sheet", () => {
    render(
      <PhotoBatchImport
        token="token"
        folderFiles={[]}
        targetSheet={{
          id: "sheet-1",
          name: "Cómics",
          webViewLink: "https://docs.google.com/spreadsheets/d/sheet-1",
        }}
        tabName="Cómics"
        driveFolderId="folder-1"
        onAuthExpired={vi.fn()}
        onInserted={vi.fn()}
      />
    );

    expect(screen.getByLabelText(/Seleccionar o hacer fotos/i)).toBeEnabled();
  });
});
