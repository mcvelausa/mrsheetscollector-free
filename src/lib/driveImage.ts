/** Helpers to show photos stored as links or =IMAGE(...) formulas in the sheets. */

/** Returns the trimmed http(s) URL, or "" if malformed or using an unsafe scheme (e.g. javascript:). */
export function safeExternalHref(raw: string | undefined | null): string {
  const trimmed = String(raw ?? "").trim();
  if (!trimmed || /[\x00-\x1f\s]/.test(trimmed)) return "";
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return "";
    if (parsed.username || parsed.password) return "";
    return trimmed;
  } catch {
    return "";
  }
}

/** True only for a clean =IMAGE("https://...") formula with no trailing expression injection. */
export function isSafeImageFormula(value: string): boolean {
  return /^\s*=IMAGE\(\s*"https:\/\/[^"\s\x00-\x1f]+"\s*(?:,\s*[1-4]\s*(?:,\s*\d+\s*,\s*\d+\s*)?)?\)\s*$/i.test(
    value
  );
}

/** Builds a safe =IMAGE("...") formula for Google Sheets, or "" if the URL is not a clean https link. */
export function buildImageFormula(rawUrl: string | undefined | null): string {
  const safe = safeExternalHref(rawUrl);
  if (!safe || !/^https:\/\//i.test(safe) || safe.includes('"')) return "";
  return `=IMAGE("${safe}")`;
}

const FORMULA_TRIGGER_RE = /^[\s\uFEFF\u200B-\u200D\u2060]*[=+\-@|＝＋－＠]/;

/**
 * Escapes untrusted text before sending to Google Sheets with valueInputOption=USER_ENTERED
 * so leading =, +, -, @, |, fullwidth variants or control/zero-width chars cannot execute formulas.
 */
export function sanitizeSheetCell(value: string | number): string | number {
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : "";
  }
  const str = String(value ?? "");
  if (!str) return "";
  if (isSafeImageFormula(str)) return str.trim();
  if (str.startsWith("'")) return str;
  if (FORMULA_TRIGGER_RE.test(str) || /^[\x00-\x1f]/.test(str)) {
    return `'${str}`;
  }
  return str;
}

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
