import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

vi.mock("../../src/lib/workspaceApi", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/lib/workspaceApi")>();
  return {
    ...actual,
    createDriveFolder: vi.fn(),
    getDefaultCollectorFolder: vi.fn(),
    listDriveFolders: vi.fn(),
    getSpreadsheetMetadata: vi.fn(),
    readSheetRow: vi.fn(),
  };
});

vi.mock("../../src/components/RowEditorModal", () => ({
  default: ({
    collectionName,
    tabTitle,
    initialValues,
  }: {
    collectionName: string;
    tabTitle: string;
    initialValues: string[];
  }) => (
    <div data-testid="mock-row-editor">
      <span>{collectionName}</span>
      <span>{tabTitle}</span>
      <span>{initialValues.join(" | ")}</span>
    </div>
  ),
}));

import AddToSheetModal, { buildRow } from "../../src/components/AddToSheetModal";
import FolderPickerModal from "../../src/components/FolderPickerModal";
import ImageLightbox from "../../src/components/ImageLightbox";
import RowNavArrows from "../../src/components/RowNavArrows";
import {
  createDriveFolder,
  getDefaultCollectorFolder,
  getSpreadsheetMetadata,
  listDriveFolders,
  readSheetRow,
} from "../../src/lib/workspaceApi";

describe("RowNavArrows", () => {
  it("triggers onPrev/onNext on click and keyboard arrows, except while typing in an input", async () => {
    const user = userEvent.setup();
    const onPrev = vi.fn();
    const onNext = vi.fn();

    render(
      <div>
        <input aria-label="Editor" />
        <RowNavArrows onPrev={onPrev} onNext={onNext} />
      </div>
    );

    await user.click(screen.getByRole("button", { name: "Fila siguiente" }));
    expect(onNext).toHaveBeenCalledTimes(1);

    fireEvent.keyDown(document, { key: "ArrowLeft" });
    expect(onPrev).toHaveBeenCalledTimes(1);

    const input = screen.getByRole("textbox", { name: "Editor" });
    input.focus();
    fireEvent.keyDown(input, { key: "ArrowRight" });
    expect(onNext).toHaveBeenCalledTimes(1);
  });

  it("disables the previous button when onPrev is undefined", () => {
    render(<RowNavArrows onNext={vi.fn()} />);

    expect(screen.getByRole("button", { name: "Fila anterior" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Fila siguiente" })).toBeEnabled();
  });
});

describe("ImageLightbox", () => {
  it("renders in a portal, blocks unsafe javascript: links, handles load errors, and closes on Escape", () => {
    const onClose = vi.fn();

    const { rerender } = render(
      <ImageLightbox
        src="https://example.com/cover.jpg"
        href="javascript:alert(1)"
        onClose={onClose}
      />
    );

    expect(screen.getByRole("dialog", { name: "Foto" })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /Abrir original/i })).not.toBeInTheDocument();

    rerender(
      <ImageLightbox
        src="https://example.com/cover.jpg"
        href="https://example.com/original.jpg"
        onClose={onClose}
      />
    );

    const link = screen.getByRole("link", { name: /Abrir original/i });
    expect(link).toHaveAttribute("href", "https://example.com/original.jpg");

    const img = document.querySelector("img")!;
    fireEvent.error(img);
    expect(screen.getByText("No se pudo cargar la foto.")).toBeInTheDocument();

    fireEvent.keyDown(document, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe("FolderPickerModal", () => {
  it("loads folders, navigates into a subfolder, creates a folder, and chooses it", async () => {
    const user = userEvent.setup();
    const onChoose = vi.fn();
    const onUseDefault = vi.fn();

    const defaultFolder = {
      id: "collector-id",
      name: "MrSheetsCollector",
      url: "https://drive.google.com/drive/folders/collector-id",
    };
    const subFolder = {
      id: "comics-id",
      name: "Cómics",
      url: "https://drive.google.com/drive/folders/comics-id",
    };

    vi.mocked(getDefaultCollectorFolder).mockResolvedValue(defaultFolder);
    vi.mocked(listDriveFolders).mockImplementation(async (_token, parentId) => {
      if (parentId === "collector-id") return [subFolder];
      return [];
    });
    vi.mocked(createDriveFolder).mockResolvedValue({
      id: "manga-id",
      name: "Manga",
      url: "https://drive.google.com/drive/folders/manga-id",
    });

    render(
      <FolderPickerModal
        token="test-token"
        current={defaultFolder}
        isCustom={true}
        onChoose={onChoose}
        onUseDefault={onUseDefault}
        onClose={vi.fn()}
        onAuthExpired={vi.fn()}
      />
    );

    const subFolderBtn = await screen.findByRole("button", { name: "Cómics" });
    await user.click(subFolderBtn);

    const chooseComicsBtn = await screen.findByRole("button", {
      name: "Usar «Cómics»",
    });
    await user.click(chooseComicsBtn);
    expect(onChoose).toHaveBeenCalledWith(subFolder);

    await user.click(screen.getByRole("button", { name: "Nueva carpeta aquí" }));
    await user.type(
      screen.getByRole("textbox", { name: "Nombre de la carpeta" }),
      "Manga"
    );
    await user.click(screen.getByRole("button", { name: "Crear" }));

    await waitFor(() => {
      expect(createDriveFolder).toHaveBeenCalledWith(
        "test-token",
        "Manga",
        "comics-id"
      );
    });

    await user.click(
      screen.getByRole("button", { name: "Volver a MrSheetsCollector" })
    );
    expect(onUseDefault).toHaveBeenCalledTimes(1);
  });
});

describe("AddToSheetModal & buildRow", () => {
  it("maps product draft fields into existing columns and adds missing ones in buildRow", () => {
    const result = buildRow(
      ["Nombre", "Stock", "PVP"],
      {
        title: "Zelda Breath of the Wild",
        ocrText: "Nintendo Switch Comparable value €59,99",
        barcodes: [{ code: "0045496420048", format: "EAN_13", kind: "ean" }],
        photo: null,
        objeto: "Videojuego",
        color: "Azul",
      },
      '=IMAGE("https://example.com/zelda.jpg")'
    );

    expect(result.values).toEqual(["Zelda Breath of the Wild", "1", "59.99"]);
    expect(result.newColumns).toEqual([
      { name: "EAN13", value: "0045496420048" },
      { name: "OCR", value: "Nintendo Switch Comparable value €59,99" },
      { name: "Vista Previa", value: '=IMAGE("https://example.com/zelda.jpg")' },
      { name: "Objeto", value: "Videojuego" },
      { name: "Color", value: "Azul" },
    ]);
  });

  it("loads tabs for the selected Sheet and opens RowEditorModal on continue", async () => {
    const user = userEvent.setup();

    vi.mocked(getSpreadsheetMetadata).mockResolvedValue({
      spreadsheetId: "sheet-1",
      title: "Colección Juegos",
      spreadsheetUrl: "https://docs.google.com/spreadsheets/d/sheet-1",
      sheets: [
        { sheetId: 0, title: "Switch" },
        { sheetId: 1, title: "PS5" },
      ],
    });
    vi.mocked(readSheetRow).mockResolvedValue(["Nombre", "Stock"]);

    render(
      <AddToSheetModal
        token="test-token"
        folderFiles={[
          {
            id: "sheet-1",
            name: "Colección — Videojuegos",
            webViewLink: "https://docs.google.com/spreadsheets/d/sheet-1",
          },
        ]}
        draft={{
          title: "Super Mario Odyssey",
          ocrText: "Super Mario Odyssey",
          barcodes: [],
          photo: null,
        }}
        onAuthExpired={vi.fn()}
        onClose={vi.fn()}
        onSaved={vi.fn()}
      />
    );

    const tabSelect = screen.getByLabelText("Pestaña");
    await waitFor(() => {
      expect(tabSelect).toHaveValue("Switch");
    });

    await user.selectOptions(tabSelect, "PS5");
    await user.click(screen.getByRole("button", { name: "Continuar" }));

    const editor = await screen.findByTestId("mock-row-editor");
    expect(editor).toHaveTextContent("PS5");
    expect(editor).toHaveTextContent("Super Mario Odyssey | 1");
  });
});
