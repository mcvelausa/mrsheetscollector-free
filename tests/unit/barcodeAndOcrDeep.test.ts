import sharp from "sharp";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReadResult } from "zxing-wasm/reader";

const {
  mockOcrCreate,
  mockOcrDetect,
  mockPrepareZXing,
  mockReadBarcodes,
  mockSsrfSafeFetch,
} = vi.hoisted(() => ({
  mockOcrCreate: vi.fn(),
  mockOcrDetect: vi.fn(),
  mockPrepareZXing: vi.fn(),
  mockReadBarcodes: vi.fn(),
  mockSsrfSafeFetch: vi.fn(),
}));

vi.mock("@gutenye/ocr-node", () => ({
  default: {
    create: mockOcrCreate,
  },
}));

vi.mock("zxing-wasm/reader", () => ({
  prepareZXingModule: mockPrepareZXing,
  readBarcodes: mockReadBarcodes,
}));

vi.mock("../../ai/security", async () => {
  const actual = await vi.importActual<typeof import("../../ai/security")>("../../ai/security");
  return {
    ...actual,
    ssrfSafeFetch: mockSsrfSafeFetch,
  };
});

const ORIGINAL_ENV = { ...process.env };

function restoreEnv() {
  for (const key of Object.keys(process.env)) {
    if (!(key in ORIGINAL_ENV)) {
      delete process.env[key];
    }
  }
  Object.assign(process.env, ORIGINAL_ENV);
}

function makeReadResult(text: string, format = "EAN13", isValid = true): ReadResult {
  return {
    text,
    format,
    isValid,
  } as unknown as ReadResult;
}

/**
 * Builds a real synthetic PNG using sharp containing high-contrast vertical AND
 * horizontal bar patterns so `locateBarcodeZones` detects connected bar cells >= 4
 * in both grids, plus an isolated single-cell patch (`cells < 4`).
 */
async function createStripedBarcodePng(size = 192): Promise<Buffer> {
  const buf = Buffer.alloc(size * size, 128);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      // Top-left region: high-contrast vertical stripes (strong gx, zero gy)
      if (x >= 16 && x < 96 && y >= 16 && y < 96) {
        buf[y * size + x] = Math.floor(x / 2) % 2 === 0 ? 0 : 255;
      }
      // Bottom-right region: high-contrast horizontal stripes (strong gy, zero gx)
      else if (x >= 104 && x < 184 && y >= 104 && y < 184) {
        buf[y * size + x] = Math.floor(y / 2) % 2 === 0 ? 0 : 255;
      }
      // Tiny isolated vertical stripe patch (1 cell < 4) in top-right
      else if (x >= 140 && x < 143 && y >= 20 && y < 23) {
        buf[y * size + x] = x % 2 === 0 ? 0 : 255;
      }
    }
  }
  return sharp(buf, { raw: { width: size, height: size, channels: 1 } }).png().toBuffer();
}

