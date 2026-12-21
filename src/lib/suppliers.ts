/**
 * Your suppliers (⚙ Administración, separated by commas). The "Proveedor"
 * column is suggested by finding one of these names on the product's photo
 * (price tag, label) with the local text reader: no AI.
 */
import { useEffect, useState } from "react";

const KEY = "mrsheets:suppliers";
const EVENT = "mrsheets:suppliers-change";
export const DEFAULT_SUPPLIERS = "proveedor1, proveedor2, proveedor3";

/** The list as typed (text with commas). */
export function getSuppliersText(): string {
  try {
    return localStorage.getItem(KEY) ?? DEFAULT_SUPPLIERS;
  } catch {
    return DEFAULT_SUPPLIERS;
  }
}

export function setSuppliersText(text: string): void {
  try {
    localStorage.setItem(KEY, text);
  } catch {
    // ignore
  }
  window.dispatchEvent(new Event(EVENT));
}

export function clearSuppliers(): void {
  try {
    localStorage.removeItem(KEY);
  } catch {
    // ignore
  }
  window.dispatchEvent(new Event(EVENT));
}

export function getSuppliers(): string[] {
  return [...new Set(getSuppliersText().split(",").map((s) => s.trim()).filter(Boolean))];
}

export function useSuppliersText(): [string, (text: string) => void] {
  const [text, setText] = useState(getSuppliersText());
  useEffect(() => {
    const on = () => setText(getSuppliersText());
    window.addEventListener(EVENT, on);
    return () => window.removeEventListener(EVENT, on);
  }, []);
  return [text, setSuppliersText];
}

/** Capitals, no accents; words split on anything that isn't a letter/digit. */
function words(text: string): string[] {
  return text
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toUpperCase()
    .split(/[^A-Z0-9]+/)
    .filter(Boolean);
}

/**
 * The supplier whose name appears in the text. Spaces, dots and dashes don't
 * matter ("A.B. STORE" = "AB-STORE"). It must start at a word, and short names
 * (ACME) must be a whole word, so "ACMES" isn't ACME.
 */
export function findSupplier(text: string, suppliers = getSuppliers()): string | null {
  const tokens = words(text);
  let best: { name: string; len: number; pos: number } | null = null;
  for (const name of suppliers) {
    const target = words(name).join("");
    if (!target) continue;
    for (let i = 0; i < tokens.length; i++) {
      let joined = "";
      let ok = false;
      for (let j = i; j < tokens.length && joined.length < target.length; j++) {
        joined += tokens[j];
        if (joined.length >= target.length) {
          ok = target.length <= 4 ? joined === target : joined.startsWith(target);
        }
      }
      if (ok) {
        // The longest name wins; if equal, the one seen first.
        if (!best || target.length > best.len || (target.length === best.len && i < best.pos)) {
          best = { name, len: target.length, pos: i };
        }
        break;
      }
    }
  }
  return best?.name ?? null;
}

/** The suppliers as a list, kept up to date when ⚙ Administración changes. */
export function useSuppliers(): string[] {
  const [text] = useSuppliersText();
  return [...new Set(text.split(",").map((s) => s.trim()).filter(Boolean))];
}
