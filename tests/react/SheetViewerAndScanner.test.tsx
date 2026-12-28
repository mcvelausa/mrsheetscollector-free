import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../src/lib/workspaceApi", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/lib/workspaceApi")>();
  return {
    ...actual,
    getSpreadsheetMetadata: vi.fn(),
    readSheetTabRowsForDisplay: vi.fn(),
    updateSheetRowCells: vi.fn(),
  };
});

vi.mock("../../src/lib/aiProvider", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/lib/aiProvider")>();
  return { ...actual, useAiEnabled: vi.fn(() => false) };
});

vi.mock("../../src/components/RowEditorModal", () => ({
  default: () => <div role="dialog" aria-label="Editor de fila" />,
}));

vi.mock("../../src/components/MatchQuickEdit", () => ({
  default: () => <div role="dialog" aria-label="Edición rápida" />,
}));

vi.mock("../../src/lib/browserBarcodes", () => ({
  readBarcodeFromFrame: vi.fn(),
}));

import BarcodeScanner from "../../src/components/BarcodeScanner";
import { SheetViewer } from "../../src/components/SheetViewer";
import {
  getSpreadsheetMetadata,
  readSheetTabRowsForDisplay,
} from "../../src/lib/workspaceApi";

describe("SheetViewer", () => {
  beforeEach(() => {
    vi.mocked(getSpreadsheetMetadata).mockResolvedValue({
      spreadsheetId: "sheet-1",
      title: "Colección",
      spreadsheetUrl: "https://docs.google.com/spreadsheets/d/sheet-1",
      sheets: [
        { sheetId: 10, title: "Cómics" },
        { sheetId: 11, title: "Venta" },
      ],
    });
    vi.mocked(readSheetTabRowsForDisplay).mockResolvedValue([
      ["Nombre", "Número", "Stock"],
      ["Batman", "#1", "2"],
      ["Superman", "#2", "5"],
    ]);
  });

  it("shows the empty state and routes to upload", async () => {
    const user = userEvent.setup();
    const onGoToUpload = vi.fn();

    render(
      <SheetViewer
        token="token"
        folder={null}
        folderFiles={[]}
        refreshSignal={0}
        onAuthExpired={vi.fn()}
        onGoToUpload={onGoToUpload}
        onRefreshFolder={vi.fn()}
      />
    );

    expect(
      screen.getByText(/Aún no hay archivos en tu carpeta/i)
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Ir a Subir / Importar" }));
    expect(onGoToUpload).toHaveBeenCalledTimes(1);
  });

  it("loads rows, changes tabs, filters, sorts, refreshes, and opens a new row editor", async () => {
    const user = userEvent.setup();
    render(
      <SheetViewer
        token="token"
        folder={{ id: "folder-1", name: "MrSheetsCollector", url: "https://example.com" }}
        folderFiles={[
          {
            id: "sheet-1",
            name: "Cómics",
            webViewLink: "https://example.com/sheet-1",
          },
          {
            id: "sheet-2",
            name: "Libros",
            webViewLink: "https://example.com/sheet-2",
          },
        ]}
        refreshSignal={0}
        onAuthExpired={vi.fn()}
        onGoToUpload={vi.fn()}
        onRefreshFolder={vi.fn()}
      />
    );

    expect((await screen.findAllByText("Batman")).length).toBeGreaterThan(0);
    expect(screen.getAllByText("Superman").length).toBeGreaterThan(0);

    await user.selectOptions(screen.getByRole("combobox", { name: "Pestaña" }), "Venta");
    await waitFor(() => {
      expect(readSheetTabRowsForDisplay).toHaveBeenCalledWith("token", "sheet-1", "Venta");
    });

    await user.selectOptions(
      screen.getByRole("combobox", { name: "Columna para filtrar" }),
      "0"
    );
    const filter = screen.getByPlaceholderText("Buscar en Nombre");
    await user.type(filter, "sin resultados");
    expect(await screen.findAllByText("No hay productos que coincidan con los filtros.")).not.toHaveLength(0);
    await user.clear(filter);
    await user.selectOptions(
      screen.getByRole("combobox", { name: "Columna para filtrar" }),
      ""
    );

    await user.selectOptions(screen.getByRole("combobox", { name: "Ordenar por" }), "2:desc");
    const headers = await screen.findAllByRole("button", { name: /Ordenar/i });
    await user.click(headers[0]);

    await user.click(screen.getAllByText("Batman")[0]);
    expect(screen.getByRole("dialog", { name: "Editor de fila" })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Nueva fila" }));
    expect(screen.getByRole("dialog", { name: "Editor de fila" })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Actualizar carpeta y hoja" }));
  });
});

describe("BarcodeScanner", () => {
  it("shows a camera permission error and allows closing", async () => {
    const user = userEvent.setup();
    vi.stubGlobal("navigator", {
      ...navigator,
      mediaDevices: {
        getUserMedia: vi.fn().mockRejectedValue(new DOMException("Denied", "NotAllowedError")),
      },
    });

    const onClose = vi.fn();
    render(<BarcodeScanner onDetected={vi.fn()} onClose={onClose} />);

    expect(
      await screen.findByText(/No hay permiso para usar la cámara/i)
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Cerrar" }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("shows a clear unsupported-camera message", async () => {
    vi.stubGlobal("navigator", { ...navigator, mediaDevices: undefined });
    render(<BarcodeScanner onDetected={vi.fn()} onClose={vi.fn()} />);

    expect(
      await screen.findByText(/Este navegador no puede usar la cámara/i)
    ).toBeInTheDocument();
  });
});
