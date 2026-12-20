import { aiFetch } from "./aiProvider";
import { langHeader, t } from "./i18n";
import { readTextFromImage, type OcrResult } from "./ocr";
import { findSupplier, getSuppliers } from "./suppliers";

export type SuggestTarget = "name" | "description" | "objeto" | "color" | "proveedor" | "ean13" | "code128";

/** Name columns ("Nombre", "Título"...) and description columns. */
export const NAME_HEADER = /^\s*(nombre|t[ií]tulo|title|name|producto)\b/i;
export const DESCRIPTION_HEADER = /^\s*(descripci[oó]n|description|desc\.?)\b/i;
export const OBJECT_HEADER = /^\s*(tipo\s*de\s*)?objeto\b/i;
export const COLOR_HEADER = /^\s*colou?r\b/i;
export const SUPPLIER_HEADER = /^\s*(proveedor(es)?|supplier|vendor|tienda|store)\b/i;
/** "EAN13", "EAN-13", "EAN", "GTIN", "UPC" columns. */
export const EAN13_HEADER = /^\s*(ean\s*-?\s*(13)?|gtin\s*-?\s*(13)?|upc)\s*$/i;
/** "CODE128", "Code 128", "Código 128" columns. */
export const CODE128_HEADER = /^\s*(code|c[oó]digo)\s*-?\s*128\s*$/i;

/** Which suggestion a column gets (name, description, object type, colour), if any. */
export function suggestTargetFor(header: string): SuggestTarget | null {
  if (NAME_HEADER.test(header)) return "name";
  if (DESCRIPTION_HEADER.test(header)) return "description";
  if (OBJECT_HEADER.test(header)) return "objeto";
  if (COLOR_HEADER.test(header)) return "color";
  if (SUPPLIER_HEADER.test(header)) return "proveedor";
  if (EAN13_HEADER.test(header)) return "ean13";
  if (CODE128_HEADER.test(header)) return "code128";
  return null;
}

/** Suggested only with the local libraries, even when the AI is on. */
export function alwaysLocal(target: SuggestTarget): boolean {
  return target === "proveedor";
}

/** Every field can also be suggested without AI, with the local libraries. */
export function canSuggestLocally(_target: SuggestTarget): boolean {
  return true;
}

