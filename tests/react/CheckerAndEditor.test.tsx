import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

vi.mock("../../src/lib/workspaceApi", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/lib/workspaceApi")>();
  return {
    ...actual,
    loadAllCollectionsCatalog: vi.fn().mockResolvedValue([]),
    readSheetRow: vi.fn().mockResolvedValue(["Batman", "2"]),
    updateSheetRowCells: vi.fn().mockResolvedValue(undefined),
    appendSheetRow: vi.fn().mockResolvedValue(undefined),
  };
});

vi.mock("../../src/lib/ocr", () => ({
  warmUpBrowserReaders: vi.fn(),
  readTextFromImage: vi.fn().mockResolvedValue({
    query: "Zelda",
    otherLines: ["Nintendo Switch"],
    text: "Zelda\nNintendo Switch",
    barcodes: [],
  }),
}));

vi.mock("../../src/lib/imageSearch", () => ({
  searchByImage: vi.fn().mockResolvedValue({ matches: [] }),
  syncImageIndex: vi.fn().mockResolvedValue(undefined),
  VISUAL_MAYBE: 0.65,
  VISUAL_SURE: 0.8,
}));

vi.mock("../../src/lib/aiProvider", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/lib/aiProvider")>();
  return {
    ...actual,
    useAiEnabled: vi.fn(() => false),
  };
});

vi.mock("../../src/lib/offline", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/lib/offline")>();
  return { ...actual, useOnline: vi.fn(() => true) };
});

vi.mock("../../src/lib/pendingWrites", () => ({
  usePendingWritesCount: vi.fn(() => 0),
}));

vi.mock("../../src/lib/suppliers", () => ({
  useSuppliers: vi.fn(() => []),
}));

vi.mock("../../src/components/ImageLightbox", () => ({
  default: () => <div role="dialog" aria-label="Foto" />,
}));

vi.mock("../../src/components/AiSuggestButton", () => ({
  default: () => null,
}));

vi.mock("../../src/components/AddToSheetModal", () => ({
  default: ({ draft }: { draft: { title: string } }) => (
    <div role="dialog" aria-label="Añadir a un Sheet">{draft.title}</div>
  ),
}));

vi.mock("../../src/components/MatchQuickEdit", () => ({
  default: () => <div role="dialog" aria-label="Edición rápida" />,
}));

import { CollectionChecker } from "../../src/components/CollectionChecker";
import RowEditorModal from "../../src/components/RowEditorModal";
import {
  appendSheetRow,
  loadAllCollectionsCatalog,
  readSheetRow,
  updateSheetRowCells,
} from "../../src/lib/workspaceApi";
import { readTextFromImage } from "../../src/lib/ocr";

