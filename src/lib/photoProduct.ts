/**
 * The "search by photo" steps without AI, shared by the photo search and the
 * automatic photo upload: read the text and barcodes, then look for the
 * product in the collections.
 */
import type { CatalogIndexEntry, OwnershipCheckResult } from "../types/inventory";
import { langHeader, t } from "./i18n";
import { readTextFromImage, type BarcodeFound } from "./ocr";

export interface ProductPhotoRead {
  /** Best name: the barcode product title, or the main text line. */
  title: string;
  /** Main text to search with. */
  query: string;
  extraQueries: string[];
  barcodes: BarcodeFound[];
  /** Every text line read from the photo. */
  ocrText: string;
  /** Other text lines, joined with " · ". */
  details: string;
  /** Object type and main colour seen on the photo. */
  objeto?: string;
  color?: string;
}

export async function readProductPhoto(
  file: File,
  onProgress?: (percent: number, stage: "loading" | "reading") => void
): Promise<ProductPhotoRead> {
  const ocr = await readTextFromImage(file, onProgress);
  const barcodes = ocr.barcodes || [];
  const known = barcodes.find((b) => b.info?.title)?.info;
  const barcodeTitle = known ? [known.title, known.subtitle].filter(Boolean).join(" ") : "";
  const query = barcodeTitle || ocr.query || barcodes[0]?.code || "";
  return {
    title: barcodeTitle || ocr.query || "",
    query,
    extraQueries: [
      ...barcodes.map((b) => b.code),
      ...(barcodeTitle && ocr.query ? [ocr.query] : []),
      ...ocr.otherLines,
    ],
    barcodes,
    ocrText: ocr.text,
    details: ocr.otherLines.join(" · "),
    objeto: ocr.objeto || "",
    color: ocr.color || "",
  };
}

/** Looks for the read product in the collections (plain text, no AI). */
export async function checkPhotoOwnership(
  read: ProductPhotoRead,
  catalog: CatalogIndexEntry[]
): Promise<OwnershipCheckResult> {
  const res = await fetch("/api/check-ownership", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...langHeader() },
    body: JSON.stringify({
      queryText: read.query,
      extraQueries: read.extraQueries.filter(Boolean),
      barcodes: read.barcodes.map((b) => b.code),
      catalog,
    }),
  });
  const data = (await res.json()) as OwnershipCheckResult & { error?: string };
  if (!res.ok) throw new Error(data.error || t("Error comprobando tus colecciones."));
  return data;
}

