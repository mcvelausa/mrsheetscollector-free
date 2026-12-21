/**
 * Reads the text on a photo without AI.
 *  1. On the app's own server with PaddleOCR (good with stylized titles).
 *  2. If the server can't be reached: in the browser with Tesseract.js, whose
 *     files the app serves itself (public/tesseract), so no internet needed.
 * The photo never goes to an AI or an outside service.
 */
import type { Worker } from "tesseract.js";
import { apiJsonHeaders } from "./apiAuth";
import { readBarcodesInBrowser, warmUpBrowserBarcodes } from "./browserBarcodes";

export interface BarcodeFound {
  format: string;
  code: string;
  kind: "isbn" | "issn" | "ean" | "other";
  issn?: string;
  issue?: string;
  info?: {
    title: string;
    subtitle?: string;
    authors?: string[];
    publisher?: string;
    year?: string;
    brand?: string;
    source: string;
  };
}

export interface OcrResult {
  /** Barcodes on the photo (only when read on the server). */
  barcodes?: BarcodeFound[];
  /** Best guess for the product name: the biggest, clearest lines. */
  query: string;
  /** Other readable lines, used as alternative searches. */
  otherLines: string[];
  /** All the text read, cleaned. */
  text: string;
  /** Object type and main colour (only when read on the server). */
  objeto?: string;
  color?: string;
}

let workerPromise: Promise<Worker> | null = null;
let progressListener: ((progress: number, status: string) => void) | null = null;

function getWorker(): Promise<Worker> {
  if (!workerPromise) {
    workerPromise = import("tesseract.js")
      .then(({ createWorker }) =>
        createWorker(["spa", "eng"], undefined, {
          // The app's own copies (scripts/copy-ocr-assets.mjs), never a CDN:
          // works with no internet.
          workerPath: new URL("/tesseract/worker.min.js", location.href).href,
          corePath: new URL("/tesseract/core", location.href).href,
          langPath: new URL("/tesseract/lang", location.href).href,
          gzip: false, // stored unzipped (see the script)
          logger: (m) => progressListener?.(m.progress, m.status),
        })
      )
      .catch((err) => {
        workerPromise = null; // let the next try download again
        throw err;
      });
  }
  return workerPromise;
}

/** Big photos make OCR slow without reading better: scale to ~1600 px. */
async function downscale(file: File, maxSide = 1600): Promise<Blob | File> {
  try {
    const bitmap = await createImageBitmap(file);
    const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
    if (scale >= 1) return file;
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    canvas.getContext("2d")?.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    return await new Promise<Blob | File>((resolve) =>
      canvas.toBlob((b) => resolve(b || file), "image/jpeg", 0.92)
    );
  } catch {
    return file;
  }
}

