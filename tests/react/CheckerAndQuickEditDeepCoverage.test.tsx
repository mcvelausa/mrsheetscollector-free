import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../src/lib/workspaceApi", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/lib/workspaceApi")>();
  return {
    ...actual,
    getSpreadsheetMetadata: vi.fn(),
    loadAllCollectionsCatalog: vi.fn(),
    readSheetRow: vi.fn(),
    savePhotoToRow: vi.fn(),
    setCellNumberFormat: vi.fn(),
    updateSheetRowCells: vi.fn(),
  };
});

vi.mock("../../src/lib/ocr", () => ({
  warmUpBrowserReaders: vi.fn(),
  readTextFromImage: vi.fn(),
}));

vi.mock("../../src/lib/imageSearch", () => ({
  searchByImage: vi.fn(),
  syncImageIndex: vi.fn(),
  VISUAL_MAYBE: 0.65,
  VISUAL_SURE: 0.8,
}));

vi.mock("../../src/lib/aiProvider", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/lib/aiProvider")>();
  return {
    ...actual,
    aiFetch: vi.fn(),
    useAiEnabled: vi.fn(),
  };
});

vi.mock("../../src/lib/offline", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/lib/offline")>();
  return { ...actual, useOnline: vi.fn(() => true) };
});

vi.mock("../../src/lib/pendingWrites", () => ({
  pendingPhotoFor: vi.fn(),
  usePendingWritesCount: vi.fn(),
}));

vi.mock("../../src/lib/heic", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/lib/heic")>();
  return {
    ...actual,
    toUsableImage: vi.fn(async (file: File) => file),
  };
});

vi.mock("../../src/components/BarcodeScanner", () => ({
  default: ({
    onDetected,
    onClose,
  }: {
    onDetected: (b: { code: string; format: string; kind: "isbn" }, f: File) => void;
    onClose: () => void;
  }) => (
    <div role="dialog" aria-label="MockBarcodeScanner">
      <button
        onClick={() =>
          onDetected(
            { code: "9788418000001", format: "EAN_13", kind: "isbn" },
            new File([new Uint8Array([1, 2])], "scan.jpg", { type: "image/jpeg" })
          )
        }
      >
        EmitScan
      </button>
      <button onClick={onClose}>CloseScan</button>
    </div>
  ),
}));

vi.mock("../../src/components/AddToSheetModal", () => ({
  default: ({
    draft,
    onSaved,
    onClose,
  }: {
    draft: { title: string; objeto?: string; color?: string };
    onSaved: (where: { file: string; tab: string }) => void;
    onClose: () => void;
  }) => (
    <div role="dialog" aria-label="MockAddToSheet">
      <span>Draft:{draft.title}:{draft.objeto}:{draft.color}</span>
      <button onClick={() => onSaved({ file: "Cómics", tab: "DC" })}>ConfirmAdd</button>
      <button onClick={onClose}>CancelAdd</button>
    </div>
  ),
}));

vi.mock("../../src/components/AiSuggestButton", () => ({
  default: ({
    target,
    getInput,
    onResult,
  }: {
    target: string;
    getInput: () => Promise<unknown>;
    onResult: (text: string) => void;
  }) => (
    <button
      type="button"
      aria-label={`mock-ai-${target}`}
      onClick={async () => {
        const input = await getInput();
        if (input) onResult(`Nuevo ${target}`);
      }}
    >
      AI {target}
    </button>
  ),
}));

import { CollectionChecker } from "../../src/components/CollectionChecker";
import MatchQuickEdit from "../../src/components/MatchQuickEdit";
import { aiFetch, useAiEnabled } from "../../src/lib/aiProvider";
import { toUsableImage } from "../../src/lib/heic";
import { searchByImage, syncImageIndex } from "../../src/lib/imageSearch";
import { readTextFromImage } from "../../src/lib/ocr";
import { pendingPhotoFor, usePendingWritesCount } from "../../src/lib/pendingWrites";
import {
  getSpreadsheetMetadata,
  loadAllCollectionsCatalog,
  readSheetRow,
  savePhotoToRow,
  setCellNumberFormat,
  updateSheetRowCells,
  WorkspaceAuthError,
} from "../../src/lib/workspaceApi";

