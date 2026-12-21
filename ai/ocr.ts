/**
 * Reads the text on a photo without AI, on this server, with PaddleOCR
 * (deep-learning OCR, much better than Tesseract on covers, stylized and
 * outlined titles). Models are bundled: no internet and no AI needed.
 */
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";

export interface OcrLine {
  text: string;
  /** 0–1 */
  confidence: number;
  /** Height of the text in pixels: bigger usually means title. */
  height: number;
}

type OcrEngine = {
  detect: (image: string) => Promise<{
    texts: Array<{ text: string; mean: number; box?: number[][] }>;
  }>;
};

let enginePromise: Promise<OcrEngine> | null = null;

function getEngine(): Promise<OcrEngine> {
  if (!enginePromise) {
    enginePromise = import("@gutenye/ocr-node")
      .then((m) => m.default.create() as Promise<OcrEngine>)
      .catch((err) => {
        enginePromise = null;
        throw err;
      });
  }
  return enginePromise;
}

/** Loads the models in the background so the first photo is fast. */
export function warmUpOcr(): void {
  getEngine().catch((err) => console.warn("[ocr] could not load PaddleOCR:", err));
}

export async function readPhotoText(imageBase64: string, mimeType: string): Promise<OcrLine[]> {
  const engine = await getEngine();
  const ext = mimeType.includes("png") ? "png" : mimeType.includes("webp") ? "webp" : "jpg";
  const file = path.join(os.tmpdir(), `mrsheets-ocr-${randomUUID()}.${ext}`);
  await fs.writeFile(file, Buffer.from(imageBase64, "base64"), { mode: 0o600 });
  try {
    const { texts } = await engine.detect(file);
    return texts
      .map((l) => {
        const ys = (l.box || []).map((p) => p[1]);
        const height = ys.length ? Math.max(...ys) - Math.min(...ys) : 0;
        return { text: l.text.trim(), confidence: l.mean, height };
      })
      .filter((l) => l.text);
  } finally {
    await fs.unlink(file).catch(() => {});
  }
}
