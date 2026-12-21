import { initializeApp, getApps } from "firebase/app";
import {
  getAuth,
  signInWithPopup,
  GoogleAuthProvider,
  onAuthStateChanged,
  type Auth,
  type User,
} from "firebase/auth";
import { setApiAuthToken } from "./apiAuth";
import { t } from "./i18n";

export interface AuthUser {
  email: string | null;
  displayName: string | null;
}

interface GisTokenResponse {
  access_token?: string;
  error?: string;
  error_description?: string;
}

interface GisTokenClient {
  requestAccessToken: (overrideConfig?: { prompt?: string }) => void;
}

interface RuntimeClientConfig {
  firebase: {
    projectId: string;
    appId: string;
    apiKey: string;
    authDomain: string;
    storageBucket: string;
    messagingSenderId: string;
    measurementId: string;
  };
  oAuthClientId: string;
}

declare global {
  interface Window {
    google?: {
      accounts?: {
        oauth2?: {
          initTokenClient: (config: {
            client_id: string;
            scope: string;
            callback: (response: GisTokenResponse) => void;
            error_callback?: (error: { type?: string; message?: string }) => void;
          }) => GisTokenClient;
          revoke?: (token: string, done?: () => void) => void;
        };
      };
    };
  }
}

export const WORKSPACE_SCOPES = [
  "openid",
  "https://www.googleapis.com/auth/userinfo.email",
  "https://www.googleapis.com/auth/spreadsheets",
  "https://www.googleapis.com/auth/drive.file",
  // drive.file only shows files this app created; listing the names of every
  // Sheet in the MrSheetsCollector folder (made by hand, copied...) needs this.
  "https://www.googleapis.com/auth/drive.metadata.readonly",
  // Gemini with your own Google account (no API key): used only if the
  // Generative Language API is enabled in this app's Google Cloud project.
  "https://www.googleapis.com/auth/generative-language.retriever",
] as const;

let resolvedConfig: RuntimeClientConfig | null = null;
let configPromise: Promise<RuntimeClientConfig> | null = null;
let authInstance: Auth | null = null;

const EMPTY_CONFIG: RuntimeClientConfig = {
  firebase: {
    projectId: "",
    appId: "",
    apiKey: "",
    authDomain: "",
    storageBucket: "",
    messagingSenderId: "",
    measurementId: "",
  },
  oAuthClientId: "",
};

async function loadClientConfig(): Promise<RuntimeClientConfig> {
  if (resolvedConfig) return resolvedConfig;
  configPromise ??= fetch("/api/client-config")
    .then(async (res) => {
      if (!res.ok) return EMPTY_CONFIG;
      const data = (await res.json()) as Partial<RuntimeClientConfig>;
      resolvedConfig = {
        firebase: { ...EMPTY_CONFIG.firebase, ...(data.firebase ?? {}) },
        oAuthClientId: String(data.oAuthClientId ?? "").trim(),
      };
      return resolvedConfig;
    })
    .catch(() => EMPTY_CONFIG)
    .finally(() => {
      configPromise = null;
    });
  return configPromise;
}

function getFirebaseAuth(): Auth | null {
  if (authInstance) return authInstance;
  const fb = resolvedConfig?.firebase;
  if (!fb?.apiKey || !fb.projectId) return null;
  try {
    const app = getApps().length > 0 ? getApps()[0] : initializeApp(fb);
    authInstance = getAuth(app);
    return authInstance;
  } catch {
    return null;
  }
}

/** Google Cloud project of the sign-in (where Gemini's free quota is used). */
export function getGoogleProjectId(): string {
  return resolvedConfig?.firebase.projectId ?? "";
}

const provider = new GoogleAuthProvider();
for (const scope of WORKSPACE_SCOPES) {
  provider.addScope(scope);
}

// Firebase errors caused by project configuration (e.g. the current host is not
// in Firebase Auth's "Authorized domains"). When one happens we switch to the
// Google Identity Services flow on the *next* click, because opening a popup
// after an awaited Firebase failure loses the user gesture and gets blocked.
const FIREBASE_CONFIG_ERRORS = new Set([
  "auth/unauthorized-domain",
  "auth/operation-not-allowed",
  "auth/invalid-api-key",
  "auth/configuration-not-found",
]);
const PREFER_GIS_KEY = "mrsheets:preferGisSignIn";

function shouldPreferGis(): boolean {
  try {
    return sessionStorage.getItem(PREFER_GIS_KEY) === "1";
  } catch {
    return false;
  }
}

function setPreferGis(): void {
  try {
    sessionStorage.setItem(PREFER_GIS_KEY, "1");
  } catch {
    // ignore
  }
}

let isSigningIn = false;
let cachedAccessToken: string | null = null;
let cachedUser: AuthUser | null = null;

