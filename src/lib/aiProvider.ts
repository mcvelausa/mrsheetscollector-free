import { useEffect, useState } from "react";
import { authHeader } from "./apiAuth";
import { isOnline, OfflineError } from "./offline";
import { langHeader, t } from "./i18n";

/**
 * "google-account" = Gemini with your own Google account (sign-in token, no
 * API key). The server sees it as "google" plus the token.
 */
export type AiProviderId = "google" | "google-account" | "claude" | "gemma";

export interface AiProviderOption {
  id: AiProviderId;
  label: string;
  configured: boolean;
  supportsImages: boolean;
  supportsWebSearch: boolean;
}

export interface AiProvidersInfo {
  default: AiProviderId;
  /** false when the .env sets AI_PROVIDER_ASK=false */
  ask: boolean;
  providers: AiProviderOption[];
}

const STORAGE_KEY = "mrsheets:aiProvider";
const CHANGE_EVENT = "mrsheets:ai-provider-change";
const IDS: AiProviderId[] = ["google", "google-account", "claude", "gemma"];

function isProviderId(value: unknown): value is AiProviderId {
  return typeof value === "string" && (IDS as string[]).includes(value);
}

/** Provider chosen by the user, or null to let the server use its default. */
export function getSelectedAiProvider(): AiProviderId | null {
  try {
    const value = localStorage.getItem(STORAGE_KEY);
    return isProviderId(value) ? value : null;
  } catch {
    return null;
  }
}

export function setSelectedAiProvider(provider: AiProviderId): void {
  try {
    localStorage.setItem(STORAGE_KEY, provider);
  } catch {
    // ignore
  }
  window.dispatchEvent(new CustomEvent(CHANGE_EVENT, { detail: provider }));
}

/** Subscribes to provider changes made anywhere in the app. */
export function onAiProviderChange(
  listener: (provider: AiProviderId) => void
): () => void {
  const handler = (e: Event) => {
    const value = (e as CustomEvent).detail;
    if (isProviderId(value)) listener(value);
  };
  window.addEventListener(CHANGE_EVENT, handler);
  return () => window.removeEventListener(CHANGE_EVENT, handler);
}

/** JSON headers for /api/* calls, including the chosen AI provider. */
export function aiHeaders(): Record<string, string> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    ...langHeader(),
    ...authHeader(),
  };
  const provider = getSelectedAiProvider();
  if (provider === "google-account") {
    // Gemini with your Google account: the sign-in token goes along.
    headers["X-AI-Provider"] = "google";
    if (googleAccount) {
      headers["X-Google-Token"] = googleAccount.token;
      if (googleAccount.project) headers["X-Google-Project"] = googleAccount.project;
    }
  } else if (provider) {
    headers["X-AI-Provider"] = provider;
  }
  return headers;
}

// ---- Gemini with the user's Google account (no API key) ----

const GEMINI_ACCOUNT_KEY = "mrsheets:geminiAccount";
let googleAccount: { token: string; project: string } | null = null;

const GEMINI_ACCOUNT_EVENT = "mrsheets:gemini-account-change";
let geminiAccountReason: string | null = null;

export function isGeminiAccountReady(): boolean {
  try {
    return localStorage.getItem(GEMINI_ACCOUNT_KEY) === "1";
  } catch {
    return false;
  }
}

export interface GeminiAccountStatus {
  ready: boolean;
  /** Signed in with Google right now (there's a token to use). */
  signedIn: boolean;
  /** Why it can't be used (Google's answer), if it was checked and failed. */
  reason: string | null;
}

export function getGeminiAccountStatus(): GeminiAccountStatus {
  return { ready: isGeminiAccountReady(), signedIn: Boolean(googleAccount), reason: geminiAccountReason };
}

export function useGeminiAccountStatus(): GeminiAccountStatus {
  const [status, setStatus] = useState(getGeminiAccountStatus());
  useEffect(() => {
    const on = () => setStatus(getGeminiAccountStatus());
    window.addEventListener(GEMINI_ACCOUNT_EVENT, on);
    return () => window.removeEventListener(GEMINI_ACCOUNT_EVENT, on);
  }, []);
  return status;
}

