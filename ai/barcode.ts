/**
 * Barcodes on a photo (EAN-13/8, UPC, ISBN, ISSN + issue add-on, QR, Code 128),
 * read on this server with ZXing (zxing-wasm), no AI. Then, if there is
 * internet, the product is looked up by its number (only the number is sent):
 *  - ISBN (978/979…): Open Library, then Google Books.
 *  - Other EAN/UPC: UPCitemdb (free, limited per day).
 *  - ISSN (977…, magazines and comic issues): no public lookup; the ISSN and
 *    the issue number (2/5-digit add-on) are returned.
 */
import sharp, { type Sharp } from "sharp";
import fs from "node:fs";
import { createRequire } from "node:module";
import { prepareZXingModule, readBarcodes, type ReadResult } from "zxing-wasm/reader";
import { barcodesFromText, issnFrom977 } from "../shared/barcodeText";
import { isLocalOnly } from "./providers";
import { readBodyWithLimit, ssrfSafeFetch } from "./security";

export interface BarcodeProductInfo {
  title: string;
  subtitle?: string;
  authors?: string[];
  publisher?: string;
  year?: string;
  brand?: string;
  source: string;
}

export interface BarcodeResult {
  format: string;
  /** Digits / text of the main code. */
  code: string;
  kind: "isbn" | "issn" | "ean" | "other";
  /** ISSN-8 for 977 codes. */
  issn?: string;
  /** Issue number from the add-on (comics, magazines). */
  issue?: string;
  info?: BarcodeProductInfo;
}

// ZXing downloads its .wasm from a CDN by default: give it the copy that
// comes with the package, so barcodes are read with no internet.
try {
  const wasmPath = createRequire(import.meta.url).resolve("zxing-wasm/reader/zxing_reader.wasm");
  const wasmBinary = fs.readFileSync(wasmPath);
  prepareZXingModule({
    overrides: {
      wasmBinary: wasmBinary.buffer.slice(wasmBinary.byteOffset, wasmBinary.byteOffset + wasmBinary.byteLength),
    },
  });
} catch (err) {
  console.warn("[barcode] local ZXing file not found:", err instanceof Error ? err.message : err);
}

const FORMATS = ["EAN13", "EAN8", "UPCA", "UPCE", "QRCode", "Code128", "Code39", "ITF", "DataMatrix"] as const;


const MAX_BARCODE_JSON_BYTES = 256 * 1024;

/**
 * Whether scanned ISBN/EAN codes may be looked up on external catalog APIs.
 * Disabled automatically when AI_LOCAL_ONLY=true unless BARCODE_ONLINE_LOOKUP=true.
 */
export function shouldLookupBarcodesOnline(): boolean {
  const explicit = process.env.BARCODE_ONLINE_LOOKUP?.trim().toLowerCase();
  if (explicit && ["true", "1", "yes", "on"].includes(explicit)) return true;
  if (explicit && ["false", "0", "no", "off"].includes(explicit)) return false;
  return !isLocalOnly();
}

async function getJson<T>(url: string, ms = 5000): Promise<T | null> {
  try {
    const { response: res } = await ssrfSafeFetch(url, {
      timeoutMs: ms,
      maxRedirects: 2,
      headers: { Accept: "application/json", "User-Agent": "MrSheetsCollector/1.0" },
    });
    if (!res.ok) {
      await res.body?.cancel().catch(() => {});
      return null;
    }
    const buf = await readBodyWithLimit(res, MAX_BARCODE_JSON_BYTES);
    return JSON.parse(buf.toString("utf8")) as T;
  } catch {
    return null;
  }
}