describe("ai/ocr and ai/barcode deep unit tests", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    restoreEnv();
    delete process.env.AI_LOCAL_ONLY;
    delete process.env.BARCODE_ONLINE_LOOKUP;
  });

  afterEach(() => {
    restoreEnv();
    vi.restoreAllMocks();
  });

  describe("ai/ocr (warmUpOcr & readPhotoText)", () => {
    it("logs a warning and resets enginePromise when warmUpOcr fails, then succeeds on retry", async () => {
      vi.resetModules();
      const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
      mockOcrCreate.mockRejectedValueOnce(new Error("onnx init failed"));

      const ocr = await import("../../ai/ocr");
      ocr.warmUpOcr();
      await vi.waitFor(() => {
        expect(warnSpy).toHaveBeenCalledWith(
          "[ocr] could not load PaddleOCR:",
          expect.any(Error)
        );
      });

      // Subsequent call retries create() because enginePromise was reset to null
      mockOcrCreate.mockResolvedValueOnce({ detect: mockOcrDetect });
      mockOcrDetect.mockResolvedValueOnce({
        texts: [
          {
            text: "  Spider-Man #1  ",
            mean: 0.96,
            box: [
              [10, 20],
              [120, 20],
              [120, 58],
              [10, 58],
            ],
          },
          { text: "Subtitle", mean: 0.85, box: [] },
          { text: "NoBox", mean: 0.75 },
          { text: "   ", mean: 0.5, box: [[0, 0], [5, 5]] },
        ],
      });

      const sampleB64 = Buffer.from("fake-png-bytes").toString("base64");
      const lines = await ocr.readPhotoText(sampleB64, "image/png");
      expect(lines).toEqual([
        { text: "Spider-Man #1", confidence: 0.96, height: 38 },
        { text: "Subtitle", confidence: 0.85, height: 0 },
        { text: "NoBox", confidence: 0.75, height: 0 },
      ]);
      expect(mockOcrDetect.mock.calls[0][0]).toMatch(/\.png$/);
    });

    it("supports webp and jpg extensions, reuses cached engine, and cleans up temp file on detect error", async () => {
      vi.resetModules();
      mockOcrCreate.mockResolvedValue({ detect: mockOcrDetect });
      const ocr = await import("../../ai/ocr");

      ocr.warmUpOcr();
      mockOcrDetect.mockResolvedValueOnce({
        texts: [{ text: "WebP Cover", mean: 0.9, box: [[0, 10], [0, 30]] }],
      });
      const b64 = Buffer.from("bytes").toString("base64");
      const webpRes = await ocr.readPhotoText(b64, "image/webp");
      expect(webpRes).toEqual([{ text: "WebP Cover", confidence: 0.9, height: 20 }]);
      expect(mockOcrDetect.mock.calls[0][0]).toMatch(/\.webp$/);

      mockOcrDetect.mockRejectedValueOnce(new Error("detect crashed"));
      await expect(ocr.readPhotoText(b64, "image/jpeg")).rejects.toThrow("detect crashed");
      expect(mockOcrDetect.mock.calls[1][0]).toMatch(/\.jpg$/);
      expect(mockOcrCreate).toHaveBeenCalledTimes(1);
    });
  });

  describe("ai/barcode scanning stages & classification", () => {
    it("handles prepareZXingModule error gracefully at module load time", async () => {
      vi.resetModules();
      const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
      mockPrepareZXing.mockImplementationOnce(() => {
        throw new Error("wasm init failed");
      });
      const mod = await import("../../ai/barcode");
      expect(mod.shouldLookupBarcodesOnline()).toBe(true);
      expect(warnSpy).toHaveBeenCalled();
    });

    it("returns immediate hit on upright image and classifies isbn, issn (with add-on), ean, other, duplicates, and text merge", async () => {
      process.env.BARCODE_ONLINE_LOOKUP = "false";
      const { readPhotoBarcodes } = await import("../../ai/barcode");
      const png = await createStripedBarcodePng(96);

      mockReadBarcodes.mockResolvedValueOnce([
        makeReadResult("", "EAN13", false), // filtered out
        makeReadResult("978849908247952", "EAN13"), // 15-digit ISBN + 2-digit add-on
        makeReadResult("9788499082479", "EAN13"), // duplicate main code -> skipped
        makeReadResult("9771234567003 05", "EAN13"), // ISSN + space-separated issue
        makeReadResult("012345678905", "UPCA"), // 12-digit EAN/UPC
        makeReadResult("CODE-1", "Code128"), // other
      ]);

      // Text lines include:
      // - "0012345678905" (same code as 012345678905 with leading zero -> deduplicated)
      // - "9780306406157" (valid ISBN from text -> merged in)
      const results = await readPhotoBarcodes(png, [
        "0012345678905",
        "ISBN 978-0-306-40615-7",
      ]);

      expect(mockReadBarcodes).toHaveBeenCalledTimes(1);
      expect(results).toEqual([
        {
          format: "EAN13",
          code: "9788499082479",
          kind: "isbn",
          issn: undefined,
          issue: "52",
        },
        {
          format: "EAN13",
          code: "9771234567003",
          kind: "issn",
          issn: "1234-5679",
          issue: "05",
        },
        {
          format: "UPCA",
          code: "012345678905",
          kind: "ean",
          issn: undefined,
          issue: undefined,
        },
        {
          format: "Code128",
          code: "CODE-1",
          kind: "other",
          issn: undefined,
          issue: undefined,
        },
        {
          format: "EAN13 (texto)",
          code: "9780306406157",
          kind: "isbn",
          issn: undefined,
          issue: undefined,
        },
      ]);
    });

    it("hits on cleaned grayscale pass (pass #2) and splits 18-digit EAN add-ons", async () => {
      process.env.BARCODE_ONLINE_LOOKUP = "false";
      const { readPhotoBarcodes } = await import("../../ai/barcode");
      const png = await createStripedBarcodePng(96);

      mockReadBarcodes
        .mockResolvedValueOnce([]) // upright miss
        .mockResolvedValueOnce([makeReadResult("978030640615751999", "EAN13")]); // clean hit

      const results = await readPhotoBarcodes(png);
      expect(mockReadBarcodes).toHaveBeenCalledTimes(2);
      expect(results).toEqual([
        {
          format: "EAN13",
          code: "9780306406157",
          kind: "isbn",
          issn: undefined,
          issue: "51999",
        },
      ]);
    });

    it("locates vertical & horizontal barcode zones and hits on x3 upscaled crop", async () => {
      process.env.BARCODE_ONLINE_LOOKUP = "false";
      const { readPhotoBarcodes } = await import("../../ai/barcode");
      const png = await createStripedBarcodePng(192);

      mockReadBarcodes
        .mockResolvedValueOnce([]) // 1: upright
        .mockResolvedValueOnce([]) // 2: clean full
        .mockResolvedValueOnce([]) // 3: zone #1 x2
        .mockResolvedValueOnce([makeReadResult("12345670", "EAN8")]); // 4: zone #1 x3 hit

      const results = await readPhotoBarcodes(png);
      expect(mockReadBarcodes).toHaveBeenCalledTimes(4);
      expect(results).toEqual([
        {
          format: "EAN8",
          code: "12345670",
          kind: "ean",
          issn: undefined,
          issue: undefined,
        },
      ]);
    });

    it("falls through locateBarcodeZones into the 5x5 grid and handles full miss and tiny tiles", async () => {
      process.env.BARCODE_ONLINE_LOOKUP = "false";
      const { readPhotoBarcodes } = await import("../../ai/barcode");
      const striped = await createStripedBarcodePng(192);

      // Miss upright (1), clean (1), 2 bar zones * 2 scales (4), and first grid tile x2 (1), hit on grid tile #1 x3 (#8)
      let callCount = 0;
      mockReadBarcodes.mockImplementation(async () => {
        callCount++;
        if (callCount === 8) {
          return [makeReadResult("4006381333931", "EAN13")];
        }
        return [];
      });

      const gridHit = await readPhotoBarcodes(striped);
      expect(callCount).toBe(8);
      expect(gridHit[0]).toMatchObject({ code: "4006381333931", kind: "ean" });

      // Tiny 24x24 uniform image: no bar zones, 5x5 grid tiles have tw=8 < 16 -> early return []
      mockReadBarcodes.mockReset();
      mockReadBarcodes.mockResolvedValue([]);
      const tinyPng = await sharp({
        create: { width: 24, height: 24, channels: 3, background: { r: 80, g: 80, b: 80 } },
      })
        .png()
        .toBuffer();
      const emptyRes = await readPhotoBarcodes(tinyPng);
      expect(emptyRes).toEqual([]);
      expect(mockReadBarcodes).toHaveBeenCalledTimes(2);
    });

    it("catches scanHard decode failure on corrupt image buffer and still parses textLines", async () => {
      process.env.BARCODE_ONLINE_LOOKUP = "false";
      const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
      const { readPhotoBarcodes } = await import("../../ai/barcode");

      const res = await readPhotoBarcodes(Buffer.from("corrupt-image-bytes"), [
        "9788499082479",
      ]);
      expect(warnSpy).toHaveBeenCalled();
      expect(res).toEqual([
        {
          format: "EAN13 (texto)",
          code: "9788499082479",
          kind: "isbn",
          issn: undefined,
          issue: undefined,
        },
      ]);
    });
  });

  describe("online catalog lookups (Open Library, Google Books fallback, UPCitemdb, error handling)", () => {
    it("resolves Open Library ISBN with valid/invalid author keys", async () => {
      process.env.BARCODE_ONLINE_LOOKUP = "true";
      const { readPhotoBarcodes } = await import("../../ai/barcode");
      const png = await createStripedBarcodePng(64);

      mockReadBarcodes.mockResolvedValueOnce([makeReadResult("9788499082479", "EAN13")]);
      mockSsrfSafeFetch.mockImplementation(async (url: string) => {
        if (url.includes("/isbn/9788499082479.json")) {
          return {
            finalUrl: url,
            response: new Response(
              JSON.stringify({
                title: "El nombre del viento",
                subtitle: "Crónica del asesino de reyes",
                publishers: ["Plaza & Janés"],
                publish_date: "May 2009",
                authors: [
                  { key: "/authors/OL12345A" },
                  { key: "/evil/../traversal" }, // rejected by regex
                ],
              }),
              { status: 200 }
            ),
          };
        }
        if (url.includes("/authors/OL12345A.json")) {
          return {
            finalUrl: url,
            response: new Response(JSON.stringify({ name: "Patrick Rothfuss" }), { status: 200 }),
          };
        }
        throw new Error(`Unexpected URL: ${url}`);
      });

      const res = await readPhotoBarcodes(png);
      expect(res[0].info).toEqual({
        title: "El nombre del viento",
        subtitle: "Crónica del asesino de reyes",
        authors: ["Patrick Rothfuss"],
        publisher: "Plaza & Janés",
        year: "2009",
        source: "Open Library",
      });

      // Open Library minimal record (no authors/publisher/year) + ISSN/other skipped online
      mockReadBarcodes.mockResolvedValueOnce([
        makeReadResult("9780306406157", "EAN13"),
        makeReadResult("9771234567003", "EAN13"),
        makeReadResult("QR-DATA", "QRCode"),
      ]);
      mockSsrfSafeFetch.mockResolvedValueOnce({
        finalUrl: "https://openlibrary.org/isbn/9780306406157.json",
        response: new Response(JSON.stringify({ title: "Minimal Book" }), { status: 200 }),
      });
      const resMin = await readPhotoBarcodes(png);
      expect(resMin[0].info).toEqual({
        title: "Minimal Book",
        subtitle: undefined,
        authors: undefined,
        publisher: undefined,
        year: undefined,
        source: "Open Library",
      });
      expect(resMin[1].info).toBeUndefined();
      expect(resMin[2].info).toBeUndefined();
    });

    it("falls back to Google Books when Open Library returns 404, and looks up EAN in UPCitemdb", async () => {
      process.env.BARCODE_ONLINE_LOOKUP = "true";
      const { readPhotoBarcodes } = await import("../../ai/barcode");
      const png = await createStripedBarcodePng(64);

      mockReadBarcodes.mockResolvedValueOnce([
        makeReadResult("9780306406157", "EAN13"),
        makeReadResult("4006381333931", "EAN13"),
      ]);

      mockSsrfSafeFetch.mockImplementation(async (url: string) => {
        if (url.includes("openlibrary.org")) {
          return { finalUrl: url, response: new Response("Not Found", { status: 404 }) };
        }
        if (url.includes("googleapis.com/books")) {
          return {
            finalUrl: url,
            response: new Response(
              JSON.stringify({
                items: [
                  {
                    volumeInfo: {
                      title: "Physics of Fluids",
                      subtitle: "2nd Edition",
                      authors: ["A. Author"],
                      publisher: "Academic Press",
                      publishedDate: "2018-09-01",
                    },
                  },
                ],
              }),
              { status: 200 }
            ),
          };
        }
        if (url.includes("upcitemdb.com")) {
          return {
            finalUrl: url,
            response: new Response(
              JSON.stringify({
                items: [{ title: "Stabilo Point 88", brand: "Stabilo", publisher: "" }],
              }),
              { status: 200 }
            ),
          };
        }
        throw new Error(`Unexpected URL: ${url}`);
      });

      const res = await readPhotoBarcodes(png);
      expect(res[0].info).toEqual({
        title: "Physics of Fluids",
        subtitle: "2nd Edition",
        authors: ["A. Author"],
        publisher: "Academic Press",
        year: "2018",
        source: "Google Books",
      });
      expect(res[1].info).toEqual({
        title: "Stabilo Point 88",
        brand: "Stabilo",
        publisher: undefined,
        source: "UPCitemdb",
      });
    });

    it("returns undefined info gracefully when APIs return invalid JSON, empty items, or network errors", async () => {
      process.env.BARCODE_ONLINE_LOOKUP = "true";
      const { readPhotoBarcodes } = await import("../../ai/barcode");
      const png = await createStripedBarcodePng(64);

      mockReadBarcodes.mockResolvedValueOnce([
        makeReadResult("9780306406157", "EAN13"),
        makeReadResult("4006381333931", "EAN13"),
      ]);

      mockSsrfSafeFetch.mockImplementation(async (url: string) => {
        if (url.includes("openlibrary.org")) {
          return { finalUrl: url, response: new Response("{invalid-json", { status: 200 }) };
        }
        if (url.includes("googleapis.com/books")) {
          return { finalUrl: url, response: new Response(JSON.stringify({ items: [] }), { status: 200 }) };
        }
        throw new Error("network unreachable");
      });

      const res = await readPhotoBarcodes(png);
      expect(res[0].info).toBeUndefined();
      expect(res[1].info).toBeUndefined();
    });
  });
});
