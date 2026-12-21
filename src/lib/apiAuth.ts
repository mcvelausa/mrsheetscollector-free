import { langHeader } from "./i18n";
import { OFFLINE_TOKEN } from "./offline";

let currentApiToken: string | null = null;

export function setApiAuthToken(token: string | null): void {
  currentApiToken = token && token !== OFFLINE_TOKEN ? token : null;
}

export function getApiAuthToken(): string | null {
  return currentApiToken;
}

/** Authorization header for /api/* calls when signed in with Google. */
export function authHeader(): Record<string, string> {
  return currentApiToken ? { Authorization: `Bearer ${currentApiToken}` } : {};
}

/** Standard JSON + language + auth headers for /api/* calls. */
export function apiJsonHeaders(): Record<string, string> {
  return {
    "Content-Type": "application/json",
    ...langHeader(),
    ...authHeader(),
  };
}