async function lookupIsbn(isbn: string): Promise<BarcodeProductInfo | undefined> {
  const safeIsbn = encodeURIComponent(isbn);
  const ol = await getJson<{
    title?: string;
    subtitle?: string;
    publishers?: string[];
    publish_date?: string;
    authors?: Array<{ key: string }>;
  }>(`https://openlibrary.org/isbn/${safeIsbn}.json`);
  if (ol?.title) {
    const authors: string[] = [];
    for (const a of (ol.authors || []).slice(0, 2)) {
      if (!/^\/authors\/[\w-]+$/.test(a.key || "")) continue;
      const author = await getJson<{ name?: string }>(`https://openlibrary.org${a.key}.json`, 3000);
      if (author?.name) authors.push(author.name);
    }
    return {
      title: ol.title,
      subtitle: ol.subtitle,
      authors: authors.length ? authors : undefined,
      publisher: ol.publishers?.[0],
      year: ol.publish_date?.match(/\d{4}/)?.[0],
      source: "Open Library",
    };
  }

  const gb = await getJson<{
    items?: Array<{
      volumeInfo?: {
        title?: string;
        subtitle?: string;
        authors?: string[];
        publisher?: string;
        publishedDate?: string;
      };
    }>;
  }>(`https://www.googleapis.com/books/v1/volumes?q=isbn:${safeIsbn}`);
  const v = gb?.items?.[0]?.volumeInfo;
  if (v?.title) {
    return {
      title: v.title,
      subtitle: v.subtitle,
      authors: v.authors,
      publisher: v.publisher,
      year: v.publishedDate?.slice(0, 4),
      source: "Google Books",
    };
  }
  return undefined;
}

async function lookupProduct(code: string): Promise<BarcodeProductInfo | undefined> {
  const data = await getJson<{
    items?: Array<{ title?: string; brand?: string; publisher?: string }>;
  }>(`https://api.upcitemdb.com/prod/trial/lookup?upc=${encodeURIComponent(code)}`);
  const item = data?.items?.[0];
  if (item?.title) {
    return {
      title: item.title,
      brand: item.brand || undefined,
      publisher: item.publisher || undefined,
      source: "UPCitemdb",
    };
  }
  return undefined;
}

const READ_OPTIONS = {
  formats: [...FORMATS],
  tryHarder: true,
  tryRotate: true,
  tryInvert: true,
  eanAddOnSymbol: "Read" as const,
  maxNumberOfSymbols: 4,
};

type Pixels = { data: Uint8ClampedArray; width: number; height: number; colorSpace: "srgb" };

/** Raw RGBA pixels for ZXing: no PNG re-encoding (slow), any input format. */
async function pixels(img: Sharp): Promise<Pixels> {
  const { data, info } = await img.ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return {
    data: new Uint8ClampedArray(data.buffer, data.byteOffset, data.length),
    width: info.width,
    height: info.height,
    colorSpace: "srgb",
  };
}

/** `denoise` is ~6× slower: only for small zones. */
async function scan(image: Pixels, denoise = false): Promise<ReadResult[]> {
  const found = await readBarcodes(image as unknown as ImageData, {
    ...READ_OPTIONS,
    tryDenoise: denoise,
  });
  return found.filter((b) => b.isValid && b.text);
}

/**
 * Finds the zones of the photo that look like barcode bars: many strong
 * changes across (bars) and few along them. Works on a small grey copy and
 * returns boxes in original-image pixels, best first.
 */
