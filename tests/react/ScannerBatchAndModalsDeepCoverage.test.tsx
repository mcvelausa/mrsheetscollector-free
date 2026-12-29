import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../src/lib/browserBarcodes", () => ({
  readBarcodeFromFrame: vi.fn(),
}));

vi.mock("../../src/lib/workspaceApi", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/lib/workspaceApi")>();
  return {
    ...actual,
    addSheetTab: vi.fn(),
    appendSheetRow: vi.fn(),
    areDrivePhotosPublic: vi.fn(),
    createDriveFolder: vi.fn(),
    ensureFotosSubfolder: vi.fn(),
    getDefaultCollectorFolder: vi.fn(),
    getSpreadsheetMetadata: vi.fn(),
    listDriveFolders: vi.fn(),
    loadAllCollectionsCatalog: vi.fn(),
    readSheetRow: vi.fn(),
    setCellNumberFormat: vi.fn(),
    setDrivePhotosPublic: vi.fn(),
    updateSheetRowCells: vi.fn(),
    uploadPhotoToDrive: vi.fn(),
  };
});

vi.mock("../../src/lib/photoProduct", () => ({
  checkPhotoOwnership: vi.fn(),
  readProductPhoto: vi.fn(),
}));

vi.mock("../../src/lib/heic", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/lib/heic")>();
  return {
    ...actual,
    toUsableImage: vi.fn(async (file: File) => file),
  };
});

vi.mock("../../src/lib/firebaseAuth", () => ({
  getGoogleProjectId: vi.fn(() => "proj-123"),
  preloadGoogleIdentity: vi.fn(),
  requestGeminiPermission: vi.fn().mockResolvedValue("gem-token"),
}));

vi.mock("../../src/lib/aiProvider", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/lib/aiProvider")>();
  return {
    ...actual,
    addGoogleAccountGemini: vi.fn().mockResolvedValue(undefined),
    getSelectedAiProvider: vi.fn(() => "google"),
    onAiProviderChange: vi.fn(() => () => {}),
    setAiEnabled: vi.fn(),
    useAiEnabled: vi.fn(() => true),
    useGeminiAccountStatus: vi.fn(() => ({
      ready: false,
      signedIn: false,
      reason: "Generative Language API desactivada",
    })),
  };
});

vi.mock("../../src/components/AiProviderSelect", () => ({
  default: () => <select aria-label="Proveedor IA"><option>Gemini</option></select>,
}));

vi.mock("../../src/components/RowEditorModal", () => ({
  default: ({
    initialValues,
    onSaved,
    onClose,
  }: {
    initialValues?: string[];
    onSaved: () => void;
    onClose: () => void;
  }) => (
    <div role="dialog" aria-label="MockRowEditor">
      <span>EditorValues:{(initialValues || []).join("|")}</span>
      <button onClick={onSaved}>SaveFromEditor</button>
      <button onClick={onClose}>CloseFromEditor</button>
    </div>
  ),
}));

import AddToSheetModal from "../../src/components/AddToSheetModal";
import AdminPage from "../../src/components/AdminPage";
import BarcodeScanner from "../../src/components/BarcodeScanner";
import FolderPickerModal from "../../src/components/FolderPickerModal";
import ImageLightbox from "../../src/components/ImageLightbox";
import PhotoBatchImport from "../../src/components/PhotoBatchImport";
import RowNavArrows from "../../src/components/RowNavArrows";
import {
  addGoogleAccountGemini,
  getSelectedAiProvider,
  useGeminiAccountStatus,
} from "../../src/lib/aiProvider";
import { readBarcodeFromFrame } from "../../src/lib/browserBarcodes";
import { toUsableImage } from "../../src/lib/heic";
import { checkPhotoOwnership, readProductPhoto } from "../../src/lib/photoProduct";
import {
  addSheetTab,
  appendSheetRow,
  areDrivePhotosPublic,
  createDriveFolder,
  ensureFotosSubfolder,
  getDefaultCollectorFolder,
  getSpreadsheetMetadata,
  listDriveFolders,
  loadAllCollectionsCatalog,
  readSheetRow,
  setCellNumberFormat,
  updateSheetRowCells,
  uploadPhotoToDrive,
  WorkspaceAuthError,
} from "../../src/lib/workspaceApi";

