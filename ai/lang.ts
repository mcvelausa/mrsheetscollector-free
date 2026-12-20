import { AsyncLocalStorage } from "node:async_hooks";

export type ServerLang = "es" | "en";

/** Holds the UI language of the request being served (from the X-Lang header). */
export const langStore = new AsyncLocalStorage<ServerLang>();

export function requestLang(): ServerLang {
  return langStore.getStore() ?? "es";
}

/** Picks the Spanish or English message for the current request. */
export function L(es: string, en: string): string {
  return requestLang() === "en" ? en : es;
}
