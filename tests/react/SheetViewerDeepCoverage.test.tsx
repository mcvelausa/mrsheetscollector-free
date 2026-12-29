import { fireEvent, render, screen, waitFor } from "@testing-library/react";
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
  return {
    ...actual,
    useAiEnabled: vi.fn(),
  };
});

vi.mock("../../src/lib/aiSuggest", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/lib/aiSuggest")>();
  return {
    ...actual,
    suggestLocally: vi.fn(),
    suggestWithAi: vi.fn(),
  };
});

vi.mock("../../src/components/RowEditorModal", () => ({
  default: ({
    rowNumber,
    onPrev,
    onNext,
    onSaved,
    onClose,
  }: {
    rowNumber: number | null;
    onPrev?: () => void;
    onNext?: () => void;
    onSaved: () => void;
    onClose: () => void;
  }) => (
    <div role="dialog" aria-label="MockRowEditor">
      <span>EditRow:{rowNumber ?? "new"}</span>
      {onPrev && <button onClick={onPrev}>PrevRow</button>}
      {onNext && <button onClick={onNext}>NextRow</button>}
      <button onClick={onSaved}>SaveRow</button>
      <button onClick={onClose}>CloseRow</button>
    </div>
  ),
}));

vi.mock("../../src/components/MatchQuickEdit", () => ({
  default: ({
    rowNumber,
    title,
    onPrev,
    onNext,
    onSaved,
    onEditAll,
    onClose,
  }: {
    rowNumber: number;
    title: string;
    onPrev?: () => void;
    onNext?: () => void;
    onSaved: () => void;
    onEditAll: () => void;
    onClose: () => void;
  }) => (
    <div role="dialog" aria-label="MockQuickEdit">
      <span>QuickRow:{rowNumber}:{title}</span>
      {onPrev && <button onClick={onPrev}>QuickPrev</button>}
      {onNext && <button onClick={onNext}>QuickNext</button>}
      <button onClick={onSaved}>QuickSave</button>
      <button onClick={onEditAll}>QuickEditAll</button>
      <button onClick={onClose}>QuickClose</button>
    </div>
  ),
}));

import { SheetViewer } from "../../src/components/SheetViewer";
import { useAiEnabled } from "../../src/lib/aiProvider";
import { suggestLocally, suggestWithAi } from "../../src/lib/aiSuggest";
import {
  getSpreadsheetMetadata,
  readSheetTabRowsForDisplay,
  updateSheetRowCells,
  WorkspaceAuthError,
} from "../../src/lib/workspaceApi";

const singleFolder = {
  id: "folder-1",
  name: "MrSheetsCollector",
  url: "https://drive.google.com/drive/folders/folder-1",
};

