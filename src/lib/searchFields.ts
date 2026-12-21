/**
 * "Buscar por" (⚙ Administración): the columns «¿Lo tengo?» searches,
 * separated by commas. Not set = every column (except the OCR text).
 */
import { useEffect, useState } from "react";

const KEY = "mrsheets:searchFields";
const HEADERS_KEY = "mrsheets:catalogHeaders";
const EVENT = "mrsheets:search-fields-change";
const OCR_COLUMN = /^\s*(ocr|texto\s*le[ií]do)\b/i;

function read(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function split(text: string): string[] {
  return [...new Set(text.split(",").map((s) => s.trim()).filter(Boolean))];
}

/** The columns your Sheets have (saved when «¿Lo tengo?» loads the catalog). */
export function getCatalogHeaders(): string[] {
  try {
    const parsed = JSON.parse(read(HEADERS_KEY) || "[]") as unknown;
    return Array.isArray(parsed)
      ? parsed.filter((x): x is string => typeof x === "string" && Boolean(x.trim()))
      : [];
  } catch {
    return [];
  }
}

export function clearSearchFieldsMetadata(): void {
  try {
    localStorage.removeItem(KEY);
    localStorage.removeItem(HEADERS_KEY);
  } catch {
    // ignore
  }
  window.dispatchEvent(new Event(EVENT));
}

/** Remembers the catalog's columns, to show them in ⚙ Administración. */
export function rememberCatalogHeaders(catalog: Array<{ campos?: Record<string, string> }>): void {
  const seen = new Map<string, string>();
  for (const item of catalog) {
    for (const k of Object.keys(item.campos ?? {})) {
      const name = k.trim();
      if (!name || OCR_COLUMN.test(name)) continue;
      const key = name.toLowerCase();
      if (!seen.has(key)) seen.set(key, name);
    }
  }
  if (seen.size === 0) return;
  const list = [...seen.values()];
  if (JSON.stringify(list) === JSON.stringify(getCatalogHeaders())) return;
  try {
    localStorage.setItem(HEADERS_KEY, JSON.stringify(list));
  } catch {
    // ignore
  }
  window.dispatchEvent(new Event(EVENT));
}

/** The columns to search, or null for all of them. */
export function getSearchFields(): string[] | null {
  const text = read(KEY);
  if (text === null) return null;
  const list = split(text);
  return list.length > 0 ? list : null; // empty field = every column
}

/** The text of the field: what you typed, or every column if not set. */
function currentText(): string {
  return read(KEY) ?? getCatalogHeaders().join(", ");
}

export function useSearchFieldsText(): {
  text: string;
  setText: (text: string) => void;
  /** Back to "every column" (also the new ones). */
  reset: () => void;
  isAll: boolean;
} {
  const [text, setState] = useState(currentText());
  const [isAll, setIsAll] = useState(read(KEY) === null);
  useEffect(() => {
    const on = () => {
      setState(currentText());
      setIsAll(read(KEY) === null);
    };
    window.addEventListener(EVENT, on);
    return () => window.removeEventListener(EVENT, on);
  }, []);
  const save = (value: string | null) => {
    try {
      if (value === null) localStorage.removeItem(KEY);
      else localStorage.setItem(KEY, value);
    } catch {
      // ignore
    }
    window.dispatchEvent(new Event(EVENT));
  };
  return { text, setText: (v) => save(v), reset: () => save(null), isAll };
}
