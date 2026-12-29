import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getApps: vi.fn(),
  initializeApp: vi.fn(),
  getAuth: vi.fn(),
  signInWithPopup: vi.fn(),
  onAuthStateChanged: vi.fn(),
  credentialFromResult: vi.fn(),
  setApiAuthToken: vi.fn(),
}));

vi.mock("firebase/app", () => ({
  getApps: mocks.getApps,
  initializeApp: mocks.initializeApp,
}));

vi.mock("firebase/auth", () => ({
  getAuth: mocks.getAuth,
  signInWithPopup: mocks.signInWithPopup,
  onAuthStateChanged: mocks.onAuthStateChanged,
  GoogleAuthProvider: class {
    addScope() {}
    static credentialFromResult = mocks.credentialFromResult;
  },
}));

vi.mock("../../src/lib/apiAuth", () => ({
  setApiAuthToken: mocks.setApiAuthToken,
}));

async function loadAuth(config: Record<string, unknown> = {}) {
  vi.resetModules();
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        firebase: {
          apiKey: "api-key",
          projectId: "test-project",
          appId: "app-id",
        },
        oAuthClientId: "client-id",
        ...config,
      }),
    })
  );
  return import("../../src/lib/firebaseAuth");
}

describe("Firebase and Google authentication", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getApps.mockReturnValue([]);
    mocks.initializeApp.mockReturnValue({ name: "test-app" });
    mocks.getAuth.mockReturnValue({ signOut: vi.fn().mockResolvedValue(undefined) });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    Reflect.deleteProperty(window, "google");
    sessionStorage.clear();
  });

  it("uses Google Identity Services directly and fetches the signed-in profile", async () => {
    const { googleSignInDirect, getGoogleProjectId } = await loadAuth();
    expect(getGoogleProjectId()).toBe("");
    const fetchMock = vi.mocked(fetch);
    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        firebase: { apiKey: "api-key", projectId: "test-project" },
        oAuthClientId: "client-id",
      }),
    } as Response);
    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ user: { displayName: "Collector", emailAddress: "c@example.com" } }),
    } as Response);
    Object.defineProperty(window, "google", {
      configurable: true,
      value: {
        accounts: {
          oauth2: {
            initTokenClient: vi.fn(({ callback }) => ({
              requestAccessToken: vi.fn(() => callback({ access_token: "google-token" })),
            })),
          },
        },
      },
    });

    await expect(googleSignInDirect()).resolves.toEqual({
      user: { displayName: "Collector", email: "c@example.com" },
      accessToken: "google-token",
    });
    expect(getGoogleProjectId()).toBe("test-project");
    expect(mocks.setApiAuthToken).toHaveBeenLastCalledWith("google-token");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("requires an OAuth client ID and returns a profile fallback when Drive is unavailable", async () => {
    const auth = await loadAuth({ oAuthClientId: "" });
    await expect(auth.googleSignInDirect()).rejects.toThrow("Falta oAuthClientId");

    vi.resetModules();
    const { googleSignInDirect } = await loadAuth();
    vi.mocked(fetch).mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        firebase: { apiKey: "api-key", projectId: "test-project" },
        oAuthClientId: "client-id",
      }),
    } as Response);
    vi.mocked(fetch).mockResolvedValueOnce({ ok: false } as Response);
    Object.defineProperty(window, "google", {
      configurable: true,
      value: {
        accounts: {
          oauth2: {
            initTokenClient: vi.fn(({ callback }) => ({
              requestAccessToken: vi.fn(() => callback({ access_token: "token" })),
            })),
          },
        },
      },
    });
    await expect(googleSignInDirect()).resolves.toMatchObject({
      user: { email: null, displayName: "Cuenta de Google" },
    });
  });

  it("reports GIS token and popup errors and leaves direct sign-in retryable", async () => {
    const { googleSignInDirect, requestGeminiPermission } = await loadAuth();
    vi.mocked(fetch).mockResolvedValueOnce({
      ok: true,
      json: async () => ({ firebase: {}, oAuthClientId: "client-id" }),
    } as Response);
    const setupGoogle = (run: (callback: (response: { error?: string; error_description?: string; access_token?: string; scope?: string }) => void) => void) => {
      Object.defineProperty(window, "google", {
        configurable: true,
        value: {
          accounts: {
            oauth2: {
              initTokenClient: vi.fn(({ callback }) => ({
                requestAccessToken: vi.fn(() => run(callback)),
              })),
            },
          },
        },
      });
    };
    setupGoogle((callback) => callback({ error: "access_denied" }));
    await expect(googleSignInDirect()).rejects.toThrow("access_denied");

    setupGoogle((callback) => callback({ error: "access_denied", error_description: "Permission refused" }));
    await expect(requestGeminiPermission()).rejects.toThrow("Permission refused");

    setupGoogle((callback) => callback({ access_token: "token", scope: "openid" }));
    await expect(requestGeminiPermission()).rejects.toThrow("No se aceptó el permiso de Gemini");
  });

  it("signs in with Firebase popup, handles revoked and cached tokens, and signs out", async () => {
    const authObject = { signOut: vi.fn().mockResolvedValue(undefined) };
    mocks.getAuth.mockReturnValue(authObject);
    mocks.signInWithPopup.mockResolvedValue({
      user: { email: "collector@example.com", displayName: "Collector" },
    });
    mocks.credentialFromResult.mockReturnValue({ accessToken: "firebase-token" });
    const auth = await loadAuth();
    await expect(auth.googleSignIn()).resolves.toMatchObject({
      user: { email: "collector@example.com", displayName: "Collector" },
      accessToken: "firebase-token",
    });
    expect(auth.getAccessToken()).toBe("firebase-token");

    const unsubscribe = vi.fn();
    mocks.onAuthStateChanged.mockImplementation((_auth, callback) => {
      callback({ email: "updated@example.com", displayName: "Updated" });
      return unsubscribe;
    });
    const onSuccess = vi.fn();
    const stop = auth.initAuth(onSuccess, vi.fn());
    await vi.waitFor(() => expect(onSuccess).toHaveBeenCalled());
    expect(onSuccess).toHaveBeenLastCalledWith(
      { email: "updated@example.com", displayName: "Updated" },
      "firebase-token"
    );
    stop();
    expect(unsubscribe).toHaveBeenCalledOnce();

    await auth.logout();
    expect(auth.getAccessToken()).toBeNull();
    expect(authObject.signOut).toHaveBeenCalledOnce();
    expect(mocks.setApiAuthToken).toHaveBeenLastCalledWith(null);
  });

  it("notifies signed-out state when Firebase has no user and avoids a second GIS popup after config errors", async () => {
    mocks.getAuth.mockReturnValue(null);
    const auth = await loadAuth({ firebase: { apiKey: "", projectId: "" } });
    const onFailure = vi.fn();
    auth.initAuth(vi.fn(), onFailure);
    await vi.waitFor(() => expect(onFailure).toHaveBeenCalledOnce());

    vi.resetModules();
    const authWithPopup = await loadAuth();
    await new Promise<void>((resolve) => authWithPopup.initAuth(undefined, resolve));
    mocks.getAuth.mockReturnValue({ signOut: vi.fn() });
    mocks.signInWithPopup.mockRejectedValue({ code: "auth/unauthorized-domain", message: "denied" });
    await expect(authWithPopup.googleSignIn()).rejects.toThrow("Firebase no admite el dominio");
    expect(sessionStorage.getItem("mrsheets:preferGisSignIn")).toBe("1");
  });
});