/** Photo made smaller (max 1280 px, JPEG) and as base64, to send to the AI. */
export async function blobToSmallBase64(blob: Blob): Promise<{ data: string; mimeType: string }> {
  const bitmap = await createImageBitmap(blob);
  const scale = Math.min(1, 1280 / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  canvas.getContext("2d")!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  const url = canvas.toDataURL("image/jpeg", 0.85);
  return { data: url.slice(url.indexOf(",") + 1), mimeType: "image/jpeg" };
}

export interface SuggestInput {
  /** Every field of the product (header → value). */
  fields: Record<string, string>;
  /** What the field has now. */
  current: string;
  /** The product's photo, if it is at hand. */
  photo?: Blob | null;
  /** Or a public link to it (the server downloads it). */
  photoUrl?: string;
}

/** Asks the AI for a name or a description from all the product's fields and its photo. */
export async function suggestWithAi(target: SuggestTarget, input: SuggestInput): Promise<string> {
  let image: { data: string; mimeType: string } | null = null;
  if (input.photo) {
    try {
      image = await blobToSmallBase64(input.photo);
    } catch {
      image = null;
    }
  }
  const res = await aiFetch("/api/suggest-name", {
    body: JSON.stringify({
      target,
      fields: input.fields,
      currentName: input.current,
      ...(image
        ? { imageBase64: image.data, mimeType: image.mimeType }
        : input.photoUrl && /^https?:/i.test(input.photoUrl)
        ? { imageUrl: input.photoUrl }
        : {}),
    }),
  });
  const data = (await res.json()) as { name?: string; error?: string };
  if (isBarcodeTarget(target)) {
    // The AI may misread a digit: a wrong EAN-13 (bad check digit) or no
    // code at all → the barcode reader on the device tries instead.
    const code = (data.name || "").replace(/\s+/g, "");
    if (res.ok && code && code !== "-" && (target !== "ean13" || isValidEan13(code))) return code;
    if (input.photo) return localBarcode(target, input);
  }
  if (!res.ok || !data.name) throw new Error(data.error || t("No se pudo proponer el texto con IA."));
  return data.name;
}

// ---- Barcodes (EAN-13, Code 128) ----

export function isBarcodeTarget(target: SuggestTarget): target is "ean13" | "code128" {
  return target === "ean13" || target === "code128";
}

/** 13 digits with a correct check digit. */
export function isValidEan13(code: string): boolean {
  if (!/^\d{13}$/.test(code)) return false;
  const sum = [...code.slice(0, 12)].reduce((acc, d, i) => acc + Number(d) * (i % 2 ? 3 : 1), 0);
  return (10 - (sum % 10)) % 10 === Number(code[12]);
}

/** The code of that kind on the photo, read with the barcode library (no AI). */
async function localBarcode(target: "ean13" | "code128", input: SuggestInput): Promise<string> {
  if (!input.photo) throw new Error(t("Hace falta la foto del producto para leer el código."));
  const { readBarcodesInBrowser } = await import("./browserBarcodes");
  const pick = (found: Array<{ code: string; format: string }>): string | null => {
    for (const b of found) {
      const format = b.format.replace(/[^a-z0-9]/gi, "").toLowerCase();
      if (target === "code128" && format === "code128") return b.code;
      if (target === "ean13") {
        if (format === "ean13" && isValidEan13(b.code)) return b.code;
        // UPC-A (12 digits) is the same code with a 0 in front.
        if (format === "upca" && isValidEan13(`0${b.code}`)) return `0${b.code}`;
      }
    }
    return null;
  };
  const found = pick(await readBarcodesInBrowser(input.photo, []));
  if (found) return found;
  if (target === "ean13") {
    // The bars can't be read (blurry, cut): the 13 digits printed under them.
    const read = await readPhotoLocally(input.photo).catch(() => null);
    const digits = read?.text.match(/\d[\d\s]{11,20}\d/g) ?? [];
    for (const d of digits) {
      const code = d.replace(/\s/g, "");
      for (let i = 0; i + 13 <= code.length; i++) {
        if (isValidEan13(code.slice(i, i + 13))) return code.slice(i, i + 13);
      }
    }
  }
  throw new Error(
    target === "ean13"
      ? t("No se encontró ningún código EAN-13 en la foto.")
      : t("No se encontró ningún código CODE128 en la foto.")
  );
}

const SIZE_RE = /\b\d+(?:[.,]\d+)?\s?(?:ml|cl|l|g|gr|kg|mg|oz|fl\.?\s?oz|mm|cm|m|uds?|pcs?)\b/i;
const OTHER_FIELDS_SKIP = /ocr|texto\s*le[ií]do|stock|existencias|cantidad|unidades|pvp|precio|coste|costo|cost|ean|isbn|upc|gtin|code\s*-?\s*128|c[oó]digo|fecha|date|foto|imagen|image|url|vista\s*previa|preview|miniatura|^id$/i;

/** "HYDRA KISS lip oil" → "Hydra Kiss Lip Oil" (only when the text is all upper or all lower case). */
function tidyCase(text: string): string {
  const clean = text.replace(/\s+/g, " ").trim();
  if (clean !== clean.toUpperCase() && clean !== clean.toLowerCase()) return clean;
  return clean
    .toLowerCase()
    .replace(/(^|[\s\-/(])(\p{L})/gu, (_m, p: string, c: string) => p + c.toUpperCase())
    .replace(/\b(\d+)\s?(Ml|Cl|L|G|Gr|Kg|Mg|Oz|Mm|Cm)\b/g, (_m, n: string, u: string) => `${n}${u.toLowerCase()}`);
}

function fieldValue(fields: Record<string, string>, re: RegExp): string {
  const key = Object.keys(fields).find((k) => re.test(k));
  return key ? String(fields[key] ?? "").trim() : "";
}

/** OCR + barcodes + object/colour of the photo with the local libraries (no AI). */
async function readPhotoLocally(photo: Blob): Promise<OcrResult> {
  const file = photo instanceof File ? photo : new File([photo], "foto.jpg", { type: photo.type || "image/jpeg" });
  return readTextFromImage(file);
}

/** Name without AI: the barcode's product, or the biggest text on the photo, plus its size. */
async function localName(input: SuggestInput): Promise<string> {
  if (!input.photo) throw new Error(t("Hace falta la foto del producto para sugerirlo sin IA."));
  const read = await readPhotoLocally(input.photo);
  const known = read.barcodes?.find((b) => b.info?.title)?.info;
  let name = known
    ? [known.brand && !known.title.toLowerCase().includes(known.brand.toLowerCase()) ? known.brand : "", known.title, known.subtitle]
        .filter(Boolean)
        .join(" ")
    : read.query;
  name = tidyCase(name || "");
  if (!name) throw new Error(t("No se pudo leer texto en la foto para proponer un nombre."));
  const size = (read.text.match(SIZE_RE) || Object.values(input.fields).join(" ").match(SIZE_RE))?.[0];
  if (size && !name.toLowerCase().replace(/\s/g, "").includes(size.toLowerCase().replace(/\s/g, ""))) {
    name = `${name} ${size.replace(/\s/g, "").toLowerCase()}`;
  }
  return name;
}

/** Description without AI: a sentence built from the row's fields (and the photo, if any). */
async function localDescription(input: SuggestInput): Promise<string> {
  const f = input.fields;
  let objeto = fieldValue(f, OBJECT_HEADER);
  let color = fieldValue(f, COLOR_HEADER);
  let name = fieldValue(f, NAME_HEADER);
  let text = Object.values(f).join(" ");
  if (input.photo && (!objeto || !color || !name)) {
    const read = await readPhotoLocally(input.photo).catch(() => null);
    if (read) {
      objeto ||= read.objeto || "";
      color ||= read.color || "";
      name ||= tidyCase(read.query || "");
      text += ` ${read.text}`;
    }
  }
  if (!objeto && !name && !color) {
    throw new Error(t("No hay datos suficientes para escribir una descripción sin IA."));
  }
  const parts: string[] = [];
  let first = objeto || t("Producto");
  if (name && name.toLowerCase() !== objeto.toLowerCase()) first += ` «${name}»`;
  if (color) first += ` ${t("en color {color}", { color: color.toLowerCase() })}`;
  const size = text.match(SIZE_RE)?.[0];
  if (size && !(name || "").toLowerCase().includes(size.toLowerCase())) {
    first += `, ${t("formato {size}", { size: size.replace(/\s/g, "").toLowerCase() })}`;
  }
  parts.push(`${first}.`);
  // Other short fields (brand, publisher, year...) as "Campo: valor".
  for (const [k, v] of Object.entries(f)) {
    const value = String(v ?? "").trim();
    if (!value || value.length > 60 || /^(=|https?:)/i.test(value)) continue;
    if (OTHER_FIELDS_SKIP.test(k) || NAME_HEADER.test(k) || DESCRIPTION_HEADER.test(k)) continue;
    if (OBJECT_HEADER.test(k) || COLOR_HEADER.test(k)) continue;
    parts.push(`${k.trim()}: ${value}.`);
  }
  return parts.join(" ");
}

/**
 * The supplier (⚙ Administración list) whose name is on the photo: price tag,
 * label… read with the local text reader. Without a photo, the row's texts
 * (e.g. its OCR column) are searched.
 */
async function localSupplier(input: SuggestInput): Promise<string> {
  const suppliers = getSuppliers();
  if (suppliers.length === 0) {
    throw new Error(t("Escribe tus proveedores en ⚙ Administración (separados por comas)."));
  }
  let text = "";
  if (input.photo) {
    const file =
      input.photo instanceof File ? input.photo : new File([input.photo], "foto.jpg", { type: input.photo.type || "image/jpeg" });
    const read = await readTextFromImage(file);
    text = read.text;
  }
  const found =
    findSupplier(text, suppliers) ??
    // Also the texts already in the row (OCR column…).
    findSupplier(Object.values(input.fields).join("\n"), suppliers);
  if (!found) {
    throw new Error(
      input.photo
        ? t("No se ve ningún proveedor de tu lista en la foto ({list}).", { list: suppliers.join(", ") })
        : t("Hace falta la foto del producto para sugerirlo sin IA.")
    );
  }
  return found;
}

/** Object type or colour from the photo with the local model on the server (no AI). */
export async function suggestLocally(target: SuggestTarget, input: SuggestInput): Promise<string> {
  if (target === "proveedor") return localSupplier(input);
  if (isBarcodeTarget(target)) return localBarcode(target, input);
  if (target === "name") return localName(input);
  if (target === "description") return localDescription(input);
  if (!input.photo) throw new Error(t("Hace falta la foto del producto para sugerirlo sin IA."));
  const image = await blobToSmallBase64(input.photo);
  const res = await fetch("/api/describe-photo", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...langHeader() },
    body: JSON.stringify({
      imageBase64: image.data,
      // The texts of the row help ("lip oil", "ISBN"...).
      text: Object.values(input.fields).join("\n"),
    }),
  });
  const data = (await res.json().catch(() => ({}))) as { objeto?: string; color?: string; error?: string };
  if (!res.ok) throw new Error(data.error || t("No se pudo reconocer la foto."));
  const value = target === "color" ? data.color : data.objeto;
  if (!value) {
    throw new Error(
      target === "color"
        ? t("No se pudo reconocer el color en la foto.")
        : t("No se pudo reconocer el tipo de objeto en la foto.")
    );
  }
  return value;
}