export const initAuth = (
  onAuthSuccess?: (user: AuthUser, token: string) => void,
  onAuthFailure?: () => void
): (() => void) => {
  let cancelled = false;
  let unsubFirebase: (() => void) | null = null;

  void loadClientConfig().then(() => {
    if (cancelled) return;
    const auth = getFirebaseAuth();
    if (!auth) {
      if (cachedAccessToken && cachedUser) {
        setApiAuthToken(cachedAccessToken);
        onAuthSuccess?.(cachedUser, cachedAccessToken);
      } else if (!isSigningIn) {
        cachedAccessToken = null;
        cachedUser = null;
        setApiAuthToken(null);
        onAuthFailure?.();
      }
      return;
    }

    unsubFirebase = onAuthStateChanged(auth, (user: User | null) => {
      if (cachedAccessToken && (user || cachedUser)) {
        setApiAuthToken(cachedAccessToken);
        onAuthSuccess?.(
          user
            ? { email: user.email, displayName: user.displayName }
            : cachedUser!,
          cachedAccessToken
        );
        return;
      }

      if (!isSigningIn) {
        cachedAccessToken = null;
        cachedUser = null;
        setApiAuthToken(null);
        onAuthFailure?.();
      }
    });
  });

  return () => {
    cancelled = true;
    unsubFirebase?.();
  };
};

async function fetchDriveUserProfile(accessToken: string): Promise<AuthUser> {
  try {
    const res = await fetch(
      "https://www.googleapis.com/drive/v3/about?fields=user(displayName,emailAddress)",
      {
        headers: { Authorization: `Bearer ${accessToken}` },
      }
    );
    if (res.ok) {
      const data = (await res.json()) as {
        user?: { displayName?: string; emailAddress?: string };
      };
      return {
        email: data.user?.emailAddress ?? null,
        displayName: data.user?.displayName ?? null,
      };
    }
  } catch {
    // Non-fatal
  }
  return { email: null, displayName: t("Cuenta de Google") };
}

function loadGisScript(): Promise<void> {
  if (window.google?.accounts?.oauth2) {
    return Promise.resolve();
  }
  return new Promise((resolve, reject) => {
    const existing = document.querySelector<HTMLScriptElement>(
      'script[src="https://accounts.google.com/gsi/client"]'
    );
    if (existing) {
      existing.addEventListener("load", () => resolve(), { once: true });
      existing.addEventListener(
        "error",
        () => reject(new Error(t("No se pudo cargar Google Identity Services."))),
        { once: true }
      );
      return;
    }
    const script = document.createElement("script");
    script.src = "https://accounts.google.com/gsi/client";
    script.async = true;
    script.defer = true;
    script.onload = () => resolve();
    script.onerror = () =>
      reject(new Error(t("No se pudo cargar Google Identity Services.")));
    document.head.appendChild(script);
  });
}

export async function googleSignInDirect(): Promise<{
  user: AuthUser;
  accessToken: string;
}> {
  if (!resolvedConfig) await loadClientConfig();
  const clientId = resolvedConfig?.oAuthClientId || "";
  if (!clientId) {
    throw new Error(t("Falta oAuthClientId en la configuración de Google."));
  }

  if (!window.google?.accounts?.oauth2) {
    await loadGisScript();
  }

  const oauth2 = window.google?.accounts?.oauth2;
  if (!oauth2) {
    throw new Error(t("Google Identity Services no está disponible todavía."));
  }

  isSigningIn = true;
  try {
    const accessToken = await new Promise<string>((resolve, reject) => {
      const client = oauth2.initTokenClient({
        client_id: clientId,
        scope: WORKSPACE_SCOPES.join(" "),
        callback: (resp) => {
          if (resp.error || !resp.access_token) {
            reject(
              new Error(
                resp.error_description ||
                  resp.error ||
                  t("No se recibió token de acceso de Google.")
              )
            );
            return;
          }
          resolve(resp.access_token);
        },
        error_callback: (err) => {
          reject(
            new Error(
              err.message ||
                err.type ||
                t("Se bloqueó o cerró la ventana de inicio de sesión.")
            )
          );
        },
      });
      client.requestAccessToken({ prompt: "consent" });
    });

    const profile = await fetchDriveUserProfile(accessToken);
    cachedAccessToken = accessToken;
    cachedUser = profile;
    setApiAuthToken(accessToken);
    return { user: profile, accessToken };
  } finally {
    isSigningIn = false;
  }
}