describe("SheetViewer deep coverage", () => {
  beforeEach(() => {
    vi.mocked(useAiEnabled).mockReturnValue(false);
    vi.mocked(updateSheetRowCells).mockResolvedValue(undefined);
    vi.mocked(suggestLocally).mockResolvedValue("Nombre local");
    vi.mocked(suggestWithAi).mockResolvedValue("Nombre IA");
    vi.mocked(getSpreadsheetMetadata).mockResolvedValue({
      spreadsheetId: "sheet-1",
      title: "Colección",
      spreadsheetUrl: "https://docs.google.com/spreadsheets/d/sheet-1/edit#gid=0",
      sheets: [{ sheetId: 42, title: "DC" }],
    });
    vi.mocked(readSheetTabRowsForDisplay).mockResolvedValue([
      ["Nombre", "Precio", "Foto URL", "Vista Previa", "OCR", ""],
      [
        "Batman",
        "1.200,50 €",
        "https://example.com/batman.jpg",
        '=IMAGE("https://drive.google.com/file/d/drv-bat/view")',
        "TEXTO INTERNO",
        "Extra 1",
      ],
      [
        "Aquaman",
        "19,95 €",
        "",
        '=IMAGE("https://example.com/aqua.jpg")',
        "TEXTO 2",
        "",
      ],
      ["Flash", "#12", "", "", "", "1.200"],
      ["", "1,200.50 $", "https://example.com/only-url.jpg", "", "", ""],
    ]);
  });

  it("hides ALL-CAPS internal columns, sorts formatted numbers & blanks, filters via header popover, and navigates quick-edit & row-editor popups", async () => {
    const user = userEvent.setup();
    const onOpenRowDone = vi.fn();

    render(
      <SheetViewer
        token="token"
        folder={singleFolder}
        folderFiles={[
          { id: "sheet-1", name: "Cómics — id", webViewLink: "https://example.com/s1" },
        ]}
        refreshSignal={0}
        onAuthExpired={vi.fn()}
        onGoToUpload={vi.fn()}
        onRefreshFolder={vi.fn()}
        openRow={{ spreadsheetId: "sheet-1", tabTitle: "DC", rowNumber: 2 }}
        onOpenRowDone={onOpenRowDone}
      />
    );

    // openRow automatically opens RowEditorModal for row 2 and notifies parent
    expect(await screen.findByText("EditRow:2")).toBeInTheDocument();
    expect(onOpenRowDone).toHaveBeenCalledTimes(1);

    // Navigate next/prev in RowEditorModal, then close
    await user.click(screen.getByRole("button", { name: "NextRow" }));
    expect(screen.getByText("EditRow:3")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "PrevRow" }));
    expect(screen.getByText("EditRow:2")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "SaveRow" }));
    await user.click(screen.getByRole("button", { name: "CloseRow" }));

    // Internal column "OCR" is hidden
    expect(screen.queryByText("TEXTO INTERNO")).not.toBeInTheDocument();

    // Sort by Precio: asc -> desc -> off (exercises parseSortNumber with "1.200,50 €", "19,95 €", and blank)
    const sortPriceBtn = screen.getByRole("button", { name: "Ordenar por Precio" });
    await user.click(sortPriceBtn);
    await user.click(sortPriceBtn);
    await user.click(sortPriceBtn);

    // Sort by unnamed column 6 ("1.200" vs "Extra 1" vs "")
    const sortCol6Btn = screen.getByRole("button", { name: "Ordenar por esta columna" });
    await user.click(sortCol6Btn);

    // Desktop header filter popover: open, type filter, Escape clears, multi-filter clear button
    await user.click(screen.getByTitle("Buscar en Nombre"));
    const headerFilterInput = screen.getByRole("textbox", { name: "Buscar en Nombre" });
    await user.type(headerFilterInput, "Bat");
    expect(screen.getByRole("button", { name: /1 filtro/i })).toBeInTheDocument();

    await user.click(screen.getByTitle("Buscar en Precio"));
    const priceFilterInput = screen.getByRole("textbox", { name: "Buscar en Precio" });
    await user.type(priceFilterInput, "1.200");
    expect(screen.getByRole("button", { name: /2 filtros/i })).toBeInTheDocument();

    // Escape clears Precio filter; clear-all button clears remaining filter
    fireEvent.keyDown(priceFilterInput, { key: "Escape" });
    expect(screen.getByRole("button", { name: /1 filtro/i })).toBeInTheDocument();
    await user.click(screen.getByTitle("Quitar todos los filtros"));
    expect(screen.queryByTitle("Quitar todos los filtros")).not.toBeInTheDocument();

    // Thumbnail opens MatchQuickEdit (bigPhoto), navigates QuickNext/QuickPrev, saves, and switches to full editor
    const zoomButtons = screen.getAllByTitle("Ver foto en grande");
    await user.click(zoomButtons[0]);
    expect(await screen.findByText("QuickRow:2:Batman")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "QuickNext" }));
    expect(screen.getByText("QuickRow:3:Aquaman")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "QuickPrev" }));
    expect(screen.getByText("QuickRow:2:Batman")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "QuickSave" }));
    await user.click(screen.getByRole("button", { name: "QuickEditAll" }));
    expect(screen.getByText("EditRow:2")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "CloseRow" }));

    // New row save closes RowEditorModal automatically
    await user.click(screen.getByRole("button", { name: "Nueva fila" }));
    expect(screen.getByText("EditRow:new")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "SaveRow" }));
    expect(screen.queryByRole("dialog", { name: "MockRowEditor" })).not.toBeInTheDocument();

    // Mobile card keyboard Enter and broken thumbnail onError handler
    const mobileCard = screen.getByTitle("Editar fila 2");
    fireEvent.keyDown(mobileCard, { key: "Enter" });
    expect(screen.getByText("EditRow:2")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "CloseRow" }));

    const imgs = document.querySelectorAll("img");
    fireEvent.error(imgs[0]!);
    expect(imgs[0]!.style.display).toBe("none");
  });

  it("handles empty tabs, spreadsheet switching, retry after load error, and tab-change/auth errors", async () => {
    const user = userEvent.setup();
    const onAuthExpired = vi.fn();
    const onGoToUpload = vi.fn();

    // 1. Initial load fails with generic error -> Retry succeeds with empty tab
    vi.mocked(getSpreadsheetMetadata)
      .mockRejectedValueOnce(new Error("Error temporal de Google"))
      .mockResolvedValueOnce({
        spreadsheetId: "sheet-1",
        title: "Cómics",
        spreadsheetUrl: "",
        sheets: [
          { sheetId: 1, title: "Vacía" },
          { sheetId: 2, title: "SoloCabecera" },
        ],
      });
    vi.mocked(readSheetTabRowsForDisplay).mockResolvedValueOnce([]);

    render(
      <SheetViewer
        token="token"
        folder={singleFolder}
        folderFiles={[
          { id: "sheet-1", name: "Cómics", webViewLink: "" },
          { id: "sheet-2", name: "Manga", webViewLink: "" },
        ]}
        refreshSignal={0}
        onAuthExpired={onAuthExpired}
        onGoToUpload={onGoToUpload}
        onRefreshFolder={vi.fn()}
      />
    );

    expect(await screen.findByText("Error temporal de Google")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Reintentar" }));

    expect(await screen.findByText("La pestaña «Vacía» está vacía todavía.")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Agregar productos" }));
    expect(onGoToUpload).toHaveBeenCalledTimes(1);

    // 2. Tab change to header-only tab shows "No hay productos en esta pestaña."
    vi.mocked(readSheetTabRowsForDisplay).mockResolvedValueOnce([["Nombre", "Stock"]]);
    await user.selectOptions(screen.getByRole("combobox", { name: "Pestaña" }), "SoloCabecera");
    expect(
      (await screen.findAllByText("No hay productos en esta pestaña.")).length
    ).toBeGreaterThan(0);

    // 3. Tab change error & WorkspaceAuthError
    vi.mocked(readSheetTabRowsForDisplay).mockRejectedValueOnce(new Error("Pestaña dañada"));
    await user.selectOptions(screen.getByRole("combobox", { name: "Pestaña" }), "Vacía");
    expect(await screen.findByText("Pestaña dañada")).toBeInTheDocument();

    vi.mocked(readSheetTabRowsForDisplay).mockRejectedValueOnce(new WorkspaceAuthError("expired"));
    await user.selectOptions(screen.getByRole("combobox", { name: "Pestaña" }), "SoloCabecera");
    await waitFor(() => expect(onAuthExpired).toHaveBeenCalledTimes(1));

    // 4. Switching Sheet file triggers WorkspaceAuthError -> calls onAuthExpired
    vi.mocked(getSpreadsheetMetadata).mockRejectedValueOnce(new WorkspaceAuthError("expired"));
    await user.selectOptions(screen.getByRole("combobox", { name: "Sheet" }), "sheet-2");
    await waitFor(() => expect(onAuthExpired).toHaveBeenCalledTimes(2));
  });

  it("fills a column in bulk locally and with AI, handles row errors, stop, close, and Drive 401 expiry", async () => {
    const user = userEvent.setup();
    const onAuthExpired = vi.fn();
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    vi.mocked(readSheetTabRowsForDisplay).mockResolvedValue([
      ["Nombre", "Descripción", "Proveedor", "EAN13", "CODE128", "Objeto", "Color", "Vista Previa"],
      ["Item 1", "", "", "", "", "", "", '=IMAGE("https://drive.google.com/file/d/drv-1/view")'],
      ["Item 2", "", "", "", "", "", "", "https://example.com/item2.jpg"],
    ]);

    const { rerender } = render(
      <SheetViewer
        token="token"
        folder={singleFolder}
        folderFiles={[{ id: "sheet-1", name: "Cómics", webViewLink: "" }]}
        refreshSignal={0}
        onAuthExpired={onAuthExpired}
        onGoToUpload={vi.fn()}
        onRefreshFolder={vi.fn()}
      />
    );

    expect((await screen.findAllByText("Item 1")).length).toBeGreaterThan(0);

    // 1. Local bulk suggest: cancel confirm does nothing; accept confirm updates rows
    const confirmSpy = vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValueOnce(true);
    const localFillBtn = screen.getByRole("button", {
      name: "Sugerir el nombre con la foto en toda la columna (sin IA)",
    });
    await user.click(localFillBtn);
    expect(suggestLocally).not.toHaveBeenCalled();

    fetchMock.mockResolvedValueOnce({
      ok: true,
      status: 200,
      blob: async () => new Blob(["img"], { type: "image/jpeg" }),
    });
    await user.click(localFillBtn);
    await waitFor(() => {
      expect(suggestLocally).toHaveBeenCalledTimes(2);
      expect(updateSheetRowCells).toHaveBeenCalledTimes(2);
    });
    expect(await screen.findByText(/«Nombre»: 2 filas actualizadas/i)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Cerrar" }));
    expect(screen.queryByText(/filas actualizadas/i)).not.toBeInTheDocument();

    // 2. AI bulk suggest: one row fails, one succeeds -> shows "{n} con error"
    vi.mocked(useAiEnabled).mockReturnValue(true);
    rerender(
      <SheetViewer
        token="token"
        folder={singleFolder}
        folderFiles={[{ id: "sheet-1", name: "Cómics", webViewLink: "" }]}
        refreshSignal={0}
        onAuthExpired={onAuthExpired}
        onGoToUpload={vi.fn()}
        onRefreshFolder={vi.fn()}
      />
    );

    confirmSpy.mockReturnValueOnce(true);
    fetchMock.mockResolvedValueOnce({ ok: false, status: 404 });
    vi.mocked(suggestWithAi)
      .mockRejectedValueOnce(new Error("Cuota agotada"))
      .mockResolvedValueOnce("Descripción generada");

    const aiDescBtn = screen.getByRole("button", {
      name: "Proponer la descripción con IA en toda la columna",
    });
    await user.click(aiDescBtn);

    expect(await screen.findByText(/1 filas actualizadas/i)).toBeInTheDocument();
    expect(screen.getByText(/1 con error/i)).toBeInTheDocument();

    // 3. Drive 401 during photo fetch triggers WorkspaceAuthError -> onAuthExpired
    confirmSpy.mockReturnValueOnce(true);
    fetchMock.mockResolvedValueOnce({ ok: false, status: 401 });
    await user.click(
      screen.getByRole("button", { name: "Proponer el color con IA en toda la columna" })
    );
    await waitFor(() => expect(onAuthExpired).toHaveBeenCalledTimes(1));
    // 4. Clicking "Detener" while bulk fill is in progress stops remaining rows
    let resolveFirstRow!: (val: string) => void;
    vi.mocked(suggestWithAi).mockImplementationOnce(
      () => new Promise<string>((r) => (resolveFirstRow = r))
    );
    confirmSpy.mockReturnValueOnce(true);
    fetchMock.mockResolvedValueOnce({ ok: false, status: 404 });

    await user.click(
      screen.getByRole("button", { name: "Proponer el tipo de objeto con IA en toda la columna" })
    );
    const stopBtn = await screen.findByRole("button", { name: "Detener" });
    await user.click(stopBtn);
    resolveFirstRow("Cómic");
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Cerrar" })).toBeInTheDocument();
    });
    confirmSpy.mockRestore();
  });
});
