/**
 * iPhone photos (.HEIC / .HEIF): most browsers can't show or read them, so
 * they're turned into JPEG as soon as they're chosen. The converter is only
 * downloaded the first time a HEIC photo appears.
 */
import { t } from "./i18n";

/** File inputs: images plus HEIC, which some browsers don't count as image/*. */
export const IMAGE_ACCEPT = "image/*,.heic,.heif";

export function isHeicFile(file: File): boolean {
  return /^image\/hei[cf](-sequence)?$/i.test(file.type) || /\.hei[cf]$/i.test(file.name);
}

/** True for anything that can be used as a photo (HEIC included). */
export function isImageFile(file: File): boolean {
  return file.type.startsWith("image/") || isHeicFile(file);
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
