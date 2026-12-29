import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../src/lib/workspaceApi", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/lib/workspaceApi")>();
  return {
    ...actual,
    appendSheetRow: vi.fn(),
    areDrivePhotosPublic: vi.fn(),
    ensureFotosSubfolder: vi.fn(),
    readSheetRow: vi.fn(),
    savePhotoToRow: vi.fn(),
    updateSheetRowCells: vi.fn(),
    uploadPhotoToDrive: vi.fn(),
  };
});

vi.mock("../../src/lib/offline", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/lib/offline")>();
  return {
    ...actual,
    useOnline: vi.fn(),
  };
});

vi.mock("../../src/lib/pendingWrites", () => ({
  usePendingWritesCount: vi.fn(),
}));

vi.mock("../../src/lib/aiProvider", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/lib/aiProvider")>();
  return {
    ...actual,
    aiFetch: vi.fn(),
    useAiEnabled: vi.fn(),
  };
});

vi.mock("../../src/lib/suppliers", () => ({
  useSuppliers: vi.fn(),
}));

vi.mock("../../src/lib/ocr", () => ({
  readTextFromImage: vi.fn(),
}));

vi.mock("../../src/lib/heic", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/lib/heic")>();
  return {
    ...actual,
    toUsableImage: vi.fn(async (file: File) => file),
  };
});

vi.mock("../../src/components/AiSuggestButton", () => ({
  default: ({
    target,
    disabled,
    getInput,
    onResult,
  }: {
    target: string;
    disabled?: boolean;
    getInput: () => Promise<unknown>;
    onResult: (text: string) => void;
  }) => (
    <button
      type="button"
      disabled={disabled}
      aria-label={`mock-suggest-${target}`}
      onClick={async () => {
        await getInput();
        onResult(`Sugerido ${target}`);
      }}
    >
      Suggest {target}
    </button>
  ),
}));

import RowEditorModal from "../../src/components/RowEditorModal";
import { aiFetch, useAiEnabled } from "../../src/lib/aiProvider";
import { readTextFromImage } from "../../src/lib/ocr";
import { OFFLINE_TOKEN, useOnline } from "../../src/lib/offline";
import { usePendingWritesCount } from "../../src/lib/pendingWrites";
import { useSuppliers } from "../../src/lib/suppliers";
import {
  appendSheetRow,
  areDrivePhotosPublic,
  ensureFotosSubfolder,
  readSheetRow,
  savePhotoToRow,
  updateSheetRowCells,
  uploadPhotoToDrive,
  WorkspaceAuthError,
} from "../../src/lib/workspaceApi";