async function locateBarcodeZones(
  image: Sharp
): Promise<Array<{ left: number; top: number; width: number; height: number }>> {
  const W = 640;
  const meta = await image.clone().metadata();
  const { data, info } = await image
    .clone()
    .grayscale()
    .resize({ width: W, height: W, fit: "inside", withoutEnlargement: false })
    .raw()
    .toBuffer({ resolveWithObject: true });
  const w = info.width;
  const h = info.height;
  const scale = (meta.width || w) / w;

  const CELL = 8;
  const cw = Math.floor(w / CELL);
  const ch = Math.floor(h / CELL);
  // Per cell: bar-ness for vertical bars (gx >> gy) and horizontal bars.
  const vert = new Float32Array(cw * ch);
  const horiz = new Float32Array(cw * ch);
  for (let cy = 0; cy < ch; cy++) {
    for (let cx = 0; cx < cw; cx++) {
      let gx = 0;
      let gy = 0;
      for (let y = cy * CELL + 1; y < (cy + 1) * CELL - 1; y++) {
        for (let x = cx * CELL + 1; x < (cx + 1) * CELL - 1; x++) {
          const i = y * w + x;
          gx += Math.abs(data[i + 1] - data[i - 1]);
          gy += Math.abs(data[i + w] - data[i - w]);
        }
      }
      const n = (CELL - 2) * (CELL - 2);
      gx /= n;
      gy /= n;
      vert[cy * cw + cx] = gx > 18 && gx > gy * 2 ? 1 : 0;
      horiz[cy * cw + cx] = gy > 18 && gy > gx * 2 ? 1 : 0;
    }
  }

  // Connected groups of "bar" cells → candidate boxes.
  const boxes: Array<{ left: number; top: number; width: number; height: number; cells: number }> = [];
  for (const grid of [vert, horiz]) {
    const seen = new Uint8Array(cw * ch);
    for (let start = 0; start < grid.length; start++) {
      if (!grid[start] || seen[start]) continue;
      let minX = cw, minY = ch, maxX = 0, maxY = 0, cells = 0;
      const stack = [start];
      seen[start] = 1;
      while (stack.length) {
        const k = stack.pop()!;
        const x = k % cw;
        const y = (k - x) / cw;
        cells++;
        minX = Math.min(minX, x); maxX = Math.max(maxX, x);
        minY = Math.min(minY, y); maxY = Math.max(maxY, y);
        for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, -1], [1, -1], [-1, 1]]) {
          const nx = x + dx, ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= cw || ny >= ch) continue;
          const nk = ny * cw + nx;
          if (grid[nk] && !seen[nk]) { seen[nk] = 1; stack.push(nk); }
        }
      }
      if (cells < 4) continue;
      // Generous margin: the quiet zone and the digits under the bars.
      const bw = maxX - minX + 1;
      const bh = maxY - minY + 1;
      const padX = Math.max(2, Math.round(bw * 0.35));
      const padY = Math.max(2, Math.round(bh * 0.35));
      const x0 = Math.max(0, minX - padX) * CELL * scale;
      const y0 = Math.max(0, minY - padY) * CELL * scale;
      const x1 = Math.min(cw, maxX + 1 + padX) * CELL * scale;
      const y1 = Math.min(ch, maxY + 1 + padY) * CELL * scale;
      boxes.push({
        left: Math.round(x0),
        top: Math.round(y0),
        width: Math.round(x1 - x0),
        height: Math.round(y1 - y0),
        cells,
      });
    }
  }
  return boxes
    .sort((a, b) => b.cells - a.cells)
    .slice(0, 8)
    .map(({ cells: _cells, ...box }) => box);
}

/**
 * Real phone photos: the barcode is small, blurry, tilted or low contrast,
 * and ZXing only reads it from a tight, enlarged crop. Steps (first hit wins):
 *  1. the whole photo (converted to PNG: ZXing can't open WebP/HEIC);
 *  2. a cleaned-up copy (grey + contrast + sharpen);
 *  3. each zone that looks like bars, cropped and enlarged ×2 and ×3;
 *  4. a grid of overlapping zones, enlarged.
 */
const SHARP_OPTIONS = { limitInputPixels: 64_000_000 } as const;