describe("BarcodeScanner deep coverage", () => {
  beforeEach(() => {
    const ctxMock = {
      drawImage: vi.fn(),
      getImageData: vi.fn(
        () => ({ data: new Uint8ClampedArray(16), width: 2, height: 2 }) as ImageData
      ),
    };
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(
      ctxMock as unknown as CanvasRenderingContext2D
    );
    vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation((cb) => {
      cb(new Blob(["jpeg"], { type: "image/jpeg" }));
    });
  });

  it("streams camera frames, toggles torch (and disables on constraint failure), and confirms two consecutive barcode reads", async () => {
    const user = userEvent.setup();
    const onDetected = vi.fn();
    const applyConstraints = vi
      .fn()
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error("torch broken"));
    const stopTrack = vi.fn();

    const mockStream = {
      getTracks: () => [{ stop: stopTrack }],
      getVideoTracks: () => [
        {
          stop: stopTrack,
          getCapabilities: () => ({ torch: true }),
          applyConstraints,
        },
      ],
    } as unknown as MediaStream;

    const vibrate = vi.fn();
    vi.stubGlobal("navigator", {
      ...navigator,
      vibrate,
      mediaDevices: {
        getUserMedia: vi.fn().mockResolvedValue(mockStream),
      },
    });

    vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
    Object.defineProperty(HTMLVideoElement.prototype, "readyState", {
      configurable: true,
      get: () => 4,
    });
    Object.defineProperty(HTMLVideoElement.prototype, "videoWidth", {
      configurable: true,
      get: () => 1280,
    });
    Object.defineProperty(HTMLVideoElement.prototype, "videoHeight", {
      configurable: true,
      get: () => 720,
    });

    const barcode = { code: "9788499990001", format: "EAN_13", kind: "isbn" as const };
    vi.mocked(readBarcodeFromFrame)
      .mockRejectedValueOnce(new Error("blurry frame"))
      .mockResolvedValueOnce(barcode)
      .mockResolvedValueOnce(barcode);

    const { unmount } = render(
      <BarcodeScanner onDetected={onDetected} onClose={vi.fn()} />
    );

    // Torch button appears, turns on, and hides when applyConstraints fails on second click
    const torchOnBtn = await screen.findByRole("button", { name: "Encender linterna" });
    await user.click(torchOnBtn);
    expect(applyConstraints).toHaveBeenCalledTimes(1);

    const torchOffBtn = screen.getByRole("button", { name: "Apagar linterna" });
    await user.click(torchOffBtn);
    await waitFor(() => {
      expect(screen.queryByRole("button", { name: /linterna/i })).not.toBeInTheDocument();
    });

    // Two consecutive reads within 1500ms trigger vibrate + onDetected(barcode, frame)
    await waitFor(
      () => {
        expect(onDetected).toHaveBeenCalledWith(barcode, expect.any(File));
      },
      { timeout: 2000 }
    );
    expect(vibrate).toHaveBeenCalledWith(80);

    unmount();
    expect(stopTrack).toHaveBeenCalled();
  });

  it("shows generic camera failure message when getUserMedia fails with non-permission error", async () => {
    vi.stubGlobal("navigator", {
      ...navigator,
      mediaDevices: {
        getUserMedia: vi.fn().mockRejectedValue(new DOMException("Busy", "NotReadableError")),
      },
    });

    render(<BarcodeScanner onDetected={vi.fn()} onClose={vi.fn()} />);
    expect(await screen.findByText("No se pudo abrir la cámara.")).toBeInTheDocument();
  });

  it("stops media tracks if unmounted while getUserMedia is still pending", async () => {
    const stopTrack = vi.fn();
    let resolveStream!: (s: MediaStream) => void;
    vi.stubGlobal("navigator", {
      ...navigator,
      mediaDevices: {
        getUserMedia: vi.fn(
          () => new Promise<MediaStream>((r) => (resolveStream = r))
        ),
      },
    });

    const { unmount } = render(<BarcodeScanner onDetected={vi.fn()} onClose={vi.fn()} />);
    unmount();
    resolveStream({
      getTracks: () => [{ stop: stopTrack }],
      getVideoTracks: () => [],
    } as unknown as MediaStream);

    await waitFor(() => expect(stopTrack).toHaveBeenCalledTimes(1));
  });
});