describe("RowEditorModal deep coverage", () => {
  beforeEach(() => {
    vi.mocked(useOnline).mockReturnValue(true);
    vi.mocked(usePendingWritesCount).mockReturnValue(0);
    vi.mocked(useAiEnabled).mockReturnValue(true);
    vi.mocked(useSuppliers).mockReturnValue([]);
    vi.mocked(areDrivePhotosPublic).mockReturnValue(true);
    vi.mocked(ensureFotosSubfolder).mockResolvedValue({
      id: "fotos-id",
      name: "Fotos",
      url: "https://drive.google.com/drive/folders/fotos-id",
    });
    vi.mocked(uploadPhotoToDrive).mockResolvedValue({
      fileId: "up-1",
      directImageUrl: "https://lh3.googleusercontent.com/d/up-1",
      viewUrl: "https://drive.google.com/file/d/up-1/view",
    });
    vi.mocked(savePhotoToRow).mockResolvedValue("=IMAGE(\"https://lh3.googleusercontent.com/d/up-1\")");
    vi.mocked(readSheetRow).mockResolvedValue(["Batman", "#1", "", "", ""]);
    vi.mocked(updateSheetRowCells).mockResolvedValue(undefined);
    vi.mocked(appendSheetRow).mockResolvedValue(10);
    vi.mocked(readTextFromImage).mockResolvedValue({
      query: "Batman",
      otherLines: ["DC Comics"],
      text: "Batman\nDC Comics",
      barcodes: [],
    });
  });

  it("uploads a device photo (public & private links), rejects non-images, opens lightbox, and revokes preview on unmount", async () => {
    const user = userEvent.setup({ applyAccept: false });
    const { unmount } = render(
      <RowEditorModal
        token="token"
        spreadsheetId="sheet-1"
        tabTitle="DC"
        headers={["Nombre", "Número", "Foto URL", "Vista Previa", "OCR"]}
        rowNumber={null}
        displayedRow={[]}
        initialValues={["Batman", "1", "", "", ""]}
        driveFolderId="folder-1"
        onSaved={vi.fn()}
        onClose={vi.fn()}
        onAuthExpired={vi.fn()}
      />
    );

    // Rejects non-image (.svg) via hidden file input after clicking "Subir foto"
    const uploadBtn = screen.getByRole("button", { name: "Subir foto" });
    await user.click(uploadBtn);

    const fileInputs = document.querySelectorAll<HTMLInputElement>('input[type="file"]');
    const photoInput = fileInputs[1]!;

    await user.upload(
      photoInput,
      new File(["<svg></svg>"], "vector.svg", { type: "image/svg+xml" })
    );
    expect(await screen.findByText("Ese archivo no es una imagen.")).toBeInTheDocument();

    // Public photo upload builds =IMAGE(...) formula
    await user.click(uploadBtn);
    await user.upload(
      photoInput,
      new File([new Uint8Array([1, 2, 3])], "cover.png", { type: "image/png" })
    );

    await waitFor(() => {
      expect(ensureFotosSubfolder).toHaveBeenCalledWith("token", "folder-1");
      expect(uploadPhotoToDrive).toHaveBeenCalled();
    });
    expect(screen.getByLabelText(/Vista Previa/)).toHaveValue(
      '=IMAGE("https://lh3.googleusercontent.com/d/up-1")'
    );

    // Open and close ImageLightbox from preview thumbnail
    await user.click(screen.getByTitle("Ver foto en grande"));
    const lightbox = screen.getByRole("dialog", { name: "Foto" });
    expect(lightbox).toBeInTheDocument();
    await user.click(within(lightbox).getByRole("button", { name: "Cerrar" }));
    expect(screen.queryByRole("dialog", { name: "Foto" })).not.toBeInTheDocument();

    // Reading OCR right after upload reuses lastPhotoFile without fetching
    await user.click(screen.getByRole("button", { name: "Leer texto de la foto" }));
    await waitFor(() => {
      expect(screen.getByLabelText(/OCR/)).toHaveValue("Batman\nDC Comics");
    });

    // Upload private photo (areDrivePhotosPublic = false) uses viewUrl
    vi.mocked(areDrivePhotosPublic).mockReturnValueOnce(false);
    await user.click(uploadBtn);
    await user.upload(
      photoInput,
      new File([new Uint8Array([4, 5, 6])], "back.jpg", { type: "image/jpeg" })
    );
    await waitFor(() => {
      expect(screen.getByLabelText(/Vista Previa/)).toHaveValue(
        "https://drive.google.com/file/d/up-1/view"
      );
    });

    unmount();
    expect(URL.revokeObjectURL).toHaveBeenCalled();
  });

  it("queues photo upload when offline for an existing row and handles photo upload errors & auth expiry", async () => {
    const user = userEvent.setup();
    const onAuthExpired = vi.fn();
    vi.mocked(useOnline).mockReturnValue(false);
    vi.mocked(readSheetRow).mockResolvedValueOnce(["Batman", ""]);

    render(
      <RowEditorModal
        token={OFFLINE_TOKEN}
        spreadsheetId="sheet-1"
        tabTitle="DC"
        headers={["Nombre", "Vista Previa"]}
        rowNumber={3}
        displayedRow={["Batman", ""]}
        driveFolderId="folder-1"
        onSaved={vi.fn()}
        onClose={vi.fn()}
        onAuthExpired={onAuthExpired}
      />
    );

    expect(
      await screen.findByText(/Sin conexión: los cambios se guardan en este equipo/i)
    ).toBeInTheDocument();

    const uploadBtn = screen.getByRole("button", { name: "Subir foto" });
    await user.click(uploadBtn);
    const photoInput = document.querySelectorAll<HTMLInputElement>('input[type="file"]')[1]!;
    await user.upload(
      photoInput,
      new File([new Uint8Array([9, 9])], "offline.jpg", { type: "image/jpeg" })
    );

    await waitFor(() => {
      expect(savePhotoToRow).toHaveBeenCalledWith(
        OFFLINE_TOKEN,
        "folder-1",
        "sheet-1",
        "DC",
        3,
        1,
        expect.any(File)
      );
    });
    expect(
      await screen.findByText("La foto se subirá a Drive cuando vuelva internet.")
    ).toBeInTheDocument();

    // WorkspaceAuthError on photo save calls onAuthExpired
    vi.mocked(savePhotoToRow).mockRejectedValueOnce(new WorkspaceAuthError("expired"));
    await user.click(uploadBtn);
    await user.upload(
      photoInput,
      new File([new Uint8Array([8])], "expired.jpg", { type: "image/jpeg" })
    );
    await waitFor(() => expect(onAuthExpired).toHaveBeenCalledTimes(1));

    // Generic Error on photo save displays searchError
    vi.mocked(savePhotoToRow).mockRejectedValueOnce(new Error("Fallo local"));
    await user.click(uploadBtn);
    await user.upload(
      photoInput,
      new File([new Uint8Array([7])], "fail.jpg", { type: "image/jpeg" })
    );
    expect(await screen.findByText("Fallo local")).toBeInTheDocument();
  });

  it("copies Foto URL to Drive and searches product image URL with AI (success, empty, error)", async () => {
    const user = userEvent.setup();
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    render(
      <RowEditorModal
        token="token"
        spreadsheetId="sheet-1"
        tabTitle="DC"
        headers={["Código", "Foto URL", "Vista Previa"]}
        rowNumber={null}
        displayedRow={[]}
        initialValues={["BAT-01", "", ""]}
        collectionName="Cómics DC"
        driveFolderId="folder-1"
        onSaved={vi.fn()}
        onClose={vi.fn()}
        onAuthExpired={vi.fn()}
      />
    );

    // Header without NAME_HEADER renders title directly and uses firstText ("BAT-01") as imageQuery
    const aiSearchBtn = screen.getByRole("button", { name: "Buscar URL con IA" });

    // 1. AI search returns null sourceUrl
    vi.mocked(aiFetch).mockResolvedValueOnce({
      ok: true,
      json: async () => ({ sourceUrl: null }),
    } as Response);
    await user.click(aiSearchBtn);
    expect(
      await screen.findByText("No se encontró ninguna imagen para «BAT-01».")
    ).toBeInTheDocument();

    // 2. AI search returns !ok error
    vi.mocked(aiFetch).mockResolvedValueOnce({
      ok: false,
      json: async () => ({ error: "Límite de IA alcanzado" }),
    } as Response);
    await user.click(aiSearchBtn);
    expect(await screen.findByText("Límite de IA alcanzado")).toBeInTheDocument();

    // 3. AI search succeeds and populates Foto URL
    vi.mocked(aiFetch).mockResolvedValueOnce({
      ok: true,
      json: async () => ({ sourceUrl: "https://example.com/bat01.jpg" }),
    } as Response);
    await user.click(aiSearchBtn);
    await waitFor(() => {
      expect(screen.getByLabelText(/Foto URL/)).toHaveValue("https://example.com/bat01.jpg");
    });

    // 4. Copy URL to Drive fails when fetch-image-url returns error
    fetchMock.mockResolvedValueOnce({
      ok: false,
      json: async () => ({ error: "Enlace roto" }),
    });
    const copyBtn = screen.getByRole("button", { name: "Copiar URL a Drive" });
    await user.click(copyBtn);
    expect(await screen.findByText("Enlace roto")).toBeInTheDocument();

    // 5. Copy URL to Drive succeeds and updates Vista Previa
    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        imageBase64: btoa("fake-jpeg-bytes"),
        mimeType: "image/jpeg",
      }),
    });
    await user.click(copyBtn);
    await waitFor(() => {
      expect(uploadPhotoToDrive).toHaveBeenCalled();
      expect(screen.getByLabelText(/Vista Previa/)).toHaveValue(
        '=IMAGE("https://lh3.googleusercontent.com/d/up-1")'
      );
    });
  });

  it("reads OCR from row photo URL (via server, Drive media fallback, 401 expiry, download failure) and from picked file", async () => {
    const user = userEvent.setup();
    const onAuthExpired = vi.fn();
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    vi.mocked(readSheetRow).mockResolvedValueOnce([
      "Spider-Man",
      '=IMAGE("https://drive.google.com/file/d/drv-99/view")',
      "",
    ]);

    render(
      <RowEditorModal
        token="token"
        spreadsheetId="sheet-1"
        tabTitle="Marvel"
        headers={["Nombre", "Vista Previa", "OCR"]}
        rowNumber={4}
        displayedRow={[
          "Spider-Man",
          '=IMAGE("https://drive.google.com/file/d/drv-99/view")',
          "",
        ]}
        onSaved={vi.fn()}
        onClose={vi.fn()}
        onAuthExpired={onAuthExpired}
      />
    );

    const ocrBtn = await screen.findByRole("button", { name: "Leer texto de la foto" });

    // 1. Server /api/fetch-image-url succeeds; OCR returns empty text -> shows warning
    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ imageBase64: btoa("img"), mimeType: "image/png" }),
    });
    vi.mocked(readTextFromImage).mockImplementationOnce(async (_file, onProgress) => {
      onProgress?.(45, "reading");
      return { query: "", otherLines: [], text: "   ", barcodes: [] };
    });
    await user.click(ocrBtn);
    expect(
      await screen.findByText("No se ha leído ningún texto en la foto.")
    ).toBeInTheDocument();

    // 2. Server fails -> falls back to Google Drive alt=media (200 blob) -> OCR throws Error
    fetchMock
      .mockRejectedValueOnce(new Error("network"))
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        blob: async () => new Blob(["png"], { type: "image/png" }),
      });
    vi.mocked(readTextFromImage).mockRejectedValueOnce(new Error("Motor OCR caído"));
    await user.click(ocrBtn);
    expect(await screen.findByText("Motor OCR caído")).toBeInTheDocument();

    // 3. Server fails -> Drive returns 401 -> calls onAuthExpired and opens OCR file picker
    fetchMock
      .mockRejectedValueOnce(new Error("network"))
      .mockResolvedValueOnce({
        ok: false,
        status: 401,
      });
    await user.click(ocrBtn);
    await waitFor(() => expect(onAuthExpired).toHaveBeenCalledTimes(1));

    // Upload directly into OCR hidden input
    const ocrInput = document.querySelectorAll<HTMLInputElement>('input[type="file"]')[0]!;
    vi.mocked(readTextFromImage).mockResolvedValueOnce({
      query: "Marvel",
      otherLines: ["1962"],
      text: "Amazing Fantasy #15",
      barcodes: [],
    });
    await user.upload(
      ocrInput,
      new File([new Uint8Array([1, 2])], "ocr.png", { type: "image/png" })
    );
    await waitFor(() => {
      expect(screen.getByLabelText(/OCR/)).toHaveValue("Amazing Fantasy #15");
    });

    // 4. Both server and Drive fail (500) -> sets download error
    fetchMock
      .mockResolvedValueOnce({ ok: false, json: async () => ({}) })
      .mockResolvedValueOnce({ ok: false, status: 500 });
    await user.click(ocrBtn);
    expect(
      await screen.findByText("No se pudo descargar la foto de la fila.")
    ).toBeInTheDocument();
  });

  it("supports supplier select with custom legacy supplier, AI suggest buttons, long new columns, existing-row save, pending writes, Escape & backdrop close", async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    const onSaved = vi.fn();
    const onAuthExpired = vi.fn();

    vi.mocked(useSuppliers).mockReturnValue(["Norma Comics", "Akira"]);
    vi.mocked(usePendingWritesCount).mockReturnValue(2);
    vi.mocked(readSheetRow).mockResolvedValueOnce([
      "Watchmen",
      "Tienda Antigua",
      "Edición absoluta con sobrecubierta y extras exclusivos de colección muy larga",
      "Valor sin cabecera",
    ]);

    const { container } = render(
      <RowEditorModal
        token="token"
        spreadsheetId="sheet-1"
        tabTitle="DC"
        headers={["Nombre", "Proveedor", "Descripción", ""]}
        rowNumber={7}
        displayedRow={["Watchmen", "Tienda Antigua", "Desc", "Val"]}
        onSaved={onSaved}
        onClose={onClose}
        onAuthExpired={onAuthExpired}
      />
    );

    // Wait for row load: legacy supplier "Tienda Antigua" is preserved alongside configured suppliers
    const supplierSelect = await screen.findByLabelText(/Proveedor/);
    expect(supplierSelect).toHaveValue("Tienda Antigua");
    await user.selectOptions(supplierSelect, "Norma Comics");
    expect(supplierSelect).toHaveValue("Norma Comics");

    // Empty header falls back to "Columna 4"
    expect(screen.getByLabelText(/Columna 4/)).toHaveValue("Valor sin cabecera");

    // Header name textarea onInput auto-resizes height
    const nameTextarea = screen.getByLabelText("Nombre");
    fireEvent.input(nameTextarea, { target: { value: "Watchmen Edición Especial" } });

    // Trigger AI suggest buttons on header name and body description (exercises suggestInput)
    await user.click(screen.getByRole("button", { name: "mock-suggest-name" }));
    expect(screen.getByLabelText("Nombre")).toHaveValue("Sugerido name");

    await user.click(screen.getByRole("button", { name: "mock-suggest-description" }));
    expect(screen.getByLabelText(/Descripción/)).toHaveValue("Sugerido description");

    // Add new column with > 60 chars so it switches to a textarea
    await user.click(screen.getByRole("button", { name: "Añadir columna" }));
    await user.type(
      screen.getByRole("textbox", { name: "Nombre de la nueva columna" }),
      "Notas largas"
    );
    const newColValue = screen.getByRole("textbox", {
      name: "Valor en esta fila (opcional)",
    });
    const longNote = "Texto muy largo de prueba para superar los sesenta caracteres y renderizar textarea";
    fireEvent.change(newColValue, { target: { value: longNote } });
    expect(
      screen.getByRole("textbox", { name: "Valor en esta fila (opcional)" }).tagName
    ).toBe("TEXTAREA");

    // Save existing row: WorkspaceAuthError first calls onAuthExpired
    vi.mocked(updateSheetRowCells).mockRejectedValueOnce(new WorkspaceAuthError("expired"));
    await user.click(screen.getByRole("button", { name: /Guardar en Google Sheets/ }));
    await waitFor(() => expect(onAuthExpired).toHaveBeenCalledTimes(1));

    // Save existing row succeeds: writes header row 1 + row 7 and shows offline-queued saved message
    await user.click(screen.getByRole("button", { name: /Guardar en Google Sheets/ }));
    await waitFor(() => {
      expect(updateSheetRowCells).toHaveBeenCalledWith("token", "sheet-1", "DC", 1, {
        4: "Notas largas",
      });
      expect(updateSheetRowCells).toHaveBeenCalledWith(
        "token",
        "sheet-1",
        "DC",
        7,
        expect.objectContaining({
          0: "Sugerido name",
          1: "Norma Comics",
          2: "Sugerido description",
          4: longNote,
        })
      );
    });
    expect(onSaved).toHaveBeenCalledTimes(1);
    expect(
      screen.getByText("Guardado en este equipo: se enviará al Sheet cuando vuelva internet.")
    ).toBeInTheDocument();

    // Escape key and backdrop click trigger onClose
    fireEvent.keyDown(document, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);

    fireEvent.click(container.firstElementChild!);
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it("handles readSheetRow WorkspaceAuthError and generic errors", async () => {
    const onAuthExpired = vi.fn();
    vi.mocked(readSheetRow).mockRejectedValueOnce(new WorkspaceAuthError("expired"));

    const { rerender } = render(
      <RowEditorModal
        token="token"
        spreadsheetId="sheet-1"
        tabTitle="DC"
        headers={["Nombre"]}
        rowNumber={2}
        displayedRow={["Batman"]}
        onSaved={vi.fn()}
        onClose={vi.fn()}
        onAuthExpired={onAuthExpired}
      />
    );
    await waitFor(() => expect(onAuthExpired).toHaveBeenCalledTimes(1));

    vi.mocked(readSheetRow).mockRejectedValueOnce("non-error failure");
    rerender(
      <RowEditorModal
        key="row-3"
        token="token"
        spreadsheetId="sheet-1"
        tabTitle="DC"
        headers={["Nombre", "Portada"]}
        rowNumber={3}
        displayedRow={["Superman", "https://example.com/supes.jpg"]}
        onSaved={vi.fn()}
        onClose={vi.fn()}
        onAuthExpired={onAuthExpired}
      />
    );
    expect(await screen.findByText("No se pudo leer la fila 3")).toBeInTheDocument();

    // Plain URL photo column renders preview and opens lightbox with cellLink
    await userEvent.setup().click(screen.getByTitle("Ver foto en grande"));
    expect(screen.getByRole("dialog", { name: "Foto" })).toBeInTheDocument();
  });
});