export const googleSignIn = async (): Promise<{
  user: AuthUser;
  accessToken: string;
}> => {
  const hasGisClient = Boolean(resolvedConfig?.oAuthClientId);
  const auth = getFirebaseAuth();

  // If Firebase is not configured on the server, use direct Google OAuth when available.
  if (!auth) {
    if (hasGisClient) return googleSignInDirect();
    await loadClientConfig();
    const retryAuth = getFirebaseAuth();
    if (!retryAuth) {
      if (resolvedConfig?.oAuthClientId) return googleSignInDirect();
      throw new Error(
        t("Falta configurar el inicio de sesión de Google en el archivo .env del servidor (GOOGLE_OAUTH_CLIENT_ID o FIREBASE_*).")
      );
    }
  }

  const activeAuth = getFirebaseAuth()!;
  if (hasGisClient && shouldPreferGis()) {
    // Called synchronously from the click handler, so the popup isn't blocked.
    return googleSignInDirect();
  }

  isSigningIn = true;
  try {
    const result = await signInWithPopup(activeAuth, provider);
    const credential = GoogleAuthProvider.credentialFromResult(result);
    if (!credential?.accessToken) {
      throw new Error(
        t("No se pudo obtener el token de acceso para Google Sheets y Drive.")
      );
    }
    const authUser: AuthUser = {
      email: result.user.email,
      displayName: result.user.displayName,
    };
    cachedAccessToken = credential.accessToken;
    cachedUser = authUser;
    setApiAuthToken(cachedAccessToken);
    return { user: authUser, accessToken: cachedAccessToken };
  } catch (firebaseErr: unknown) {
    const errCode =
      typeof firebaseErr === "object" &&
      firebaseErr !== null &&
      "code" in firebaseErr
        ? String((firebaseErr as { code: string }).code)
        : "";
    const errMsg =
      firebaseErr instanceof Error ? firebaseErr.message : String(firebaseErr);

    console.warn("[Firebase Auth signInWithPopup fallback check]", errCode, errMsg);

    // If user explicitly cancelled the popup, surface cleanly without unexpected double popup
    if (errCode === "auth/popup-closed-by-user") {
      throw new Error(
        t("Cerraste la ventana de inicio de sesión antes de completar el acceso.")
      );
    }

    // Firebase is misconfigured for this host: retrying GIS here would open a
    // popup without a user gesture (blocked by the browser). Ask for a new click.
    if (hasGisClient && FIREBASE_CONFIG_ERRORS.has(errCode)) {
      setPreferGis();
      throw new Error(
        t("Firebase no admite el dominio {host} ({code}). Vuelve a pulsar «Iniciar sesión» para usar el acceso directo de Google, o añade este dominio en Firebase → Authentication → Settings → Authorized domains.", { host: window.location.hostname, code: errCode })
      );
    }

    // Fallback to Google Identity Services OAuth Client
    if (
      resolvedConfig?.oAuthClientId &&
      errCode !== "auth/cancelled-popup-request"
    ) {
      try {
        return await googleSignInDirect();
      } catch (gisErr) {
        const gisMsg =
          gisErr instanceof Error ? gisErr.message : String(gisErr);
        throw new Error(
          `${t("Error de acceso")} (${errCode || "oauth"}): ${gisMsg}`
        );
      }
    }

    throw new Error(errCode ? `${t("Error de acceso")} (${errCode}): ${errMsg}` : errMsg);
  } finally {
    isSigningIn = false;
  }
};

export const getAccessToken = (): string | null => {
  return cachedAccessToken;
};

export const clearCachedToken = (): void => {
  cachedAccessToken = null;
  cachedUser = null;
  setApiAuthToken(null);
};

export const logout = async (): Promise<void> => {
  const tokenToRevoke = cachedAccessToken;
  cachedAccessToken = null;
  cachedUser = null;
  setApiAuthToken(null);
  if (tokenToRevoke && window.google?.accounts?.oauth2?.revoke) {
    window.google.accounts.oauth2.revoke(tokenToRevoke);
  }
  const auth = getFirebaseAuth();
  if (auth) {
    await auth.signOut().catch(() => {});
  }
};

/** Least-privilege permission for Gemini with your own Google account. */
export const GEMINI_SCOPES = [
  "https://www.googleapis.com/auth/generative-language.retriever",
] as const;

/** Loads Google's sign-in script ahead, so the button opens its window at once. */
export function preloadGoogleIdentity(): void {
  void loadClientConfig().catch(() => {});
  void loadGisScript().catch(() => {});
}

/**
 * Asks Google for the Gemini permission (only the window to accept it, no
 * new sign-in) and returns a token that also keeps the Sheets/Drive ones.
 */
export async function requestGeminiPermission(): Promise<string> {
  if (!resolvedConfig) await loadClientConfig();
  const clientId = resolvedConfig?.oAuthClientId || "";
  if (!clientId) throw new Error(t("Falta oAuthClientId en la configuración de Google."));
  if (!window.google?.accounts?.oauth2) await loadGisScript();
  const oauth2 = window.google?.accounts?.oauth2;
  if (!oauth2) throw new Error(t("Google Identity Services no está disponible todavía."));
  return new Promise<string>((resolve, reject) => {
    const client = oauth2.initTokenClient({
      client_id: clientId,
      scope: [...WORKSPACE_SCOPES, ...GEMINI_SCOPES].join(" "),
      callback: (resp) => {
        if (resp.error || !resp.access_token) {
          reject(new Error(resp.error_description || resp.error || t("No se recibió token de acceso de Google.")));
          return;
        }
        const granted = String((resp as { scope?: string }).scope ?? "");
        if (granted && !GEMINI_SCOPES.some((sc) => granted.includes(sc))) {
          reject(new Error(t("No se aceptó el permiso de Gemini en la ventana de Google.")));
          return;
        }
        resolve(resp.access_token);
      },
      error_callback: (err) => {
        reject(new Error(err.message || err.type || t("Se bloqueó o cerró la ventana de inicio de sesión.")));
      },
    });
    client.requestAccessToken({ prompt: "" });
  });
}
