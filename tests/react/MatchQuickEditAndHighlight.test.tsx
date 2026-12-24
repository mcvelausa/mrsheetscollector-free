import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../src/lib/workspaceApi", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/lib/workspaceApi")>();
  return {
    ...actual,
    getSpreadsheetMetadata: vi.fn(),
    readSheetRow: vi.fn(),
    savePhotoToRow: vi.fn(),
    setCellNumberFormat: vi.fn(),
    updateSheetRowCells: vi.fn(),
  };
});

vi.mock("../../src/lib/pendingWrites", () => ({
  pendingPhotoFor: vi.fn().mockResolvedValue(null),
  usePendingWritesCount: vi.fn().mockReturnValue(0),
}));

import MatchQuickEdit from "../../src/components/MatchQuickEdit";
import { highlight, highlightSummary, searchTerms } from "../../src/lib/highlight";
import {
  getSpreadsheetMetadata,
  readSheetRow,
  setCellNumberFormat,
  updateSheetRowCells,
  WorkspaceAuthError,
} from "../../src/lib/workspaceApi";

describe("MatchQuickEdit", () => {
  beforeEach(() => {
    vi.mocked(readSheetRow).mockImplementation(async (_token, _id, _tab, row) => {
      if (row === 1) {
        return ["Nombre", "Descripción", "Stock", "Coste", "PVP"];
      }
      return ["Batman Año Uno", "Edición cartoné", "2", "12,5", "19.95"];
    });
    vi.mocked(getSpreadsheetMetadata).mockResolvedValue({
      spreadsheetId: "sheet-comics",
      title: "Cómics",
      spreadsheetUrl: "https://docs.google.com/spreadsheets/d/sheet-comics",
      sheets: [{ sheetId: 7, title: "DC" }],
    });
    vi.mocked(updateSheetRowCells).mockResolvedValue(undefined);
    vi.mocked(setCellNumberFormat).mockResolvedValue(undefined);
  });

  it("loads row values, validates numbers, and saves modified cells", async () => {
    const user = userEvent.setup();
    const onSaved = vi.fn();

    render(
      <MatchQuickEdit
        token="token-1"
        spreadsheetId="sheet-comics"
        tabTitle="DC"
        rowNumber={5}
        title="Batman Año Uno"
        onAuthExpired={vi.fn()}
        onClose={vi.fn()}
        onSaved={onSaved}
      />
    );

    const nameInput = await screen.findByRole("textbox", { name: "Nombre" });
    expect(nameInput).toHaveValue("Batman Año Uno");

    const stockInput = screen.getByLabelText("Stock");
    const costeInput = screen.getByLabelText("Coste");
    const pvpInput = screen.getByLabelText("PVP");

    expect(stockInput).toHaveValue("2");
    expect(costeInput).toHaveValue("12.50");
    expect(pvpInput).toHaveValue("19.95");

    const saveBtn = screen.getByRole("button", { name: "Guardar" });
    expect(saveBtn).toBeDisabled();

    await user.clear(stockInput);
    await user.type(stockInput, "abc");
    expect(saveBtn).toBeEnabled();
    await user.click(saveBtn);

    expect(
      screen.getByText("«Stock» tiene que ser un número.")
    ).toBeInTheDocument();
    expect(updateSheetRowCells).not.toHaveBeenCalled();

    await user.clear(stockInput);
    await user.type(stockInput, "4");
    await user.clear(pvpInput);
    await user.type(pvpInput, "21,5");
    await user.click(saveBtn);

    await waitFor(() => {
      expect(updateSheetRowCells).toHaveBeenCalledWith(
        "token-1",
        "sheet-comics",
        "DC",
        5,
        { 2: 4, 4: 21.5 }
      );
      expect(setCellNumberFormat).toHaveBeenCalledWith(
        "token-1",
        "sheet-comics",
        7,
        5,
        4,
        "0.00"
      );
      expect(onSaved).toHaveBeenCalledWith({ Stock: "4", PVP: "21.50" });
    });

    expect(screen.getByText("Guardado en el Sheet.")).toBeInTheDocument();
  });

  it("asks for confirmation before navigating to another row when there are unsaved edits", async () => {
    const user = userEvent.setup();
    const onNext = vi.fn();
    const confirmSpy = vi.spyOn(window, "confirm").mockReturnValueOnce(false);

    render(
      <MatchQuickEdit
        token="token-1"
        spreadsheetId="sheet-comics"
        tabTitle="DC"
        rowNumber={5}
        title="Batman Año Uno"
        onAuthExpired={vi.fn()}
        onClose={vi.fn()}
        onNext={onNext}
      />
    );

    const stockInput = await screen.findByLabelText("Stock");
    await user.clear(stockInput);
    await user.type(stockInput, "9");

    await user.click(screen.getByRole("button", { name: "Fila siguiente" }));
    expect(confirmSpy).toHaveBeenCalledTimes(1);
    expect(onNext).not.toHaveBeenCalled();

    confirmSpy.mockReturnValueOnce(true);
    await user.click(screen.getByRole("button", { name: "Fila siguiente" }));
    expect(onNext).toHaveBeenCalledTimes(1);
  });

  it("invokes onAuthExpired when reading the row fails with WorkspaceAuthError", async () => {
    const onAuthExpired = vi.fn();
    vi.mocked(readSheetRow).mockRejectedValueOnce(
      new WorkspaceAuthError("Token caducado")
    );

    render(
      <MatchQuickEdit
        token="expired-token"
        spreadsheetId="sheet-comics"
        tabTitle="DC"
        rowNumber={5}
        title="Batman Año Uno"
        onAuthExpired={onAuthExpired}
        onClose={vi.fn()}
      />
    );

    await waitFor(() => {
      expect(onAuthExpired).toHaveBeenCalledTimes(1);
    });
  });
});

describe("highlight & highlightSummary", () => {
  it("highlights terms ignoring accents, case, and dashes while keeping field names unbolded", () => {
    const terms = searchTerms(["edicion abstore"]);
    const { container } = render(
      <div>
        <p data-testid="plain">{highlight("Edición especial AB-STORE", terms)}</p>
        <p data-testid="summary">
          {highlightSummary("Edición: Edición AB-STORE · Stock: 3", terms)}
        </p>
      </div>
    );

    const plainBolds = [...container.querySelectorAll('[data-testid="plain"] strong')].map(
      (el) => el.textContent
    );
    expect(plainBolds).toEqual(["Edición", "AB-STORE"]);

    const summaryBolds = [
      ...container.querySelectorAll('[data-testid="summary"] strong'),
    ].map((el) => el.textContent);
    // "Edición:" label before colon is not bolded; only the value is bolded
    expect(summaryBolds).toEqual(["Edición", "AB-STORE"]);
  });
});