/** Keeps letters, digits and common title signs; drops OCR noise. */
function cleanLine(line: string): string {
  return line
    .replace(/[^\p{L}\p{N}#º°.,:'’&!?¿¡\-\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function looksLikeText(line: string): boolean {
  const compact = line.replace(/\s/g, "");
  const alnum = (compact.match(/[\p{L}\p{N}]/gu) || []).length;
  const letters = (compact.match(/\p{L}/gu) || []).length;
  if (alnum < 2 || letters < 1) return false;
  if (alnum / compact.length < 0.7) return false;
  // Mostly 1-letter "words" is usually noise from drawings.
  const words = line.split(" ");
  const tiny = words.filter((w) => w.length === 1 && !/\d/.test(w)).length;
  return tiny <= words.length / 2;
}

interface RawLine {
  text: string;
  height: number;
  /** 0–100 */
  confidence: number;
}

/** Picks the product name (biggest clear lines) and the other lines. */
function rankLines(raw: RawLine[], minConfidence: number): OcrResult {
  const lines = raw
    .map((l) => ({ ...l, text: cleanLine(l.text) }))
    .filter((l) => l.confidence >= minConfidence && looksLikeText(l.text));

  // On covers and boxes the title is usually the biggest text.
  const bySize = [...lines].sort((a, b) => b.height - a.height);
  const main = bySize.slice(0, 2);
  const query = main
    .map((l) => l.text)
    .join(" ")
    .split(" ")
    .slice(0, 8)
    .join(" ");
  const otherLines = bySize
    .slice(main.length)
    .map((l) => l.text)
    .filter((l) => l.length >= 3)
    .slice(0, 4);
  return { query, otherLines, text: lines.map((l) => l.text).join("\n") };
}

async function blobToBase64(blob: Blob): Promise<string> {
  const buffer = new Uint8Array(await blob.arrayBuffer());
  let binary = "";
  for (let i = 0; i < buffer.length; i += 0x8000) {
    binary += String.fromCharCode(...buffer.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

/** PaddleOCR on the app's server. Throws if the server can't be reached. */
async function readOnServer(image: Blob): Promise<OcrResult> {
  const res = await fetch("/api/ocr-photo", {
    method: "POST",
    headers: apiJsonHeaders(),
    body: JSON.stringify({
      imageBase64: await blobToBase64(image),
      mimeType: image.type || "image/jpeg",
    }),
  });
  if (!res.ok) throw new Error(`ocr-photo ${res.status}`);
  const data = (await res.json()) as {
    lines: Array<{ text: string; confidence: number; height: number }>;
    barcodes?: BarcodeFound[];
    objeto?: string;
    color?: string;
  };
  return {
    ...rankLines(
      data.lines.map((l) => ({ ...l, confidence: l.confidence * 100 })),
      60
    ),
    barcodes: data.barcodes || [],
    objeto: data.objeto || "",
    color: data.color || "",
  };
}

export async function readTextFromImage(
  file: File,
  onProgress?: (percent: number, stage: "loading" | "reading") => void
): Promise<OcrResult> {
  try {
    onProgress?.(50, "reading");
    // Big photo for the server: barcode bars need the detail.
    return await readOnServer(await downscale(file, 3200));
  } catch {
    // Server not reachable (e.g. installed app with the computer off): read here.
    return readInBrowser(await downscale(file), onProgress);
  }
}

async function readInBrowser(
  image: Blob | File,
  onProgress?: (percent: number, stage: "loading" | "reading") => void
): Promise<OcrResult> {
  progressListener = (p, status) =>
    onProgress?.(
      Math.round((p || 0) * 100),
      status.startsWith("recognizing") ? "reading" : "loading"
    );
  try {
    const worker = await getWorker();
    const { data } = await worker.recognize(image, {}, { text: true, blocks: true });
    const raw = (data.blocks || [])
      .flatMap((b) => b.paragraphs)
      .flatMap((p) => p.lines)
      .map((l) => ({
        text: l.text,
        height: l.rowAttributes?.rowHeight || l.bbox.y1 - l.bbox.y0,
        confidence: l.confidence,
      }));
    const ranked = rankLines(raw, 45);
    // Barcodes too (ZXing in the browser): the codes decide if a product exists.
    const barcodes = await readBarcodesInBrowser(image, raw.map((l) => l.text)).catch(() => []);
    return { ...ranked, barcodes };
  } finally {
    progressListener = null;
  }
}

let warmedUp = false;
/**
 * Loads the browser readers (text and barcodes) once while there's internet,
 * so their files stay cached: then a photo can be read with no server and no
 * connection. Does nothing offline or if already done.
 */
export function warmUpBrowserReaders(): void {
  if (warmedUp || (typeof navigator !== "undefined" && !navigator.onLine)) return;
  warmedUp = true;
  const run = () => {
    warmUpBrowserBarcodes();
    getWorker().catch(() => {
      warmedUp = false;
    });
  };
  // When the page is idle, so it doesn't slow down the start.
  const idle = (window as unknown as { requestIdleCallback?: (cb: () => void) => void }).requestIdleCallback;
  if (idle) idle(run);
  else setTimeout(run, 3000);
}