describe("PhotoBatchImport deep coverage", () => {
  const targetSheet = {
    id: "sheet-1",
    name: "Cómics — id",
    webViewLink: "https://docs.google.com/spreadsheets/d/sheet-1",
  };

  beforeEach(() => {
    vi.mocked(areDrivePhotosPublic).mockReturnValue(true);
    vi.mocked(ensureFotosSubfolder).mockResolvedValue({
      id: "fotos-1",
      name: "Fotos",
      url: "",
    });
    vi.mocked(uploadPhotoToDrive).mockResolvedValue({
      fileId: "drv-1",
      directImageUrl: "https://lh3.googleusercontent.com/d/drv-1",
      viewUrl: "https://drive.google.com/file/d/drv-1/view",
    });
    vi.mocked(loadAllCollectionsCatalog).mockResolvedValue([]);
    vi.mocked(updateSheetRowCells).mockResolvedValue(undefined);
    vi.mocked(appendSheetRow).mockResolvedValue(5);
    vi.mocked(setCellNumberFormat).mockResolvedValue(undefined);
  });

  it("creates missing tab & default headers, handles unreadable, possible_match, partial barcode insert with PVP/formula escaping, HEIC >10MB, drag-drop, and lightbox", async () => {
    const user = userEvent.setup();
    const onInserted = vi.fn();

    // Missing tab "Manga" is created via addSheetTab; empty row 1 gets DEFAULT_HEADERS + PVP
    vi.mocked(getSpreadsheetMetadata)
      .mockResolvedValueOnce({
        spreadsheetId: "sheet-1",
        title: "Cómics",
        spreadsheetUrl: "",
        sheets: [{ sheetId: 1, title: "DC" }],
      })
      .mockResolvedValueOnce({
        spreadsheetId: "sheet-1",
        title: "Cómics",
        spreadsheetUrl: "",
        sheets: [
          { sheetId: 1, title: "DC" },
          { sheetId: 9, title: "Manga" },
        ],
      });
    vi.mocked(readSheetRow).mockResolvedValueOnce(["", "  "]);

    // 4 items: 1) unreadable, 2) possible_match (no codes), 3) partial barcode match + insert, 4) oversized HEIC
    vi.mocked(readProductPhoto)
      .mockResolvedValueOnce({
        title: "",
        query: "",
        extraQueries: [],
        barcodes: [],
        ocrText: "",
        details: "",
      })
      .mockResolvedValueOnce({
        title: "Naruto #1",
        query: "Naruto",
        extraQueries: [],
        barcodes: [],
        ocrText: "Naruto",
        details: "",
      })
      .mockResolvedValueOnce({
        title: "One Piece #1",
        query: "One Piece",
        extraQueries: [],
        barcodes: [{ code: "0724382310020", format: "EAN_13", kind: "ean" }],
        ocrText: "=SUM(1,2) Comparable value €12,95",
        details: "",
        objeto: "Manga",
        color: "Azul",
      });

    vi.mocked(checkPhotoOwnership)
      .mockResolvedValueOnce({
        status: "possible_match",
        detectedName: "Naruto #1",
        detectedDetails: "",
        explanation: "Similar",
        matches: [
          {
            id: "m1",
            coleccion: "Manga",
            fila: 2,
            confianza: "media",
            motivo: "Parecido",
            resumen: "Naruto",
          },
        ],
      })
      .mockResolvedValueOnce({
        status: "possible_match",
        detectedName: "One Piece #1",
        detectedDetails: "",
        explanation: "Código distinto",
        matches: [
          {
            id: "m2",
            coleccion: "Manga",
            fila: 3,
            confianza: "media",
            motivo: "Nombre",
            resumen: "One Piece",
          },
        ],
      });

    vi.mocked(toUsableImage).mockImplementation(async (f: File) => {
      if (f.name.endsWith(".heic")) {
        const big = new File([new Uint8Array([1])], "huge.jpg", { type: "image/jpeg" });
        Object.defineProperty(big, "size", { value: 11 * 1024 * 1024 });
        return big;
      }
      return f;
    });

    render(
      <PhotoBatchImport
        token="token"
        folderFiles={[]}
        targetSheet={targetSheet}
        tabName="Manga"
        driveFolderId="folder-1"
        onAuthExpired={vi.fn()}
        onInserted={onInserted}
      />
    );

    const dropzone = screen
      .getByText(/Sube o haz fotos de tu lote aquí/i)
      .closest("div")!;
    fireEvent.dragOver(dropzone);
    fireEvent.dragLeave(dropzone);
    fireEvent.drop(dropzone, {
      dataTransfer: {
        files: [
          new File([new Uint8Array([1])], "blank.jpg", { type: "image/jpeg" }),
          new File([new Uint8Array([2])], "naruto.jpg", { type: "image/jpeg" }),
          new File([new Uint8Array([3])], "onepiece.jpg", { type: "image/jpeg" }),
          new File([new Uint8Array([4])], "huge.heic", { type: "image/heic" }),
        ],
      },
    });

    expect(
      await screen.findByText(/Insertados: 1 · No insertados: 3/i)
    ).toBeInTheDocument();
    expect(addSheetTab).toHaveBeenCalledWith("token", "sheet-1", "Manga");
    expect(uploadPhotoToDrive).toHaveBeenCalled();
    expect(appendSheetRow).toHaveBeenCalledWith(
      "token",
      "sheet-1",
      "Manga",
      expect.arrayContaining(["One Piece #1", "'0724382310020", "'=SUM(1,2) Comparable value €12,95"])
    );
    expect(onInserted).toHaveBeenCalledTimes(1);

    // Open and close ImageLightbox from batch item thumbnail
    await user.click(screen.getAllByTitle("Ver foto en grande")[0]);
    expect(screen.getByRole("dialog", { name: "Foto" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Cerrar" }));
  });

  it("calls onAuthExpired when processItem hits WorkspaceAuthError and formats PVP numbers on existing headers", async () => {
    const user = userEvent.setup();
    const onAuthExpired = vi.fn();

    vi.mocked(areDrivePhotosPublic).mockReturnValue(false);
    vi.mocked(getSpreadsheetMetadata).mockResolvedValue({
      spreadsheetId: "sheet-1",
      title: "Cómics",
      spreadsheetUrl: "",
      sheets: [{ sheetId: 1, title: "DC" }],
    });
    vi.mocked(readSheetRow).mockResolvedValue(["Nombre", "PVP", "Fecha"]);
    vi.mocked(readProductPhoto)
      .mockResolvedValueOnce({
        title: "Flash #1",
        query: "Flash",
        extraQueries: [],
        barcodes: [],
        ocrText: "Comparable value €19,99",
        details: "",
      })
      .mockRejectedValueOnce(new Error("Foto corrupta"))
      .mockRejectedValueOnce(new WorkspaceAuthError("expired"));
    vi.mocked(checkPhotoOwnership).mockResolvedValueOnce({
      status: "not_owned",
      detectedName: "Flash #1",
      detectedDetails: "",
      explanation: "No",
      matches: [],
    });

    const { container } = render(
      <PhotoBatchImport
        token="token"
        folderFiles={[]}
        targetSheet={targetSheet}
        tabName="DC"
        driveFolderId="folder-1"
        onAuthExpired={onAuthExpired}
        onInserted={vi.fn()}
      />
    );

    await user.upload(container.querySelector('input[type="file"]')!, [
      new File([new Uint8Array([1])], "flash.jpg", { type: "image/jpeg" }),
      new File([new Uint8Array([2])], "corrupt.jpg", { type: "image/jpeg" }),
      new File([new Uint8Array([3])], "auth.jpg", { type: "image/jpeg" }),
    ]);
    await waitFor(() => expect(onAuthExpired).toHaveBeenCalledTimes(1));
    expect(setCellNumberFormat).toHaveBeenCalledWith("token", "sheet-1", 1, 5, 1);
  });
});

describe("AddToSheetModal, AdminPage, FolderPickerModal, ImageLightbox & RowNavArrows deep coverage", () => {
  beforeEach(() => {
    vi.mocked(areDrivePhotosPublic).mockReturnValue(false);
    vi.mocked(ensureFotosSubfolder).mockResolvedValue({
      id: "fotos-1",
      name: "Fotos",
      url: "",
    });
    vi.mocked(uploadPhotoToDrive).mockResolvedValue({
      fileId: "up-9",
      directImageUrl: "https://lh3.googleusercontent.com/d/up-9",
      viewUrl: "https://drive.google.com/file/d/up-9/view",
    });
  });

  it("AddToSheetModal restores last target, uploads draft photo, handles errors, Escape, and forwards onSaved", async () => {
    const user = userEvent.setup();
    const onSaved = vi.fn();
    const onClose = vi.fn();
    const onAuthExpired = vi.fn();

    localStorage.setItem(
      "mrsheets:addTarget",
      JSON.stringify({ fileId: "sheet-2", tab: "Manga" })
    );

    vi.mocked(getSpreadsheetMetadata)
      .mockRejectedValueOnce(new WorkspaceAuthError("expired"))
      .mockResolvedValue({
        spreadsheetId: "sheet-2",
        title: "Libros",
        spreadsheetUrl: "",
        sheets: [{ sheetId: 1, title: "Manga" }],
      });

    const files = [
      { id: "sheet-1", name: "Cómics", webViewLink: "" },
      { id: "sheet-2", name: "Libros", webViewLink: "" },
    ];
    const draft = {
      title: "Berserk #1",
      ocrText: "Berserk Kentaro Miura",
      barcodes: [{ code: "ABC-128", format: "CODE_128", kind: "other" as const }],
      photo: new File([new Uint8Array([1, 2])], "berserk.jpg", { type: "image/jpeg" }),
      objeto: "Manga",
      color: "Negro",
    };

    const { rerender } = render(
      <AddToSheetModal
        token="token"
        folderFiles={files}
        driveFolderId="folder-1"
        draft={draft}
        onAuthExpired={onAuthExpired}
        onClose={onClose}
        onSaved={onSaved}
      />
    );
    await waitFor(() => expect(onAuthExpired).toHaveBeenCalledTimes(1));

    rerender(
      <AddToSheetModal
        token="token-2"
        folderFiles={files}
        driveFolderId="folder-1"
        draft={draft}
        onAuthExpired={onAuthExpired}
        onClose={onClose}
        onSaved={onSaved}
      />
    );

    await waitFor(() => {
      expect(screen.getByLabelText("Pestaña")).toHaveValue("Manga");
    });

    // Error reading row 1
    vi.mocked(readSheetRow).mockRejectedValueOnce(new Error("Error leyendo cabeceras"));
    await user.click(screen.getByRole("button", { name: "Continuar" }));
    expect(await screen.findByText("Error leyendo cabeceras")).toBeInTheDocument();

    // Escape closes modal before editor opens
    fireEvent.keyDown(document, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);

    // Succeeds, uploads photo (private viewUrl), opens RowEditorModal, and saves
    vi.mocked(readSheetRow).mockResolvedValueOnce(["Nombre", "Vista Previa", "  "]);
    await user.click(screen.getByRole("button", { name: "Continuar" }));

    expect(
      await screen.findByText(
        "EditorValues:Berserk #1|https://drive.google.com/file/d/up-9/view"
      )
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "SaveFromEditor" }));
    expect(onSaved).toHaveBeenCalledWith({ file: "Libros", tab: "Manga" });
  });

  it("AdminPage covers loading state, folder selection/__other__/files button, Gemini account connect/status, and search-fields reset", async () => {
    const user = userEvent.setup();
    const onSelectFolder = vi.fn();
    const onChangeFolder = vi.fn();
    const onOpenFiles = vi.fn();

    const { rerender } = render(
      <AdminPage
        key="initial"
        email={null}
        folder={null}
        folderOptions={[]}
        onSelectFolder={onSelectFolder}
        folderLoading={true}
        fileCount={1}
        onUpload={vi.fn()}
        onOpenFiles={onOpenFiles}
        onChangeFolder={onChangeFolder}
        onLogout={vi.fn()}
      />
    );

    expect(screen.getByText("Conectando Google Drive...")).toBeInTheDocument();
    expect(screen.getByText("Cuenta conectada")).toBeInTheDocument();
    expect(screen.getByText("Generative Language API desactivada")).toBeInTheDocument();

    // Connect Gemini account button
    await user.click(screen.getByRole("button", { name: "Conectar mi cuenta" }));
    expect(addGoogleAccountGemini).toHaveBeenCalled();

    // Rerender with custom folder, ready Gemini account in use, and 1 file
    vi.mocked(useGeminiAccountStatus).mockReturnValue({
      ready: true,
      signedIn: true,
      reason: null,
    });
    vi.mocked(getSelectedAiProvider).mockReturnValue("google-account");

    const defaultOpt = { id: "def-1", name: "MrSheetsCollector", url: "" };
    const subOpt = { id: "sub-1", name: "Subcarpeta", url: "" };
    const customFolder = { id: "ext-1", name: "Externa", url: "" };

    rerender(
      <AdminPage
        key="connected"
        email="user@example.com"
        folder={customFolder}
        folderOptions={[defaultOpt, subOpt]}
        onSelectFolder={onSelectFolder}
        folderLoading={false}
        fileCount={1}
        onUpload={vi.fn()}
        onOpenFiles={onOpenFiles}
        onChangeFolder={onChangeFolder}
        onLogout={vi.fn()}
      />
    );

    expect(screen.getByText("En uso")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "1 archivo" }));
    expect(onOpenFiles).toHaveBeenCalledTimes(1);

    const folderSelect = screen.getByLabelText("Carpeta de los Sheets");
    await user.selectOptions(folderSelect, "def-1");
    expect(onSelectFolder).toHaveBeenCalledWith(defaultOpt, true);

    await user.selectOptions(folderSelect, "sub-1");
    expect(onSelectFolder).toHaveBeenCalledWith(subOpt, false);

    await user.selectOptions(folderSelect, "__other__");
    expect(onChangeFolder).toHaveBeenCalledTimes(1);

    // Search fields custom text reveals "Todas las columnas" reset button
    const searchTextarea = screen.getByLabelText(/Columnas en las que busca/i);
    await user.type(searchTextarea, "Nombre, ISBN");
    const resetBtn = await screen.findByRole("button", { name: "Todas las columnas" });
    await user.click(resetBtn);
    expect(screen.queryByRole("button", { name: "Todas las columnas" })).not.toBeInTheDocument();
  });

  it("FolderPickerModal handles debounced search, breadcrumbs, cancel new folder, and create/list errors", async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    const onAuthExpired = vi.fn();

    const collector = { id: "col-1", name: "MrSheetsCollector", url: "" };
    const foundFolder = { id: "f-search", name: "Buscada", url: "" };

    vi.mocked(getDefaultCollectorFolder).mockResolvedValue(collector);
    vi.mocked(listDriveFolders).mockImplementation(async (_t, _parent, q) => {
      if (q === "nada") return [];
      if (q === "Busc") return [foundFolder];
      return [];
    });

    render(
      <FolderPickerModal
        token="token"
        current={collector}
        isCustom={false}
        onChoose={vi.fn()}
        onUseDefault={vi.fn()}
        onClose={onClose}
        onAuthExpired={onAuthExpired}
      />
    );

    expect(await screen.findByRole("button", { name: "Es la carpeta actual" })).toBeDisabled();

    // Open new folder form, press Escape in input to cancel, re-open and test create error
    await user.click(screen.getByRole("button", { name: "Nueva carpeta aquí" }));
    const nameInput = screen.getByRole("textbox", { name: "Nombre de la carpeta" });
    fireEvent.keyDown(nameInput, { key: "Escape" });
    expect(screen.queryByRole("textbox", { name: "Nombre de la carpeta" })).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Nueva carpeta aquí" }));
    await user.type(screen.getByRole("textbox", { name: "Nombre de la carpeta" }), "Fallo");
    vi.mocked(createDriveFolder).mockRejectedValueOnce(new WorkspaceAuthError("expired"));
    await user.click(screen.getByRole("button", { name: "Crear" }));
    await waitFor(() => expect(onAuthExpired).toHaveBeenCalledTimes(1));

    vi.mocked(createDriveFolder).mockRejectedValueOnce(new Error("Sin espacio en Drive"));
    await user.click(screen.getByRole("button", { name: "Crear" }));
    expect(await screen.findByText("Sin espacio en Drive")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Cancelar" }));

    // Breadcrumb back to root ("Mi unidad")
    await user.click(screen.getByRole("button", { name: /Mi unidad/i }));
    expect(
      screen.getByRole("button", { name: "Entra en una carpeta para elegirla" })
    ).toBeDisabled();

    // Search with no matches, then search with match and open it
    const searchInput = screen.getByRole("searchbox", { name: "Buscar carpeta por nombre..." });
    await user.type(searchInput, "nada");
    expect(
      await screen.findByText("Ninguna carpeta coincide con «nada».")
    ).toBeInTheDocument();

    await user.clear(searchInput);
    await user.type(searchInput, "Busc");
    const foundBtn = await screen.findByRole("button", { name: "Buscada" });
    await user.click(foundBtn);
    expect(await screen.findByRole("button", { name: "Usar «Buscada»" })).toBeEnabled();

    // listDriveFolders error and WorkspaceAuthError
    vi.mocked(listDriveFolders).mockRejectedValueOnce(new Error("Drive fuera de servicio"));
    await user.type(searchInput, "z");
    expect(await screen.findByText("Drive fuera de servicio")).toBeInTheDocument();

    vi.mocked(listDriveFolders).mockRejectedValueOnce(new WorkspaceAuthError("expired"));
    await user.type(searchInput, "x");
    await waitFor(() => expect(onAuthExpired).toHaveBeenCalledTimes(2));

    fireEvent.keyDown(document, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("ImageLightbox & RowNavArrows cover load transition, button clicks, and modifier-key guards", async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    const onPrev = vi.fn();
    const onNext = vi.fn();

    render(
      <div>
        <RowNavArrows onPrev={onPrev} onNext={onNext} />
        <ImageLightbox
          src="https://example.com/photo.jpg"
          href="https://example.com/full.jpg"
          onClose={onClose}
        />
      </div>
    );

    // Modifier keys do not trigger RowNavArrows
    fireEvent.keyDown(document, { key: "ArrowLeft", ctrlKey: true });
    fireEvent.keyDown(document, { key: "ArrowRight", metaKey: true });
    expect(onPrev).not.toHaveBeenCalled();
    expect(onNext).not.toHaveBeenCalled();

    fireEvent.keyDown(document, { key: "ArrowRight" });
    expect(onNext).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole("button", { name: "Fila anterior" }));
    expect(onPrev).toHaveBeenCalledTimes(1);

    // Image onLoad switches opacity-100; clicking link does not close; Close button closes
    const img = document.querySelector("img")!;
    fireEvent.load(img);
    expect(img.className).toContain("opacity-100");

    fireEvent.click(screen.getByRole("link", { name: /Abrir original/i }));
    expect(onClose).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Cerrar" }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
