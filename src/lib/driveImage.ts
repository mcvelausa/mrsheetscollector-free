/** Helpers to show photos stored as links or =IMAGE(...) formulas in the sheets. */

/** URL inside a cell: a plain link or the one in =IMAGE("..."). */
export function cellUrl(value: string): string {
  const m = value.match(/^=IMAGE\(\s*"([^"]+)"/i);
  return (m ? m[1] : value).trim();
}

export function isImageFormula(value: string): boolean {
  return /^=IMAGE\(/i.test(value.trim());
}

export function driveFileId(url: string): string | null {
  return (
    url.match(/drive\.google\.com\/file\/d\/([\w-]+)/)?.[1] ||
    url.match(/drive\.google\.com\/(?:uc|open|thumbnail)\?(?:.*&)?id=([\w-]+)/)?.[1] ||
    url.match(/lh3\.googleusercontent\.com\/d\/([\w-]+)/)?.[1] ||
    null
  );
}

/**
 * Direct image link for a public Drive file. It works in <img> and in
 * Google Sheets =IMAGE(), unlike the old "uc?export=view" links.
 */
export function driveImageUrl(fileId: string, width?: number): string {
  return `https://lh3.googleusercontent.com/d/${fileId}${width ? `=w${width}` : ""}`;
}

/** Something an <img> can show: Drive links become their direct image. */
export function imageSrc(url: string, width = 400): string {
  const id = driveFileId(url);
  return id ? driveImageUrl(id, width) : url;
}
