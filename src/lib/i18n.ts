/**
 * Minimal i18n. Texts are written in Spanish (the source language) and wrapped
 * in t(); i18n.en.ts maps each Spanish text to English. A text without translation
 * is shown in Spanish, so nothing ever breaks.
 *
 *   t("Guardar")                         -> "Save"
 *   t("Se guardaron {n} productos", { n }) -> "{n} products were saved"
 */
import { createElement, Fragment, useEffect, useState, type ReactNode } from "react";
import { EN } from "./i18n.en";

export type Lang = "es" | "en";

const LANG_KEY = "mrsheets:lang";
const LANG_EVENT = "mrsheets:lang-change";

function detectLang(): Lang {
  try {
    const stored = localStorage.getItem(LANG_KEY);
    if (stored === "es" || stored === "en") return stored;
  } catch {
    // ignore
  }
  return typeof navigator !== "undefined" &&
    navigator.language?.toLowerCase().startsWith("es")
    ? "es"
    : "en";
}

let current: Lang = detectLang();
if (typeof document !== "undefined") document.documentElement.lang = current;

export function getLang(): Lang {
  return current;
}

export function setLang(lang: Lang): void {
  current = lang;
  try {
    localStorage.setItem(LANG_KEY, lang);
  } catch {
    // ignore
  }
  document.documentElement.lang = lang;
  window.dispatchEvent(new Event(LANG_EVENT));
}

/** Re-renders the caller when the language changes. */
export function useLang(): Lang {
  const [lang, setLangState] = useState(current);
  useEffect(() => {
    const handler = () => setLangState(current);
    window.addEventListener(LANG_EVENT, handler);
    return () => window.removeEventListener(LANG_EVENT, handler);
  }, []);
  return lang;
}

/** Translates a Spanish text into the current language. */
export function t(
  es: string,
  vars?: Record<string, string | number>
): string {
  const text = current === "en" ? EN[es] ?? es : es;
  return vars
    ? text.replace(/\{(\w+)\}/g, (m, k) => (k in vars ? String(vars[k]) : m))
    : text;
}

/**
 * Like t(), but the variables can be JSX (bold text, links...), so a whole
 * sentence is translated at once and the word order can change:
 *   tj("Se van a guardar {n} productos", { n: <strong>{count}</strong> })
 */
export function tj(es: string, vars: Record<string, ReactNode>): ReactNode {
  const text = current === "en" ? EN[es] ?? es : es;
  const parts = text.split(/\{(\w+)\}/);
  return parts.map((part, i) =>
    i % 2 === 1
      ? createElement(Fragment, { key: i }, part in vars ? vars[part] : `{${part}}`)
      : part
  );
}

/** Locale for dates and numbers. */
export function locale(): string {
  return current === "en" ? "en" : "es";
}

/** Header sent to the server so its messages come back in the same language. */
export function langHeader(): Record<string, string> {
  return { "X-Lang": current };
}