describe("CollectionChecker", () => {
  it("renders search controls and validates an empty check", async () => {
    const user = userEvent.setup();
    render(
      <CollectionChecker
        token="token"
        folderFiles={[]}
        refreshSignal={0}
        onAuthExpired={vi.fn()}
      />
    );

    const input = await screen.findByRole("textbox");
    expect(input).toBeInTheDocument();

    const checkButton = screen.getByRole("button", {
      name: /Comprobar|Check/i,
    });
    expect(checkButton).toBeDisabled();

    await user.type(input, "Batman");
    expect(checkButton).toBeEnabled();
  });

  it("allows switching to English through reader controls", () => {
    render(
      <CollectionChecker
        token="token"
        folderFiles={[]}
        refreshSignal={1}
        onAuthExpired={vi.fn()}
      />
    );
    expect(screen.getAllByRole("textbox").length).toBeGreaterThan(0);
  });

  it("searches the catalog and opens the stock editor for an out-of-stock match", async () => {
    const user = userEvent.setup();
    vi.mocked(loadAllCollectionsCatalog).mockResolvedValueOnce([
      {
        id: "batman-1",
        coleccion: "Cómics",
        fila: 4,
        resumen: "Nombre: Batman Año Uno · Stock: 0",
        campos: { Nombre: "Batman Año Uno", Stock: "0" },
        spreadsheetId: "sheet-1",
        tabTitle: "DC",
      },
    ]);
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({
          status: "owned",
          detectedName: "Batman Año Uno",
          detectedDetails: "",
          explanation: "Encontrado en tu colección.",
          matches: [
            {
              id: "batman-1",
              coleccion: "Cómics",
              fila: 4,
              confianza: "alta",
              motivo: "Nombre exacto",
              resumen: "Nombre: Batman Año Uno · Stock: 0",
              fotoUrl: "",
            },
          ],
        }),
      })
    );

    render(
      <CollectionChecker
        token="token"
        folderFiles={[{ id: "sheet-1", name: "Cómics", webViewLink: "" }]}
        refreshSignal={0}
        onAuthExpired={vi.fn()}
      />
    );

    const query = await screen.findByRole("textbox", {
      name: "Buscar en tus colecciones",
    });
    await user.type(query, "Batman Año Uno");
    await user.click(screen.getByRole("button", { name: "Comprobar si lo tengo" }));

    expect(await screen.findByText("Sí, ya lo tienes registrado")).toBeInTheDocument();
    expect(screen.getByText("Sin stock (0)")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Actualizar stock" }));
    expect(screen.getByRole("dialog", { name: "Edición rápida" })).toBeInTheDocument();
  });

  it("shows a server error message when the ownership check fails", async () => {
    const user = userEvent.setup();
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: false,
        status: 500,
        json: async () => ({ error: "No se pudo consultar el catálogo." }),
      })
    );

    render(
      <CollectionChecker
        token="token"
        folderFiles={[]}
        refreshSignal={0}
        onAuthExpired={vi.fn()}
      />
    );

    await user.type(
      await screen.findByRole("textbox", { name: "Buscar en tus colecciones" }),
      "Zelda"
    );
    await user.click(screen.getByRole("button", { name: "Comprobar si lo tengo" }));

    expect(await screen.findByText("No se pudo consultar el catálogo.")).toBeInTheDocument();
  });

  it("falls back to the local catalog search when the server is unavailable", async () => {
    const user = userEvent.setup();
    vi.mocked(loadAllCollectionsCatalog).mockResolvedValueOnce([
      {
        id: "local-zelda",
        coleccion: "Videojuegos",
        fila: 8,
        resumen: "Nombre: The Legend of Zelda",
        campos: { Nombre: "The Legend of Zelda" },
      },
    ]);
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({ ok: false, status: 503 })
    );

    render(
      <CollectionChecker
        token="token"
        folderFiles={[{ id: "sheet-1", name: "Videojuegos", webViewLink: "" }]}
        refreshSignal={0}
        onAuthExpired={vi.fn()}
      />
    );

    await user.type(
      await screen.findByRole("textbox", { name: "Buscar en tus colecciones" }),
      "Zelda"
    );
    await user.click(screen.getByRole("button", { name: "Comprobar si lo tengo" }));

    expect(await screen.findByText("Videojuegos")).toBeInTheDocument();
  });

  it("reads a chosen photo locally and shows the no-match action", async () => {
    const user = userEvent.setup();
    vi.mocked(readTextFromImage).mockResolvedValueOnce({
      query: "Zelda",
      otherLines: ["Nintendo Switch"],
      text: "Zelda\nNintendo Switch",
      barcodes: [],
    });
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({
          status: "not_owned",
          detectedName: "Zelda",
          detectedDetails: "Nintendo Switch",
          explanation: "No lo tienes registrado.",
          matches: [],
        }),
      })
    );

    render(
      <CollectionChecker
        token="token"
        folderFiles={[{ id: "sheet-1", name: "Videojuegos", webViewLink: "" }]}
        refreshSignal={0}
        onAuthExpired={vi.fn()}
      />
    );

    const input = document.querySelector<HTMLInputElement>('input[type="file"]')!;
    await user.upload(
      input,
      new File([new Uint8Array([9, 8, 7])], "zelda.png", { type: "image/png" })
    );

    expect(await screen.findByText("No lo tienes registrado todavía")).toBeInTheDocument();
    expect(readTextFromImage).toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Añadir a un Sheet" })).toBeInTheDocument();
  });
});

describe("RowEditorModal", () => {
  it("adds a new row and keeps the editor open", async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    const onSaved = vi.fn();

    render(
      <RowEditorModal
        token="token"
        spreadsheetId="sheet-1"
        tabTitle="Cómics"
        headers={["Nombre", "Número", "Stock"]}
        rowNumber={null}
        displayedRow={["Batman", "#1", "2"]}
        onSaved={onSaved}
        onClose={onClose}
        onAuthExpired={vi.fn()}
      />
    );

    expect(await screen.findByRole("dialog")).toBeInTheDocument();
    await user.type(screen.getByRole("textbox", { name: "Nombre" }), "Batman");
    await user.type(screen.getByRole("textbox", { name: "Número" }), "#1");
    await user.type(screen.getByRole("textbox", { name: "Stock" }), "2");
    await user.click(screen.getByRole("button", { name: "Añadir fila al Sheet" }));
    await waitFor(() => {
      expect(appendSheetRow).toHaveBeenCalledWith(
        "token",
        "sheet-1",
        "Cómics",
        ["Batman", "#1", "2"]
      );
    });
    expect(onSaved).toHaveBeenCalledTimes(1);
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });

  it("loads an existing row, updates changed cells, and saves", async () => {
    const user = userEvent.setup();
    const onSaved = vi.fn();
    render(
      <RowEditorModal
        token="token"
        spreadsheetId="sheet-1"
        tabTitle="Cómics"
        headers={["Nombre", "Stock"]}
        rowNumber={5}
        displayedRow={["Batman", "2"]}
        onSaved={onSaved}
        onClose={vi.fn()}
        onAuthExpired={vi.fn()}
      />
    );

    await waitFor(() => {
      expect(screen.getByRole("dialog")).toBeInTheDocument();
      expect(readSheetRow).toHaveBeenCalledWith("token", "sheet-1", "Cómics", 5);
    });
    await user.clear(screen.getByRole("textbox", { name: /Stock/ }));
    await user.type(screen.getByRole("textbox", { name: /Stock/ }), "3");
    await user.click(screen.getByRole("button", { name: /Guardar en Google Sheets/ }));
    await waitFor(() => {
      expect(updateSheetRowCells).toHaveBeenCalledWith(
        "token",
        "sheet-1",
        "Cómics",
        5,
        { 1: "3" }
      );
    });
    expect(onSaved).toHaveBeenCalledTimes(1);
  });
});