/** Checks (free call) whether the signed-in account can use Gemini. */
async function checkGeminiAccount(): Promise<boolean> {
  if (!googleAccount) {
    geminiAccountReason = t("Inicia sesión con Google para usar Gemini con tu cuenta.");
    window.dispatchEvent(new Event(GEMINI_ACCOUNT_EVENT));
    return false;
  }
  if (!isOnline()) return isGeminiAccountReady();
  let ready = false;
  try {
    const res = await fetch("/api/gemini-account", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...authHeader(),
        "X-Google-Token": googleAccount.token,
        ...(googleAccount.project ? { "X-Google-Project": googleAccount.project } : {}),
      },
    });
    const data = (await res.json()) as { ok?: boolean; reason?: string; noProject?: boolean };
    ready = Boolean(res.ok && data.ok);
    // Works only without naming the project: stop sending it.
    if (ready && data.noProject && googleAccount) googleAccount = { ...googleAccount, project: "" };
    geminiAccountReason = ready
      ? null
      : data.reason === "local-only"
      ? t("El servidor está configurado para usar solo la IA local (AI_LOCAL_ONLY).")
      : data.reason || t("No se pudo comprobar Gemini con tu cuenta.");
  } catch {
    geminiAccountReason = t("No se pudo comprobar Gemini con tu cuenta.");
  }
  try {
    localStorage.setItem(GEMINI_ACCOUNT_KEY, ready ? "1" : "0");
  } catch {
    // ignore
  }
  providersRequest = null; // the list shows the new state
  window.dispatchEvent(new Event(GEMINI_ACCOUNT_EVENT));
  return ready;
}

/**
 * After signing in: remembers the Google token and checks whether the
 * account can use Gemini. If it can and no AI was chosen (or the app had
 * switched the AI off for lack of one), Gemini with your account is used.
 */
export async function connectGoogleAccountGemini(token: string | null, project: string): Promise<boolean> {
  googleAccount = token ? { token, project } : null;
  if (!token) {
    geminiAccountReason = null;
    providersRequest = null;
    try {
      localStorage.removeItem(GEMINI_ACCOUNT_KEY);
    } catch {
      // ignore
    }
    window.dispatchEvent(new Event(GEMINI_ACCOUNT_EVENT));
    return false;
  }
  window.dispatchEvent(new Event(GEMINI_ACCOUNT_EVENT));
  const wasReady = isGeminiAccountReady();
  const ready = await checkGeminiAccount();
  if (ready) {
    const current = getSelectedAiProvider();
    if (!wasReady && (current === null || !isAiEnabled())) setSelectedAiProvider("google-account");
    if (!isAiEnabled() && isAiAutoOff()) {
      setSelectedAiProvider("google-account");
      setAiEnabled(true);
    }
  }
  return ready;
}

/**
 * "Conectar mi cuenta" (⚙ Administración): asks Google for the Gemini
 * permission (a Google window, no new sign-in), checks it and selects it.
 */
export async function addGoogleAccountGemini(
  askPermission: () => Promise<string>,
  project: string
): Promise<boolean> {
  try {
    const token = await askPermission();
    googleAccount = { token, project };
  } catch (err) {
    geminiAccountReason = err instanceof Error ? err.message : String(err);
    window.dispatchEvent(new Event(GEMINI_ACCOUNT_EVENT));
    return false;
  }
  const ready = await checkGeminiAccount();
  if (ready) {
    setSelectedAiProvider("google-account");
    if (!isAiEnabled()) setAiEnabled(true);
  }
  return ready;
}

let providersRequest: Promise<AiProvidersInfo> | null = null;

/** Provider list from the server (shared by every caller on page load). */
export function fetchAiProviders(): Promise<AiProvidersInfo> {
  providersRequest ??= fetch("/api/ai-providers")
    .then((res) => {
      if (!res.ok) {
        throw new Error(
          t("No se pudieron cargar los proveedores de IA ({status}).", { status: res.status })
        );
      }
      return res.json() as Promise<AiProvidersInfo>;
    })
    .then((info) => {
      // "Gemini (mi cuenta)" goes right after Gemini, when the server can
      // use cloud AI (not with AI_LOCAL_ONLY).
      const google = info.providers.find((p) => p.id === "google");
      if (!google) return info;
      const account: AiProviderOption = {
        id: "google-account",
        label: t("Gemini con mi cuenta de Google"),
        configured: isGeminiAccountReady(),
        supportsImages: true,
        supportsWebSearch: true,
      };
      const providers = info.providers.flatMap((p) => (p.id === "google" ? [p, account] : [p]));
      return { ...info, providers };
    })
    .catch((err) => {
      providersRequest = null;
      throw err;
    });
  return providersRequest;
}

export const PROVIDER_SHORT_LABELS: Record<AiProviderId, string> = {
  google: "Gemini",
  "google-account": "Gemini (mi cuenta)",
  claude: "Claude",
  gemma: "IA local",
};

/** Why a provider can't be used right now, or null if it's ready. */
export function providerUnavailableReason(o: AiProviderOption): string | null {
  if (o.configured) return null;
  if (o.id === "google-account") return t("Sin conectar: pulsa «Conectar mi cuenta» en ⚙ Administración.");
  return o.id === "gemma"
    ? t("La IA local no está en marcha o no tiene ningún modelo.")
    : t("Falta la clave de API en el .env.");
}