async function scanHard(image: Buffer): Promise<ReadResult[]> {
  // Apply the EXIF orientation of phone photos (also decodes WebP/HEIC…).
  const upright = await sharp(image, SHARP_OPTIONS).rotate().toBuffer();
  let found = await scan(await pixels(sharp(upright, SHARP_OPTIONS)));
  if (found.length) return found;

  // Cleaned-up copy, kept as raw grey pixels for the zone crops.
  const cleanRaw = await sharp(upright, SHARP_OPTIONS)
    .grayscale()
    .normalize()
    .sharpen({ sigma: 1.2 })
    .raw()
    .toBuffer({ resolveWithObject: true });
  const { width, height } = cleanRaw.info;
  const fromClean = () => sharp(cleanRaw.data, { raw: { width, height, channels: 1 } });
  found = await scan(await pixels(fromClean()));
  if (found.length) return found;

  const tryZone = async (box: { left: number; top: number; width: number; height: number }) => {
    const left = Math.max(0, Math.min(box.left, width - 1));
    const top = Math.max(0, Math.min(box.top, height - 1));
    const w = Math.min(box.width, width - left);
    const h = Math.min(box.height, height - top);
    if (w < 16 || h < 16) return [];
    for (const k of [2, 3]) {
      const target = Math.min(Math.round(w * k), 2400);
      if (target <= w) continue;
      const tile = await pixels(
        fromClean()
          .extract({ left, top, width: w, height: h })
          .resize({ width: target, kernel: "lanczos3" })
      );
      const hit = await scan(tile, true);
      if (hit.length) return hit;
    }
    return [];
  };

  for (const box of await locateBarcodeZones(fromClean())) {
    found = await tryZone(box);
    if (found.length) return found;
  }

  // Grid: zones of 1/3 of the photo, half overlapping (5×5).
  const tw = Math.round(width / 3);
  const th = Math.round(height / 3);
  for (let fy = 0; fy <= 4; fy++) {
    for (let fx = 0; fx <= 4; fx++) {
      found = await tryZone({
        left: Math.round((width - tw) * (fx / 4)),
        top: Math.round((height - th) * (fy / 4)),
        width: tw,
        height: th,
      });
      if (found.length) return found;
    }
  }
  return [];
}

async function addProductInfo(results: BarcodeResult[]): Promise<BarcodeResult[]> {
  if (!shouldLookupBarcodesOnline()) return results;
  // Look the products up in parallel (only the code is sent).
  await Promise.all(
    results.map(async (r) => {
      if (r.kind === "isbn") r.info = await lookupIsbn(r.code);
      else if (r.kind === "ean") r.info = await lookupProduct(r.code);
    })
  );
  return results;
}

/**
 * Reads every barcode on the photo and looks up what it is. If the bars
 * can't be read, uses the code number found in the photo text.
 */
export async function readPhotoBarcodes(
  image: Buffer,
  textLines: string[] = []
): Promise<BarcodeResult[]> {
  // If the bars can't be scanned, the printed numbers still count.
  const found = await scanHard(image).catch((err) => {
    console.warn("[barcode] scan failed:", err instanceof Error ? err.message : err);
    return [] as ReadResult[];
  });

  const seen = new Set<string>();
  const results: BarcodeResult[] = [];
  for (const b of found) {
    // EAN with add-on (main code + issue number) comes as "9771234567003 05"
    // or all together "977123456700305".
    let [main, addOn] = b.text.trim().split(/\s+/);
    if (!addOn && /^\d{15}$|^\d{18}$/.test(main) && b.format.startsWith("EAN")) {
      addOn = main.slice(13);
      main = main.slice(0, 13);
    }
    if (seen.has(main)) continue;
    seen.add(main);

    const digits = /^\d+$/.test(main);
    const kind: BarcodeResult["kind"] =
      digits && main.length === 13 && /^97[89]/.test(main)
        ? "isbn"
        : digits && main.length === 13 && main.startsWith("977")
        ? "issn"
        : digits && [8, 12, 13].includes(main.length)
        ? "ean"
        : "other";

    results.push({
      format: b.format,
      code: main,
      kind,
      issn: kind === "issn" ? issnFrom977(main) : undefined,
      issue: addOn || undefined,
    });
  }

  // Numbers printed on the photo (under the bars, catalog numbers) count too.
  for (const fromText of barcodesFromText(textLines)) {
    const same = results.some(
      (r) => r.code.replace(/^0+/, "") === fromText.code.replace(/^0+/, "")
    );
    if (!same) results.push(fromText);
  }
  return addProductInfo(results);
}
