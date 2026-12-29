import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  createWorker: vi.fn(),
  readBarcodesInBrowser: vi.fn(),
  warmUpBrowserBarcodes: vi.fn(),
}));

vi.mock("tesseract.js", () => ({ createWorker: mocks.createWorker }));
vi.mock("../../src/lib/browserBarcodes", () => ({
  readBarcodesInBrowser: mocks.readBarcodesInBrowser,
  warmUpBrowserBarcodes: mocks.warmUpBrowserBarcodes,
}));

async function loadOcr() {
  vi.resetModules();
  return import("../../src/lib/ocr");
}

describe("photo OCR fallback", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("uses server OCR, ranks readable lines, and returns barcode metadata", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        lines: [
          { text: "Zelda: Tears of the Kingdom", confidence: 0.96, height: 50 },
          { text: "Nintendo Switch", confidence: 0.9, height: 35 },
          { text: "Nintendo of America", confidence: 0.85, height: 15 },
          { text: "@@@", confidence: 0.99, height: 40 },
          { text: "tiny text", confidence: 0.2, height: 20 },
        ],
        barcodes: [{ code: "9780306406157", format: "EAN-13", kind: "isbn" }],
        objeto: "Videojuego",
        color: "rojo",
      }),
    }));
    const progress = vi.fn();
    const { readTextFromImage } = await loadOcr();
    const result = await readTextFromImage(
      new File(["photo"], "cover.jpg", { type: "image/jpeg" }),
      progress
    );

    expect(result).toMatchObject({
      query: "Zelda: Tears of the Kingdom Nintendo Switch",
      otherLines: ["Nintendo of America"],
      text: "Zelda: Tears of the Kingdom\nNintendo Switch\nNintendo of America",
      barcodes: [{ code: "9780306406157" }],
      objeto: "Videojuego",
      color: "rojo",
    });
    expect(progress).toHaveBeenCalledWith(50, "reading");
  });

  it("falls back to the local OCR worker, reports its progress, and reads barcodes", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false, status: 503 }));
    const worker = {
      recognize: vi.fn().mockResolvedValue({
        data: {
          blocks: [{
            paragraphs: [{
              lines: [
                { text: "Batman Year One", confidence: 85, bbox: { y0: 0, y1: 20 } },
                { text: "DC Comics", confidence: 65, rowAttributes: { rowHeight: 8 }, bbox: { y0: 20, y1: 25 } },
                { text: "@@@", confidence: 95, bbox: { y0: 30, y1: 40 } },
              ],
            }],
          }],
        },
      }),
    };
    mocks.createWorker.mockImplementation(async (...args) => {
      const options = args[2] as {
        logger: (event: { progress: number; status: string }) => void;
      };
      options.logger({ progress: 0.456, status: "loading language model" });
      options.logger({ progress: 0.75, status: "recognizing text" });
      return worker;
    });
    mocks.readBarcodesInBrowser.mockResolvedValue([
      { code: "9780306406157", format: "EAN-13", kind: "isbn" },
    ]);
    const progress = vi.fn();
    const { readTextFromImage } = await loadOcr();
    const result = await readTextFromImage(new File(["x"], "cover.jpg"), progress);
    const options = mocks.createWorker.mock.calls[0]?.[2] as {
      workerPath: string;
      logger: (event: { progress: number; status: string }) => void;
    };
    expect(result).toMatchObject({
      query: "Batman Year One DC Comics",
      text: "Batman Year One\nDC Comics",
      barcodes: [{ code: "9780306406157" }],
    });
    expect(progress).toHaveBeenCalledWith(46, "loading");
    expect(progress).toHaveBeenCalledWith(75, "reading");
    expect(worker.recognize).toHaveBeenCalledWith(
      expect.any(File),
      {},
      { text: true, blocks: true }
    );
    expect(options.workerPath).toContain("/tesseract/worker.min.js");
  });

  it("retries worker initialization after a failure and tolerates barcode reader errors", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false, status: 500 }));
    mocks.createWorker
      .mockRejectedValueOnce(new Error("worker unavailable"))
      .mockResolvedValueOnce({
        recognize: vi.fn().mockResolvedValue({ data: { blocks: [] } }),
      });
    mocks.readBarcodesInBrowser.mockRejectedValue(new Error("barcode failure"));
    const { readTextFromImage } = await loadOcr();
    const image = new File(["x"], "cover.jpg");
    await expect(readTextFromImage(image)).rejects.toThrow("worker unavailable");
    await expect(readTextFromImage(image)).resolves.toMatchObject({
      query: "",
      otherLines: [],
      text: "",
      barcodes: [],
    });
    expect(mocks.createWorker).toHaveBeenCalledTimes(2);
  });

  it("warms readers when idle and skips duplicate warm-up calls", async () => {
    const callbacks: Array<() => void> = [];
    Object.defineProperty(window, "requestIdleCallback", {
      configurable: true,
      value: (callback: () => void) => callbacks.push(callback),
    });
    const worker = { recognize: vi.fn() };
    mocks.createWorker.mockResolvedValue(worker);
    const { warmUpBrowserReaders } = await loadOcr();
    warmUpBrowserReaders();
    warmUpBrowserReaders();
    expect(callbacks).toHaveLength(1);
    callbacks[0]();
    expect(mocks.warmUpBrowserBarcodes).toHaveBeenCalledOnce();
    await vi.waitFor(() => expect(mocks.createWorker).toHaveBeenCalledOnce());
    Reflect.deleteProperty(window, "requestIdleCallback");
  });
});
