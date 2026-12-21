/**
 * iPhone photos (.HEIC / .HEIF): most browsers can't show or read them, so
 * they're turned into JPEG as soon as they're chosen. The converter is only
 * downloaded the first time a HEIC photo appears.
 */
import { t } from "./i18n";

/** File inputs: safe raster images plus HEIC/HEIF (excludes SVG). */
export const IMAGE_ACCEPT = "image/jpeg,image/png,image/webp,image/gif,image/avif,.heic,.heif";

const ALLOWED_RASTER_TYPES = new Set([
  "image/jpeg",
  "image/jpg",
  "image/png",
  "image/webp",
  "image/gif",
  "image/avif",
]);

export function isHeicFile(file: File): boolean {
  return /^image\/hei[cf](-sequence)?$/i.test(file.type) || /\.hei[cf]$/i.test(file.name);
}

/** Normalizes a MIME string to a safe raster image type (never SVG/HTML). */
export function safeClientRasterMime(raw: unknown): string {
  const m = String(raw ?? "image/jpeg")
    .toLowerCase()
    .split(";")[0]
    .trim()
    .replace("image/jpg", "image/jpeg");
  return ALLOWED_RASTER_TYPES.has(m) ? m : "image/jpeg";
}

/** True for safe raster photos and HEIC/HEIF (explicitly rejects SVG/XML). */
export function isImageFile(file: File): boolean {
  if (/\.svgz?$/i.test(file.name) || /svg/i.test(file.type)) return false;
  const mime = (file.type || "").toLowerCase().trim();
  if (ALLOWED_RASTER_TYPES.has(mime) || isHeicFile(file)) return true;
  return !mime && /\.(jpe?g|png|webp|gif|avif)$/i.test(file.name);
}

/** The same photo as JPEG when it's HEIC; any other image is returned as is. */
export async function toUsableImage(file: File): Promise<File> {
  if (!isHeicFile(file)) return file;
  try {
    const { heicTo } = await import("heic-to");
    const jpeg = await heicTo({ blob: file, type: "image/jpeg", quality: 0.92 });
    const name = file.name.replace(/\.hei[cf]$/i, "") + ".jpg";
    return new File([jpeg], name, { type: "image/jpeg", lastModified: file.lastModified });
  } catch {
    throw new Error(t("No se pudo convertir la foto HEIC «{name}».", { name: file.name }));
  }
}
