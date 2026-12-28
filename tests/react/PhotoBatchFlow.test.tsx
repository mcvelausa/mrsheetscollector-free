import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../src/lib/workspaceApi", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/lib/workspaceApi")>();
  return {
    ...actual,
    addSheetTab: vi.fn(),
    appendSheetRow: vi.fn().mockResolvedValue(7),
    areDrivePhotosPublic: vi.fn(() => false),
    displaySheetName: vi.fn((name: string) => name.replace(/ — .*/, "")),
    ensureFotosSubfolder: vi.fn(),
    getSpreadsheetMetadata: vi.fn().mockResolvedValue({
      spreadsheetId: "sheet-1",
      title: "Cómics",
      sheets: [{ sheetId: 1, title: "DC" }],
    }),
    loadAllCollectionsCatalog: vi.fn().mockResolvedValue([]),
    readSheetRow: vi.fn().mockResolvedValue([
      "Nombre",
      "Stock",
      "EAN13",
      "OCR",
      "Vista Previa",
      "Fecha",
    ]),
    setCellNumberFormat: vi.fn(),
    updateSheetRowCells: vi.fn(),
    uploadPhotoToDrive: vi.fn(),
  };
});

vi.mock("../../src/lib/photoProduct", () => ({
  readProductPhoto: vi.fn().mockResolvedValue({
    title: "Batman Año Uno",
    query: "Batman Año Uno",
    extraQueries: [],
    barcodes: [],
    ocrText: "Batman Año Uno",
    details: "",
  }),
  checkPhotoOwnership: vi.fn().mockResolvedValue({
    status: "not_owned",
    detectedName: "Batman Año Uno",
    detectedDetails: "",
    explanation: "No está en la colección.",
    matches: [],
  }),
}));

vi.mock("../../src/lib/heic", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/lib/heic")>();
  return {
    ...actual,
    toUsableImage: vi.fn(async (file: File) => file),
  };
});

import PhotoBatchImport from "../../src/components/PhotoBatchImport";
import { appendSheetRow } from "../../src/lib/workspaceApi";
import { checkPhotoOwnership, readProductPhoto } from "../../src/lib/photoProduct";

const targetSheet = {
  id: "sheet-1",
  name: "Cómics — interno",
  webViewLink: "https://docs.google.com/spreadsheets/d/sheet-1",
};

describe("PhotoBatchImport workflow", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(appendSheetRow).mockResolvedValue(7);
    vi.mocked(readProductPhoto).mockResolvedValue({
      title: "Batman Año Uno",
      query: "Batman Año Uno",
      extraQueries: [],
      barcodes: [],
      ocrText: "Batman Año Uno",
      details: "",
    });
    vi.mocked(checkPhotoOwnership).mockResolvedValue({
      status: "not_owned",
      detectedName: "Batman Año Uno",
      detectedDetails: "",
      explanation: "No está en la colección.",
      matches: [],
    });
  });

  it("reads a photo, checks ownership, inserts a new row, and reports completion", async () => {
    const user = userEvent.setup();
    const onInserted = vi.fn();

    const { container } = render(
      <PhotoBatchImport
        token="token"
        folderFiles={[]}
        targetSheet={targetSheet}
        tabName="DC"
        onAuthExpired={vi.fn()}
        onInserted={onInserted}
      />
    );

    const image = new File([new Uint8Array([1, 2, 3])], "batman.png", {
      type: "image/png",
    });
    await user.upload(container.querySelector('input[type="file"]')!, image);

    expect(await screen.findByText(/Insertados: 1 · No insertados: 0/i)).toBeInTheDocument();
    expect(screen.getByText("Insertado en Cómics › DC")).toBeInTheDocument();
    expect(readProductPhoto).toHaveBeenCalledWith(image);
    expect(checkPhotoOwnership).toHaveBeenCalled();
    expect(appendSheetRow).toHaveBeenCalledWith(
      "token",
      "sheet-1",
      "DC",
      expect.arrayContaining(["Batman Año Uno", "1"])
    );
    expect(onInserted).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole("button", { name: "Limpiar" }));
    expect(screen.queryByText("batman.png")).not.toBeInTheDocument();
  });

  it("marks a product as already owned and does not append another row", async () => {
    const user = userEvent.setup();
    vi.mocked(checkPhotoOwnership).mockResolvedValueOnce({
      status: "owned",
      detectedName: "Batman Año Uno",
      detectedDetails: "",
      explanation: "Ya está guardado.",
      matches: [
        {
          id: "existing",
          coleccion: "Cómics",
          fila: 4,
          confianza: "alta",
          motivo: "Código coincidente",
          resumen: "Batman Año Uno",
        },
      ],
    });

    const { container } = render(
      <PhotoBatchImport
        token="token"
        folderFiles={[]}
        targetSheet={targetSheet}
        tabName="DC"
        onAuthExpired={vi.fn()}
        onInserted={vi.fn()}
      />
    );

    const file = new File([new Uint8Array([4])], "duplicate.jpg", {
      type: "image/jpeg",
    });
    await user.upload(container.querySelector('input[type="file"]')!, file);

    expect(await screen.findByText(/No insertado: ya lo tienes/i)).toBeInTheDocument();
    expect(appendSheetRow).not.toHaveBeenCalled();
  });

  it("reports a target preparation error without losing the selected photo", async () => {
    const user = userEvent.setup();
    const { getSpreadsheetMetadata } = await import("../../src/lib/workspaceApi");
    vi.mocked(getSpreadsheetMetadata).mockRejectedValueOnce(new Error("Sheet no disponible"));

    const { container } = render(
      <PhotoBatchImport
        token="token"
        folderFiles={[]}
        targetSheet={targetSheet}
        tabName="DC"
        onAuthExpired={vi.fn()}
        onInserted={vi.fn()}
      />
    );

    await user.upload(
      container.querySelector('input[type="file"]')!,
      new File([new Uint8Array([5])], "waiting.png", { type: "image/png" })
    );

    await waitFor(() => {
      expect(screen.getByText("Sheet no disponible")).toBeInTheDocument();
    });
    expect(
      (await screen.findAllByText(/No se procesó: Sheet no disponible/i)).length
    ).toBeGreaterThan(0);
  });
});
