import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../src/lib/aiProvider", () => ({
  aiFetch: vi.fn(),
}));

vi.mock("../../src/lib/ocr", () => ({
  readTextFromImage: vi.fn(),
}));

vi.mock("../../src/lib/suppliers", () => ({
  findSupplier: vi.fn(),
  getSuppliers: vi.fn(),
}));

vi.mock("../../src/lib/browserBarcodes", () => ({
  readBarcodesInBrowser: vi.fn().mockResolvedValue([]),
}));

import {
  alwaysLocal,
  canSuggestLocally,
  isBarcodeTarget,
  isValidEan13,
  suggestLocally,
  suggestTargetFor,
  suggestWithAi,
} from "../../src/lib/aiSuggest";
import { aiFetch } from "../../src/lib/aiProvider";
import { readTextFromImage } from "../../src/lib/ocr";
import { findSupplier, getSuppliers } from "../../src/lib/suppliers";
import { readBarcodesInBrowser } from "../../src/lib/browserBarcodes";

describe("AI suggestion flows", () => {
  beforeEach(() => {
    vi.mocked(aiFetch).mockReset();
    vi.mocked(readTextFromImage).mockReset().mockResolvedValue({
      query: "",
      otherLines: [],
      text: "",
      barcodes: [],
    });
    vi.mocked(findSupplier).mockReset().mockImplementation((text, suppliers) =>
      (suppliers ?? []).find((supplier) =>
        text.toLowerCase().includes(supplier.toLowerCase())
      ) ?? null
    );
    vi.mocked(getSuppliers).mockReset().mockReturnValue([]);
    vi.mocked(readBarcodesInBrowser).mockReset().mockResolvedValue([]);
  });

  it("maps supported headers and identifies local-only suggestions", () => {
    expect(suggestTargetFor("Nombre del artículo")).toBe("name");
    expect(suggestTargetFor("Descripción")).toBe("description");
    expect(suggestTargetFor("Tipo de objeto")).toBe("objeto");
    expect(suggestTargetFor("Colour")).toBe("color");
    expect(suggestTargetFor("Vendor")).toBe("proveedor");
    expect(suggestTargetFor("GTIN-13")).toBe("ean13");
    expect(suggestTargetFor("Código 128")).toBe("code128");
    expect(suggestTargetFor("Año")).toBeNull();
    expect(alwaysLocal("proveedor")).toBe(true);
    expect(alwaysLocal("name")).toBe(false);
    expect(canSuggestLocally("description")).toBe(true);
  });

  it("validates EAN-13 values and distinguishes barcode targets", () => {
    expect(isBarcodeTarget("ean13")).toBe(true);
    expect(isBarcodeTarget("code128")).toBe(true);
    expect(isBarcodeTarget("name")).toBe(false);
    expect(isValidEan13("4006381333931")).toBe(true);
    expect(isValidEan13("4006381333932")).toBe(false);
    expect(isValidEan13("400638133393")).toBe(false);
  });

  it("uses row fields to compose descriptions and rejects empty rows", async () => {
    const description = await suggestLocally("description", {
      current: "",
      fields: {
        Objeto: "Figura",
        Color: "ROJO",
        Nombre: "Figura Zelda",
        Tamaño: "12 cm",
        Colección: "Nintendo",
        Stock: "2",
        Foto: "https://example.com/image.jpg",
      },
    });
    expect(description).toContain("Figura «Figura Zelda» en color rojo");
    expect(description).toContain("formato 12cm");
    expect(description).toContain("Colección: Nintendo.");
    expect(description).not.toContain("Stock:");
    expect(description).not.toContain("Foto:");

    await expect(
      suggestLocally("description", { current: "", fields: {} })
    ).rejects.toThrow("No hay datos suficientes");
  });

  it("creates a tidy local product name and appends a recognized size", async () => {
    const photo = new File(["photo"], "product.jpg", { type: "image/jpeg" });
    vi.mocked(readTextFromImage).mockResolvedValueOnce({
      query: "HYDRA KISS LIP OIL",
      otherLines: [],
      text: "HYDRA KISS LIP OIL 12 ML",
      barcodes: [],
    });

    await expect(
      suggestLocally("name", { current: "", fields: {}, photo })
    ).resolves.toBe("Hydra Kiss Lip Oil 12ml");
    await expect(
      suggestLocally("name", { current: "", fields: {} })
    ).rejects.toThrow("Hace falta la foto");
  });

  it("finds a configured supplier from row text and handles missing lists", async () => {
    const input = {
      current: "",
      fields: { OCR: "Bought at Acme Comics" },
    };
    await expect(suggestLocally("proveedor", input)).rejects.toThrow("Escribe tus proveedores");

    vi.mocked(getSuppliers).mockReturnValue(["Acme Comics", "Book Shop"]);
    await expect(suggestLocally("proveedor", input)).resolves.toBe("Acme Comics");
    vi.mocked(findSupplier).mockReturnValue(null);
    await expect(suggestLocally("proveedor", input)).rejects.toThrow("Hace falta la foto");
  });

  it("reads suppliers from a photo and reports unmatched photos", async () => {
    const photo = new File(["receipt"], "receipt.jpg", { type: "image/jpeg" });
    vi.mocked(getSuppliers).mockReturnValue(["Acme Comics"]);
    vi.mocked(readTextFromImage).mockResolvedValue({
      query: "",
      otherLines: [],
      text: "ACME COMICS",
      barcodes: [],
    });

    await expect(
      suggestLocally("proveedor", { current: "", fields: {}, photo })
    ).resolves.toBe("Acme Comics");

    vi.mocked(findSupplier).mockReturnValue(null);
    await expect(
      suggestLocally("proveedor", { current: "", fields: {}, photo })
    ).rejects.toThrow("No se ve ningún proveedor");
  });

  it("uses a detected local barcode and falls back to printed EAN digits", async () => {
    const photo = new File(["photo"], "code.jpg", { type: "image/jpeg" });
    vi.mocked(readBarcodesInBrowser).mockResolvedValueOnce([
      { code: "12345", format: "Code-128", kind: "other" },
    ]);
    await expect(
      suggestLocally("code128", { current: "", fields: {}, photo })
    ).resolves.toBe("12345");

    vi.mocked(readBarcodesInBrowser).mockResolvedValueOnce([]);
    vi.mocked(readTextFromImage).mockResolvedValueOnce({
      query: "",
      otherLines: [],
      text: "EAN 4006381333931",
      barcodes: [],
    });
    await expect(
      suggestLocally("ean13", { current: "", fields: {}, photo })
    ).resolves.toBe("4006381333931");

    await expect(
      suggestLocally("code128", { current: "", fields: {} })
    ).rejects.toThrow("Hace falta la foto");
  });

  it("uses AI results, optional photo links, and server errors", async () => {
    vi.mocked(aiFetch).mockResolvedValueOnce({
      ok: true,
      json: async () => ({ name: "Suggested name" }),
    } as Response);
    await expect(
      suggestWithAi("name", {
        current: "Old",
        fields: { Marca: "Acme" },
        photoUrl: "https://example.com/photo.jpg",
      })
    ).resolves.toBe("Suggested name");
    expect(vi.mocked(aiFetch).mock.calls[0][1]?.body).toContain("imageUrl");

    vi.mocked(aiFetch).mockResolvedValueOnce({
      ok: false,
      json: async () => ({ error: "AI unavailable" }),
    } as Response);
    await expect(
      suggestWithAi("description", { current: "", fields: {} })
    ).rejects.toThrow("AI unavailable");
  });

  it("falls back to local EAN reading when the AI returns an invalid code", async () => {
    const photo = new File(["barcode"], "barcode.jpg", { type: "image/jpeg" });
    vi.mocked(aiFetch).mockResolvedValueOnce({
      ok: true,
      json: async () => ({ name: "not-a-valid-code" }),
    } as Response);
    vi.mocked(readTextFromImage).mockResolvedValueOnce({
      query: "",
      otherLines: [],
      text: "4006381333931",
      barcodes: [],
    });

    await expect(
      suggestWithAi("ean13", { current: "", fields: {}, photo })
    ).resolves.toBe("4006381333931");
    expect(vi.mocked(aiFetch).mock.calls[0][1]?.body).not.toContain("imageBase64");
  });

  it("requires a photo for local visual suggestions and rejects empty AI results", async () => {
    await expect(
      suggestLocally("color", { current: "", fields: {} })
    ).rejects.toThrow("Hace falta la foto");

    vi.mocked(aiFetch).mockResolvedValueOnce({
      ok: true,
      json: async () => ({}),
    } as Response);
    await expect(
      suggestWithAi("name", { current: "", fields: {} })
    ).rejects.toThrow("No se pudo proponer el texto con IA");
  });
});