// ---- AI activity (drives the animated ✨ in the top bar) ----

const BUSY_EVENT = "mrsheets:ai-busy-change";
let aiInFlight = 0;

export function isAiBusy(): boolean {
  return aiInFlight > 0;
}

/** Subscribes to "is any AI request running" changes. */
export function onAiBusyChange(listener: (busy: boolean) => void): () => void {
  const handler = () => listener(aiInFlight > 0);
  window.addEventListener(BUSY_EVENT, handler);
  return () => window.removeEventListener(BUSY_EVENT, handler);
}

function setInFlight(delta: number): void {
  aiInFlight = Math.max(0, aiInFlight + delta);
  window.dispatchEvent(new Event(BUSY_EVENT));
}

/** fetch() for endpoints that call the AI: adds provider headers and marks the AI as busy. */
export async function aiFetch(
  url: string,
  init: RequestInit = {}
): Promise<Response> {
  if (!isAiEnabled()) throw new AiDisabledError();
  assertAiAvailableOffline(url);
  setInFlight(1);
  try {
    const res = await fetch(url, {
      method: "POST",
      ...init,
      headers: { ...aiHeaders(), ...(init.headers as Record<string, string>) },
    });
    // Wait for the body too, so the indicator covers the whole call.
    const body = await res.arrayBuffer();
    return new Response(body, {
      status: res.status,
      statusText: res.statusText,
      headers: res.headers,
    });
  } finally {
    setInFlight(-1);
  }
}

// ---- Offline rules ----

/** Endpoints that always go to the internet (web image search, remote URLs). */
const INTERNET_ONLY_ENDPOINTS = ["/api/find-product-image", "/api/fetch-image-url"];

/** Cloud providers need internet; Gemma runs on this Mac. */
export function providerNeedsInternet(id: AiProviderId): boolean {
  return id !== "gemma";
}

/** Throws a clear error when an AI call can't work without internet. */
export function assertAiAvailableOffline(url: string): void {
  if (isOnline()) return;
  if (INTERNET_ONLY_ENDPOINTS.some((e) => url.startsWith(e))) {
    throw new OfflineError(t("Sin conexión: buscar imágenes en la web necesita internet."));
  }
  const provider = getSelectedAiProvider();
  if (!provider || providerNeedsInternet(provider)) {
    throw new OfflineError(
      t("Sin conexión: {name} necesita internet. Cambia a la IA local en ⚙ Administración o usa la búsqueda sin IA.", { name: provider ? PROVIDER_SHORT_LABELS[provider] : t("la IA en la nube") })
    );
  }
}

// ---- Master switch: AI on/off (⚙ Administración) ----

const AI_ENABLED_KEY = "mrsheets:aiEnabled";
const AI_ENABLED_EVENT = "mrsheets:ai-enabled-change";

export function isAiEnabled(): boolean {
  try {
    return localStorage.getItem(AI_ENABLED_KEY) !== "0";
  } catch {
    return true;
  }
}

/** Set when the app itself switched the AI off because none was ready. */
const AI_AUTO_OFF_KEY = "mrsheets:aiAutoOff";

/**
 * Turns the AI on or off. `auto`: the app does it by itself (no AI ready), so
 * it can turn it back on when one is ready; a choice made by the user in
 * ⚙ Administración is never undone automatically.
 */
export function setAiEnabled(enabled: boolean, auto = false): void {
  try {
    localStorage.setItem(AI_ENABLED_KEY, enabled ? "1" : "0");
    if (auto && !enabled) localStorage.setItem(AI_AUTO_OFF_KEY, "1");
    else localStorage.removeItem(AI_AUTO_OFF_KEY);
  } catch {
    // ignore
  }
  window.dispatchEvent(new Event(AI_ENABLED_EVENT));
}

/** True when the AI is off only because none was ready (not by the user). */
export function isAiAutoOff(): boolean {
  try {
    return localStorage.getItem(AI_AUTO_OFF_KEY) === "1";
  } catch {
    return false;
  }
}

export function useAiEnabled(): boolean {
  const [enabled, setEnabled] = useState(isAiEnabled());
  useEffect(() => {
    const handler = () => setEnabled(isAiEnabled());
    window.addEventListener(AI_ENABLED_EVENT, handler);
    return () => window.removeEventListener(AI_ENABLED_EVENT, handler);
  }, []);
  return enabled;
}

/** Thrown when an AI call is attempted with the AI switched off. */
export class AiDisabledError extends Error {
  constructor() {
    super(t("La IA está desactivada en ⚙ Administración."));
    this.name = "AiDisabledError";
  }
}
