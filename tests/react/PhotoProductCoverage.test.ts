import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../src/lib/ocr", () => ({
  readTextFromImage: vi.fn(),
}));

import { checkPhotoOwnership, readProductPhoto } from "../../src/lib/photoProduct";
import { readTextFromImage } from "../../src/lib/ocr";
import type { ProductPhotoRead } from "../../src/lib/photoProduct";

describe("photo product flow", () => {
  beforeEach(() => {
    vi.mocked(readTextFromImage).mockReset();
  });

  it("uses a known barcode title and carries OCR lines, progress, and details", async () => {
    const file = new File(["photo"], "cover.jpg", { type: "image/jpeg" });
    const onProgress = vi.fn();
    vi.mocked(readTextFromImage).mockResolvedValue({
      query: "Batman Año Uno",
      otherLines: ["DC Comics", "Año 1"],
      text: "Batman Año Uno\nDC Comics\nAño 1",
      objeto: "Comic",
      color: "negro",
      barcodes: [
        { code: "9780306406157", format: "EAN-13", kind: "isbn", info: { title: "Batman", subtitle: "Year One", source: "test" } },
        { code: "036000291452", format: "UPC", kind: "other" },
      ],
    });

    await expect(readProductPhoto(file, onProgress)).resolves.toMatchObject({
      title: "Batman Year One",
      query: "Batman Year One",
      extraQueries: ["9780306406157", "036000291452", "Batman Año Uno", "DC Comics", "Año 1"],
      details: "DC Comics · Año 1",
      objeto: "Comic",
      color: "negro",
    });
    expect(readTextFromImage).toHaveBeenCalledWith(file, onProgress);
  });

  it("falls back from OCR query to barcode code and handles missing optional OCR fields", async () => {
    vi.mocked(readTextFromImage).mockResolvedValue({
      query: "",
      otherLines: [],
      text: "",
      barcodes: [{ code: "ABC12345", format: "Code 128", kind: "other" }],
    });
    await expect(readProductPhoto(new File(["x"], "x.jpg"))).resolves.toMatchObject({
      title: "",
      query: "ABC12345",
      extraQueries: ["ABC12345"],
      details: "",
      objeto: "",
      color: "",
    });

    vi.mocked(readTextFromImage).mockResolvedValue({
      query: "Zelda",
      otherLines: [],
      text: "Zelda",
    });
    await expect(readProductPhoto(new File(["x"], "x.jpg"))).resolves.toMatchObject({
      title: "Zelda",
      query: "Zelda",
      extraQueries: [],
    });
  });

  it("posts the photo findings and reports both server-provided and fallback errors", async () => {
    const read = {
      title: "Batman",
      query: "Batman",
      extraQueries: ["Batman", ""],
      barcodes: [{ code: "12345678", format: "EAN-8", kind: "ean" }],
      ocrText: "Batman",
      details: "",
    } satisfies ProductPhotoRead;
    const catalog = [{ id: "batman", coleccion: "Comics", fila: 2, resumen: "Name: Batman" }];
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ status: "owned", matches: [] }),
    }));
    await expect(checkPhotoOwnership(read, catalog)).resolves.toMatchObject({ status: "owned" });
    const request = vi.mocked(fetch).mock.calls[0];
    expect(JSON.parse(String(request[1]?.body))).toMatchObject({
      queryText: "Batman",
      extraQueries: ["Batman"],
      barcodes: ["12345678"],
      catalog,
    });

    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({
      ok: false,
      json: async () => ({ error: "Catalog unavailable" }),
    }));
    await expect(checkPhotoOwnership(read, catalog)).rejects.toThrow("Catalog unavailable");
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({
      ok: false,
      json: async () => ({}),
    }));
    await expect(checkPhotoOwnership(read, catalog)).rejects.toThrow("Error comprobando tus colecciones.");
  });
});
