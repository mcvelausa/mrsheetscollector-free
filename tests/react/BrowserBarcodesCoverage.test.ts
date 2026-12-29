import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  prepareZXingModule: vi.fn(),
  readBarcodes: vi.fn(),
}));

vi.mock("zxing-wasm/reader", () => ({
  prepareZXingModule: mocks.prepareZXingModule,
  readBarcodes: mocks.readBarcodes,
}));

async function loadBrowserBarcodes() {
  vi.resetModules();
  return import("../../src/lib/browserBarcodes");
}

describe("browser barcode reader", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.prepareZXingModule.mockResolvedValue(undefined);
  });

  it("maps live UPC, ISBN, ISSN, add-on, and non-numeric codes", async () => {
    const { readBarcodeFromFrame } = await loadBrowserBarcodes();
    const fakeFrame = { width: 1, height: 1, data: new Uint8ClampedArray(4) } as ImageData;
    mocks.readBarcodes
      .mockResolvedValueOnce([{ text: " ", format: "QRCode" }, { text: "9780306406157", format: "EAN-13" }])
      .mockResolvedValueOnce([{ text: "977123456700305", format: "EAN13" }])
      .mockResolvedValueOnce([{ text: "036000291452", format: "UPCA" }])
      .mockResolvedValueOnce([{ text: "ALPHA-42", format: "Code128" }])
      .mockResolvedValueOnce([]);

    await expect(readBarcodeFromFrame(fakeFrame)).resolves.toMatchObject({
      code: "9780306406157",
      kind: "isbn",
    });
    await expect(readBarcodeFromFrame(fakeFrame)).resolves.toMatchObject({
      code: "9771234567003",
      kind: "issn",
      issn: "1234-5679",
      issue: "05",
    });
    await expect(readBarcodeFromFrame(fakeFrame)).resolves.toMatchObject({
      code: "036000291452",
      kind: "ean",
    });
    await expect(readBarcodeFromFrame(fakeFrame)).resolves.toMatchObject({
      code: "ALPHA-42",
      kind: "other",
    });
    await expect(readBarcodeFromFrame(fakeFrame)).resolves.toBeNull();
    expect(mocks.prepareZXingModule).toHaveBeenCalledTimes(1);
    expect(mocks.readBarcodes).toHaveBeenCalledWith(
      fakeFrame,
      expect.objectContaining({ tryHarder: false, maxNumberOfSymbols: 1 })
    );
  });

  it("deduplicates ZXing and printed barcodes and continues after reader errors", async () => {
    const { readBarcodesInBrowser } = await loadBrowserBarcodes();
    mocks.readBarcodes.mockResolvedValueOnce([
      { text: "9780306406157", format: "EAN-13" },
      { text: "9780306406157", format: "EAN-13" },
      { text: "036000291452", format: "UPC-A" },
      { text: "not-a-code", format: "Code128" },
    ]);

    const found = await readBarcodesInBrowser(new Blob(["cover"]), [
      "ISBN 978-0-306-40615-7",
      "UPC 0 36000 29145 2",
    ]);
    expect(found.map((code) => code.code)).toEqual(["9780306406157", "036000291452", "not-a-code"]);

    mocks.readBarcodes.mockRejectedValueOnce(new Error("reader failed"));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await expect(readBarcodesInBrowser(new Blob(["cover"]), ["ISBN 978-0-306-40615-7"])).resolves.toMatchObject([
      { code: "9780306406157", kind: "isbn" },
    ]);
    expect(warn).toHaveBeenCalledOnce();
    warn.mockRestore();
  });

  it("warms the WebAssembly reader and resets preparation after a warm-up failure", async () => {
    const { warmUpBrowserBarcodes } = await loadBrowserBarcodes();
    mocks.prepareZXingModule
      .mockRejectedValueOnce(new Error("wasm unavailable"))
      .mockResolvedValueOnce(undefined);
    warmUpBrowserBarcodes();
    await vi.waitFor(() => expect(mocks.prepareZXingModule).toHaveBeenCalledOnce());
    await Promise.resolve();
    warmUpBrowserBarcodes();
    await vi.waitFor(() => expect(mocks.prepareZXingModule).toHaveBeenCalledTimes(2));
    const options = mocks.prepareZXingModule.mock.calls[0]?.[0] as {
      overrides: { locateFile: (path: string, prefix: string) => string };
      fireImmediately: boolean;
    };
    expect(options.fireImmediately).toBe(true);
    expect(options.overrides.locateFile("reader.wasm", "/prefix/")).toContain("reader.wasm");
    expect(options.overrides.locateFile("other.js", "/prefix/")).toBe("/prefix/other.js");
  });
});