describe("CollectionChecker deep coverage", () => {
  beforeEach(() => {
    vi.mocked(useAiEnabled).mockReturnValue(true);
    vi.mocked(usePendingWritesCount).mockReturnValue(0);
    vi.mocked(pendingPhotoFor).mockResolvedValue(null);
    vi.mocked(searchByImage).mockResolvedValue({ indexed: 0, total: 0, matches: [] });
    vi.mocked(syncImageIndex).mockImplementation(async (_urls, onProgress) => {
      onProgress?.({ indexed: 1, total: 2 });
      onProgress?.({ indexed: 2, total: 2 });
    });
    vi.mocked(loadAllCollectionsCatalog).mockResolvedValue([
      {
        id: "cat-1",
        coleccion: "Cómics",
        fila: 3,
        resumen: "Nombre: Watchmen · Stock: 2",
        campos: { Nombre: "Watchmen", Stock: "2", ISBN: "9788418000001" },
        fotoUrl: "https://example.com/watchmen.jpg",
        spreadsheetId: "sheet-1",
        tabTitle: "DC",
      },
      {
        id: "cat-ext",
        coleccion: "Externo",
        fila: 9,
        resumen: "Sin sheet directo",
        campos: { Nombre: "Externo" },
        fotoUrl: "https://example.com/ext.jpg",
      },
    ]);
  });

  it("scans live barcodes, shows image-index badge, opens MatchQuickEdit for in-stock & external matches, and routes to Sheets", async () => {
    const user = userEvent.setup();
    const onOpenRowInSheets = vi.fn();

    vi.mocked(readSheetRow).mockImplementation(async (_t, _id, _tab, r) =>
      r === 1 ? ["Nombre", "Stock"] : ["Watchmen", "2"]
    );
    vi.mocked(updateSheetRowCells).mockResolvedValue(undefined);

    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({
          status: "owned",
          detectedName: "Watchmen",
          detectedDetails: "",
          explanation: "Código ISBN exacto.",
          matches: [
            {
              id: "cat-1",
              coleccion: "Cómics",
              fila: 3,
              confianza: "alta",
              motivo: "ISBN igual",
              resumen: "Nombre: Watchmen · Stock: 2",
              fotoUrl: "https://example.com/watchmen.jpg",
            },
            {
              id: "cat-ext",
              coleccion: "Externo",
              fila: 9,
              confianza: "media",
              motivo: "Parecido",
              resumen: "Sin sheet directo",
              fotoUrl: "https://example.com/ext.jpg",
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
        onOpenRowInSheets={onOpenRowInSheets}
      />
    );

    expect(await screen.findByText("Búsqueda por foto lista")).toBeInTheDocument();

    // Open and close scanner, then open and emit barcode
    await user.click(screen.getByRole("button", { name: "Escanear código de barras" }));
    await user.click(screen.getByRole("button", { name: "CloseScan" }));
    await user.click(screen.getByRole("button", { name: "Escanear código de barras" }));
    await user.click(screen.getByRole("button", { name: "EmitScan" }));

    expect(await screen.findByText("Sí, ya lo tienes registrado")).toBeInTheDocument();
    expect(screen.getByText("ISBN")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Ver foto guardada/i })).toHaveAttribute(
      "href",
      "https://example.com/ext.jpg"
    );

    // Open preview lightbox on scanned photo and close, then remove photo
    await user.click(screen.getByRole("button", { name: "Ver foto en grande" }));
    expect(screen.getByRole("dialog", { name: "Foto" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Cerrar" }));

    // Open MatchQuickEdit for in-stock match ("Ver foto y stock"), save update, then "Editar todos los datos"
    await user.click(screen.getByRole("button", { name: "Ver foto y stock" }));
    const stockInput = await screen.findByLabelText("Stock");
    await user.clear(stockInput);
    await user.type(stockInput, "5");
    await user.click(screen.getByRole("button", { name: "Guardar" }));
    await waitFor(() => expect(updateSheetRowCells).toHaveBeenCalled());

    await user.click(screen.getByRole("button", { name: "Editar todos los datos" }));
    expect(onOpenRowInSheets).toHaveBeenCalledWith({
      spreadsheetId: "sheet-1",
      tabTitle: "DC",
      rowNumber: 3,
    });

    await user.click(screen.getByRole("button", { name: "Quitar foto" }));
  });

  it("reads photos with AI mode (success, warning, empty text, error), drag-and-drop, OCR barcodes/errors, Enter submit, and AddToSheet", async () => {
    const user = userEvent.setup();
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({
          status: "possible_match",
          detectedName: "Akira #1",
          detectedDetails: "Manga",
          aiWarning: "Aviso de revisión",
          explanation: "Título parecido.",
          matches: [
            {
              id: "cat-1",
              coleccion: "Cómics",
              fila: 3,
              confianza: "media",
              motivo: "Palabra común",
              resumen: "Nombre: Akira",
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

    await screen.findByText("Búsqueda por foto lista");

    // Empty form submission sets validation error
    const form = screen.getByRole("textbox", { name: "Buscar en tus colecciones" }).closest("form")!;
    fireEvent.submit(form);
    expect(
      await screen.findByText("Sube una foto o escribe el nombre del producto.")
    ).toBeInTheDocument();

    // Switch photo reader to AI ("Con IA")
    await user.click(screen.getByRole("radio", { name: "Con IA" }));
    expect(localStorage.getItem("mrsheets:photoReader")).toBe("ai");

    // 0. AI photo read !ok error
    vi.mocked(aiFetch).mockResolvedValueOnce({
      ok: false,
      json: async () => ({ error: "Servicio IA caído" }),
    } as Response);
    const dropzone = screen
      .getByRole("textbox", { name: "Buscar en tus colecciones" })
      .closest("div")!;
    fireEvent.drop(dropzone, {
      dataTransfer: {
        files: [new File([new Uint8Array([1, 1])], "err.jpg", { type: "image/jpeg" })],
      },
    });
    expect(await screen.findByText("Servicio IA caído")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Quitar foto" }));

    // 1. AI photo read returns empty searchQuery -> error message
    vi.mocked(aiFetch).mockResolvedValueOnce({
      ok: true,
      json: async () => ({ detectedName: "", searchQuery: "" }),
    } as Response);

    fireEvent.dragOver(dropzone);
    fireEvent.dragLeave(dropzone);
    fireEvent.drop(dropzone, {
      dataTransfer: {
        files: [new File([new Uint8Array([3, 4])], "akira.jpg", { type: "image/jpeg" })],
      },
    });

    expect(
      await screen.findByText(
        "No se pudo leer texto en la foto. Escribe el nombre en el buscador."
      )
    ).toBeInTheDocument();

    // 2. AI photo read succeeds -> shows possible_match, extractedQuery, Edit text button, aiWarning
    await user.click(screen.getByRole("button", { name: "Quitar foto" }));
    vi.mocked(aiFetch).mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        detectedName: "Akira #1",
        detectedDetails: "Katsuhiro Otomo",
        searchQuery: "Akira 1",
        altSearchQuery: "Akira",
      }),
    } as Response);

    fireEvent.drop(dropzone, {
      dataTransfer: {
        files: [new File([new Uint8Array([5, 6])], "akira2.jpg", { type: "image/jpeg" })],
      },
    });

    expect(
      await screen.findByText("Posible coincidencia en tus colecciones")
    ).toBeInTheDocument();
    expect(screen.getByText("Aviso de revisión")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Editar el texto" }));
    expect(screen.getByRole("textbox", { name: "Buscar en tus colecciones" })).toHaveFocus();

    // Press Enter key in query input to re-check
    fireEvent.keyDown(screen.getByRole("textbox", { name: "Buscar en tus colecciones" }), {
      key: "Enter",
    });
    await waitFor(() => expect(fetch).toHaveBeenCalled());

    // 3. Switch back to OCR ("Sin IA"): test ISSN/info barcode pills & AddToSheetModal flow
    await user.click(screen.getByRole("radio", { name: "Sin IA" }));
    vi.mocked(readTextFromImage).mockImplementationOnce(async (_f, onProgress) => {
      onProgress?.(20, "loading");
      onProgress?.(80, "reading");
      return {
        query: "Spider-Man",
        otherLines: ["Marvel"],
        text: "Spider-Man #10",
        objeto: "Cómic",
        color: "Rojo",
        barcodes: [
          {
            code: "9771234567003",
            format: "EAN_13",
            kind: "issn",
            issn: "1234-567X",
            issue: "10",
            info: { title: "Amazing Spider-Man", subtitle: "Vol 1", publisher: "Marvel", source: "Open Library" },
          },
        ],
      };
    });

    fireEvent.drop(dropzone, {
      dataTransfer: {
        files: [new File([new Uint8Array([7, 8])], "spidey.jpg", { type: "image/jpeg" })],
      },
    });

    expect(await screen.findByText(/ISSN 1234-567X/)).toBeInTheDocument();
    expect(screen.getByText(/Número 10/)).toBeInTheDocument();

    // Click "Añadir a un Sheet" -> verify draft -> confirm add -> shows "Añadido a Cómics › DC."
    await user.click(screen.getByRole("button", { name: "Añadir a un Sheet" }));
    expect(
      screen.getByText("Draft:Amazing Spider-Man Vol 1:Cómic:Rojo")
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "ConfirmAdd" }));
    expect(await screen.findByText("Añadido a Cómics › DC.")).toBeInTheDocument();

    // 4. toUsableImage error, OCR reader failure, OCR empty+visual-only match, and OCR empty+no-visual error
    vi.mocked(toUsableImage).mockRejectedValueOnce(new Error("HEIC corrupto"));
    fireEvent.drop(dropzone, {
      dataTransfer: {
        files: [new File([new Uint8Array([1])], "bad.heic", { type: "image/heic" })],
      },
    });
    expect(await screen.findByText("HEIC corrupto")).toBeInTheDocument();

    await user.clear(screen.getByRole("textbox", { name: "Buscar en tus colecciones" }));
    await user.click(screen.getByRole("button", { name: "Quitar foto" }));

    // OCR throws -> shows offline first-time reader error
    vi.mocked(readTextFromImage).mockRejectedValueOnce(new Error("wasm failed"));
    fireEvent.drop(dropzone, {
      dataTransfer: {
        files: [new File([new Uint8Array([2])], "fail-ocr.jpg", { type: "image/jpeg" })],
      },
    });
    expect(
      await screen.findByText(/No se pudo leer la foto sin IA/i)
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Quitar foto" }));

    // OCR reads no text + no visual match -> shows combined error
    vi.mocked(readTextFromImage).mockResolvedValueOnce({
      query: "",
      otherLines: [],
      text: "",
      barcodes: [],
    });
    vi.mocked(searchByImage).mockResolvedValueOnce({ indexed: 2, total: 2, matches: [] });
    fireEvent.drop(dropzone, {
      dataTransfer: {
        files: [new File([new Uint8Array([3])], "empty.jpg", { type: "image/jpeg" })],
      },
    });
    expect(
      await screen.findByText(/No se pudo leer texto en la foto ni hay fotos parecidas/i)
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Quitar foto" }));

    // OCR reads no text + visual match >= VISUAL_MAYBE -> returns visual-only possible_match
    vi.mocked(readTextFromImage).mockResolvedValueOnce({
      query: "",
      otherLines: [],
      text: "",
      barcodes: [],
    });
    vi.mocked(searchByImage).mockResolvedValueOnce({
      indexed: 2,
      total: 2,
      matches: [{ url: "https://example.com/watchmen.jpg", score: 0.72 }],
    });
    fireEvent.drop(dropzone, {
      dataTransfer: {
        files: [new File([new Uint8Array([4])], "visual-only.jpg", { type: "image/jpeg" })],
      },
    });
    expect(
      await screen.findByText("Encontrado por el parecido de la foto, sin IA ni internet.")
    ).toBeInTheDocument();
  });
});

describe("MatchQuickEdit deep coverage", () => {
  beforeEach(() => {
    vi.mocked(usePendingWritesCount).mockReturnValue(1);
    vi.mocked(pendingPhotoFor).mockResolvedValue(null);
    vi.mocked(getSpreadsheetMetadata).mockResolvedValue({
      spreadsheetId: "sheet-1",
      title: "Cómics",
      spreadsheetUrl: "",
      sheets: [{ sheetId: 5, title: "DC" }],
    });
    vi.mocked(updateSheetRowCells).mockResolvedValue(undefined);
    vi.mocked(setCellNumberFormat).mockResolvedValue(undefined);
  });

  it("focuses stock when requested, uploads a photo creating a missing Foto column, and adds missing data columns on save", async () => {
    const user = userEvent.setup({ applyAccept: false });
    const onSaved = vi.fn();
    const onClose = vi.fn();
    const onAuthExpired = vi.fn();

    // Sheet only has "Código": no photo column and no Stock/Nombre/Descripción/Coste/PVP columns yet
    vi.mocked(readSheetRow).mockImplementation(async (_t, _id, _tab, r) =>
      r === 1 ? ["Código"] : ["BAT-01"]
    );

    render(
      <MatchQuickEdit
        token="token"
        spreadsheetId="sheet-1"
        tabTitle="DC"
        rowNumber={2}
        title="Batman"
        focusStock={true}
        driveFolderId="folder-1"
        onAuthExpired={onAuthExpired}
        onClose={onClose}
        onSaved={onSaved}
      />
    );

    const stockInput = await screen.findByLabelText("Stock");
    await waitFor(() => expect(stockInput).toHaveFocus());
    expect(screen.getByText("Este producto no tiene foto.")).toBeInTheDocument();

    const fileInput = document.querySelector<HTMLInputElement>('input[type="file"]')!;

    // 1. Non-image rejected
    await user.upload(
      fileInput,
      new File(["<svg/>"], "bad.svg", { type: "image/svg+xml" })
    );
    expect(await screen.findByText("Ese archivo no es una imagen.")).toBeInTheDocument();

    // 1b. Click "Subir foto" button, then exercise error, auth-expiry, and online upload branches
    await user.click(screen.getByRole("button", { name: "Subir foto" }));

    vi.mocked(savePhotoToRow).mockRejectedValueOnce(new Error("Error Drive"));
    await user.upload(
      fileInput,
      new File([new Uint8Array([2])], "err.jpg", { type: "image/jpeg" })
    );
    expect(await screen.findByText("Error Drive")).toBeInTheDocument();

    vi.mocked(savePhotoToRow).mockRejectedValueOnce(new WorkspaceAuthError("expired"));
    await user.upload(
      fileInput,
      new File([new Uint8Array([2])], "exp.jpg", { type: "image/jpeg" })
    );
    await waitFor(() => expect(onAuthExpired).toHaveBeenCalledTimes(1));

    // 2. Online upload reuses "Foto" header and saves photo
    vi.mocked(savePhotoToRow).mockResolvedValueOnce(
      '=IMAGE("https://lh3.googleusercontent.com/d/new-pic")'
    );
    await user.upload(
      fileInput,
      new File([new Uint8Array([1, 2, 3])], "batman.jpg", { type: "image/jpeg" })
    );

    await waitFor(() => {
      expect(updateSheetRowCells).toHaveBeenCalledWith("token", "sheet-1", "DC", 1, {
        1: "Foto",
      });
      expect(savePhotoToRow).toHaveBeenCalled();
    });
    expect(
      await screen.findByText("Foto subida a Drive y guardada en el Sheet.")
    ).toBeInTheDocument();

    // Trigger image onLoad and onError
    const img = document.querySelector("img")!;
    fireEvent.load(img);
    fireEvent.error(img);
    expect(screen.getByText("No se pudo cargar la foto.")).toBeInTheDocument();

    // 3. Edit Nombre + Stock + PVP when those columns don't exist yet -> creates headers & saves
    await user.type(screen.getByRole("textbox", { name: "Nombre" }), "Batman #1");
    await user.type(stockInput, "3");
    await user.type(screen.getByLabelText("PVP"), "15.50");
    await user.click(screen.getByRole("button", { name: "Guardar" }));

    await waitFor(() => {
      expect(updateSheetRowCells).toHaveBeenCalledWith(
        "token",
        "sheet-1",
        "DC",
        1,
        expect.objectContaining({ 2: "Nombre", 3: "Stock", 4: "PVP" })
      );
      expect(onSaved).toHaveBeenCalledWith({
        Nombre: "Batman #1",
        Stock: "3",
        PVP: "15.50",
      });
    });
    expect(
      screen.getByText(
        "Guardado en este equipo: se enviará al Sheet cuando vuelva internet."
      )
    ).toBeInTheDocument();

    // Escape closes modal
    fireEvent.keyDown(document, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("loads pending offline photo, reads Drive photo in AI suggest (200 & 401), and handles save errors", async () => {
    const user = userEvent.setup();
    const onAuthExpired = vi.fn();
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    vi.mocked(pendingPhotoFor).mockResolvedValueOnce(
      new File([new Uint8Array([9])], "pending.jpg", { type: "image/jpeg" })
    );
    vi.mocked(readSheetRow).mockImplementation(async (_t, _id, _tab, r) =>
      r === 1
        ? ["Nombre", "Descripción", "Vista Previa"]
        : ["Sandman", "Vertigo", '=IMAGE("https://drive.google.com/file/d/drv-sand/view")']
    );

    const { rerender } = render(
      <MatchQuickEdit
        token="token"
        spreadsheetId="sheet-1"
        tabTitle="DC"
        rowNumber={4}
        title="Sandman"
        onAuthExpired={onAuthExpired}
        onClose={vi.fn()}
      />
    );

    expect(
      await screen.findByText("La foto se subirá a Drive cuando vuelva internet.")
    ).toBeInTheDocument();

    // AI suggest uses localPhoto when present
    await user.click(screen.getByRole("button", { name: "mock-ai-name" }));
    expect(screen.getByRole("textbox", { name: "Nombre" })).toHaveValue("Nuevo name");

    // Save error handling: generic Error & WorkspaceAuthError
    vi.mocked(updateSheetRowCells).mockRejectedValueOnce(new Error("Fallo guardando celda"));
    await user.click(screen.getByRole("button", { name: "Guardar" }));
    expect(await screen.findByText("Fallo guardando celda")).toBeInTheDocument();

    vi.mocked(updateSheetRowCells).mockRejectedValueOnce(new WorkspaceAuthError("expired"));
    await user.click(screen.getByRole("button", { name: "Guardar" }));
    await waitFor(() => expect(onAuthExpired).toHaveBeenCalledTimes(1));

    // Mount a fresh instance without pendingPhotoFor and with Drive fotoUrl to test Drive fetch 200 & 401 in aiInput
    rerender(
      <MatchQuickEdit
        key="hellblazer"
        token="token"
        spreadsheetId="sheet-1"
        tabTitle="DC"
        rowNumber={6}
        title="Hellblazer"
        fotoUrl="https://drive.google.com/file/d/drv-hell/view"
        onAuthExpired={onAuthExpired}
        onClose={vi.fn()}
      />
    );
    await screen.findByRole("textbox", { name: "Nombre" });

    fetchMock.mockResolvedValueOnce({
      ok: true,
      status: 200,
      blob: async () => new Blob(["jpg"], { type: "image/jpeg" }),
    });
    await user.click(screen.getByRole("button", { name: "mock-ai-name" }));
    expect(screen.getByRole("textbox", { name: "Nombre" })).toHaveValue("Nuevo name");

    fetchMock.mockResolvedValueOnce({ ok: false, status: 401 });
    await user.click(screen.getByRole("button", { name: "mock-ai-description" }));
    await waitFor(() => expect(onAuthExpired).toHaveBeenCalledTimes(2));
  });
});
