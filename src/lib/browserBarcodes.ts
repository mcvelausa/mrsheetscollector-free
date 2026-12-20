/**
 * Barcodes read in the browser (ZXing, WebAssembly served by the app itself),
 * for when the server can't be reached. No internet: the product details
 * (title, author) aren't looked up, only the codes are read.
 */
import { prepareZXingModule, readBarcodes } from "zxing-wasm/reader";
import wasmUrl from "zxing-wasm/reader/zxing_reader.wasm?url";
import { barcodesFromText, issnFrom977 } from "../../shared/barcodeText";
import type { BarcodeFound } from "./ocr";

// By default ZXing downloads its .wasm from a CDN: use the app's own copy.
const overrides = {
  locateFile: (path: string, prefix: string) => (path.endsWith(".wasm") ? wasmUrl : prefix + path),
};

let prepared = false;
function prepare(): void {
  if (prepared) return;
  prepared = true;
  prepareZXingModule({ overrides });
}

/** Loads the reader in the background (so its file is cached for offline). */
export function warmUpBrowserBarcodes(): void {
  prepared = true;
  prepareZXingModule({ overrides, fireImmediately: true }).catch(() => {
    prepared = false;
  });
}

const FORMATS = ["EAN13", "EAN8", "UPCA", "UPCE", "QRCode", "Code128", "Code39", "ITF", "DataMatrix"] as const;

/** A code as read by ZXing → what the search uses (ISBN, ISSN, EAN...). */
function toBarcodeFound(text: string, format: string): BarcodeFound | null {
  let [main, addOn] = text.trim().split(/\s+/);
  if (!main) return null;
  if (!addOn && /^\d{15}$|^\d{18}$/.test(main) && format.startsWith("EAN")) {
    addOn = main.slice(13);
    main = main.slice(0, 13);
  }
  const digits = /^\d+$/.test(main);
  const kind: BarcodeFound["kind"] =
    digits && main.length === 13 && /^97[89]/.test(main)
      ? "isbn"
      : digits && main.length === 13 && main.startsWith("977")
      ? "issn"
      : digits && [8, 12, 13].includes(main.length)
      ? "ean"
      : "other";
  return {
    format,
    code: main,
    kind,
    issn: kind === "issn" ? issnFrom977(main) : undefined,
    issue: addOn || undefined,
  };
}

/** Live camera: the code in one video frame, if there is one (fast mode). */
export async function readBarcodeFromFrame(frame: ImageData): Promise<BarcodeFound | null> {
  prepare();
  const found = await readBarcodes(frame, {
    tryHarder: false,
    maxNumberOfSymbols: 1,
    formats: [...FORMATS],
  });
  for (const b of found) {
    const one = toBarcodeFound(b.text, b.format);
    if (one) return one;
  }
  return null;
}

/** Every code on the photo, plus the numbers printed in its text. */
export async function readBarcodesInBrowser(
  image: Blob,
  textLines: string[]
): Promise<BarcodeFound[]> {
  prepare();
  const results: BarcodeFound[] = [];
  const seen = new Set<string>();
  try {
    const found = await readBarcodes(image, {
      tryHarder: true,
      maxNumberOfSymbols: 4,
      formats: [...FORMATS],
    });
    for (const b of found) {
      const one = toBarcodeFound(b.text, b.format);
      if (!one || seen.has(one.code)) continue;
      seen.add(one.code);
      results.push(one);
    }
  } catch (err) {
    console.warn("[barcodes] browser reader:", err);
  }
  for (const fromText of barcodesFromText(textLines)) {
    const same = results.some((r) => r.code.replace(/^0+/, "") === fromText.code.replace(/^0+/, ""));
    if (!same) results.push(fromText);
  }
  return results;
}
