import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";

import {
  addGoogleAccountGemini,
  AiDisabledError,
  aiFetch,
  aiHeaders,
  assertAiAvailableOffline,
  connectGoogleAccountGemini,
  fetchAiProviders,
  getGeminiAccountStatus,
  getSelectedAiProvider,
  isAiBusy,
  isAiAutoOff,
  isAiEnabled,
  isGeminiAccountReady,
  onAiBusyChange,
  onAiProviderChange,
  providerNeedsInternet,
  providerUnavailableReason,
  setAiEnabled,
  setSelectedAiProvider,
  useAiEnabled,
} from "../../src/lib/aiProvider";
import {
  formatSyncTime,
  getLastSheetsSync,
  isNetworkError,
  markSheetsSynced,
  OfflineError,
  onOnlineChange,
  useLastSheetsSync,
  useOnline,
} from "../../src/lib/offline";

describe("AI provider flows", () => {
  beforeEach(async () => {
    localStorage.clear();
    Object.defineProperty(navigator, "onLine", { configurable: true, value: true });
    await connectGoogleAccountGemini(null, "");
    vi.stubGlobal("fetch", vi.fn());
  });

  it("tracks connectivity and the last offline Sheets sync", () => {
    const connectivity: boolean[] = [];
    const unsubscribe = onOnlineChange((online) => connectivity.push(online));
    const online = renderHook(() => useOnline());
    const lastSync = renderHook(() => useLastSheetsSync());

    act(() => window.dispatchEvent(new Event("offline")));
    expect(online.result.current).toBe(false);
    expect(connectivity).toEqual([false]);
    act(() => window.dispatchEvent(new Event("online")));
    expect(online.result.current).toBe(true);
    expect(connectivity).toEqual([false, true]);
    unsubscribe();

    expect(lastSync.result.current).toBeNull();
    act(() => markSheetsSynced());
    expect(lastSync.result.current).toBeGreaterThan(0);
    expect(getLastSheetsSync()).toBe(lastSync.result.current);
    expect(formatSyncTime(null)).toBe("nunca");
    expect(formatSyncTime(1_700_000_000_000)).not.toBe("nunca");
    expect(isNetworkError(new TypeError("fetch failed"))).toBe(true);
    expect(isNetworkError(new Error("other error"))).toBe(false);
  });

  it("persists only valid provider selections and notifies active subscribers", () => {
    const changed = vi.fn();
    const unsubscribe = onAiProviderChange(changed);

    expect(getSelectedAiProvider()).toBeNull();
    setSelectedAiProvider("claude");
    expect(getSelectedAiProvider()).toBe("claude");
    expect(changed).toHaveBeenCalledWith("claude");

    unsubscribe();
    setSelectedAiProvider("gemma");
    expect(changed).toHaveBeenCalledTimes(1);
    localStorage.setItem("mrsheets:aiProvider", "invalid");
    expect(getSelectedAiProvider()).toBeNull();
  });

  it("falls back safely when browser storage is unavailable", () => {
    vi.stubGlobal("localStorage", {
      getItem: () => {
        throw new Error("storage unavailable");
      },
      setItem: () => {
        throw new Error("storage unavailable");
      },
      removeItem: () => {
        throw new Error("storage unavailable");
      },
    });

    expect(getSelectedAiProvider()).toBeNull();
    expect(isGeminiAccountReady()).toBe(false);
    expect(isAiEnabled()).toBe(true);
    expect(isAiAutoOff()).toBe(false);
    expect(() => setSelectedAiProvider("claude")).not.toThrow();
    expect(() => setAiEnabled(false)).not.toThrow();
    vi.unstubAllGlobals();
  });

  it("updates the AI-enabled hook and tracks automatic shutdowns", () => {
    const { result } = renderHook(() => useAiEnabled());
    expect(result.current).toBe(true);

    act(() => setAiEnabled(false, true));
    expect(result.current).toBe(false);
    expect(isAiAutoOff()).toBe(true);

    act(() => setAiEnabled(false));
    expect(result.current).toBe(false);
    expect(isAiAutoOff()).toBe(false);

    act(() => setAiEnabled(true));
    expect(result.current).toBe(true);
  });

  it("adds the account-based Gemini option and caches the provider list", async () => {
    localStorage.setItem("mrsheets:geminiAccount", "1");
    vi.mocked(fetch).mockResolvedValue({
      ok: true,
      json: async () => ({
        default: "google",
        ask: false,
        providers: [
          {
            id: "google",
            label: "Gemini",
            configured: true,
            supportsImages: true,
            supportsWebSearch: true,
          },
        ],
      }),
    } as Response);

    const result = await fetchAiProviders();
    expect(result.providers.map((provider) => provider.id)).toEqual([
      "google",
      "google-account",
    ]);
    expect(result.providers[1].configured).toBe(true);
    expect(await fetchAiProviders()).toBe(result);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(isGeminiAccountReady()).toBe(true);
  });

  it("retries failed provider requests and returns lists without Gemini", async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce({ ok: false, status: 503 } as Response)
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          default: "gemma",
          ask: true,
          providers: [
            {
              id: "gemma",
              label: "Local",
              configured: true,
              supportsImages: false,
              supportsWebSearch: false,
            },
          ],
        }),
      } as Response);

    await expect(fetchAiProviders()).rejects.toThrow("503");
    const result = await fetchAiProviders();
    expect(result.providers.map((provider) => provider.id)).toEqual(["gemma"]);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("uses the cached Gemini readiness while offline", async () => {
    localStorage.setItem("mrsheets:geminiAccount", "1");
    setSelectedAiProvider("gemma");
    Object.defineProperty(navigator, "onLine", { configurable: true, value: false });

    await expect(connectGoogleAccountGemini("cached-token", "project")).resolves.toBe(
      true
    );
    expect(fetch).not.toHaveBeenCalled();
    expect(getSelectedAiProvider()).toBe("gemma");
    expect(getGeminiAccountStatus()).toMatchObject({
      ready: true,
      signedIn: true,
    });
  });

  it("connects Gemini, drops an unneeded project, and clears account state on disconnect", async () => {
    setAiEnabled(false, true);
    vi.mocked(fetch).mockResolvedValue({
      ok: true,
      json: async () => ({ ok: true, noProject: true }),
    } as Response);

    await expect(connectGoogleAccountGemini("google-token", "project-1")).resolves.toBe(
      true
    );
    expect(getGeminiAccountStatus()).toEqual({
      ready: true,
      signedIn: true,
      reason: null,
    });
    expect(getSelectedAiProvider()).toBe("google-account");
    expect(isAiEnabled()).toBe(true);
    expect(aiHeaders()).toMatchObject({
      "X-AI-Provider": "google",
      "X-Google-Token": "google-token",
    });
    expect(aiHeaders()).not.toHaveProperty("X-Google-Project");

    await expect(connectGoogleAccountGemini(null, "")).resolves.toBe(false);
    expect(getGeminiAccountStatus()).toEqual({
      ready: false,
      signedIn: false,
      reason: null,
    });
    expect(isGeminiAccountReady()).toBe(false);
  });

  it("reports failed account checks and permission prompt errors", async () => {
    vi.mocked(fetch).mockResolvedValue({
      ok: false,
      json: async () => ({ reason: "local-only" }),
    } as Response);
    await expect(connectGoogleAccountGemini("token", "project")).resolves.toBe(false);
    expect(getGeminiAccountStatus().reason).toContain("solo la IA local");

    vi.mocked(fetch).mockResolvedValue({
      ok: false,
      json: async () => ({}),
    } as Response);
    await expect(connectGoogleAccountGemini("token", "project")).resolves.toBe(false);
    expect(getGeminiAccountStatus().reason).toContain("No se pudo comprobar");

    vi.mocked(fetch).mockRejectedValueOnce(new Error("network down"));
    await expect(connectGoogleAccountGemini("token", "project")).resolves.toBe(false);
    expect(getGeminiAccountStatus().reason).toContain("No se pudo comprobar");

    await expect(
      addGoogleAccountGemini(async () => {
        throw new Error("Permission denied");
      }, "")
    ).resolves.toBe(false);
    expect(getGeminiAccountStatus().reason).toBe("Permission denied");
  });

  it("adds Gemini through the permission flow and enables AI after success", async () => {
    setAiEnabled(false);
    const askPermission = vi.fn().mockResolvedValue("permission-token");
    vi.mocked(fetch).mockResolvedValue({
      ok: true,
      json: async () => ({ ok: true }),
    } as Response);

    await expect(addGoogleAccountGemini(askPermission, "project-2")).resolves.toBe(
      true
    );
    expect(askPermission).toHaveBeenCalledTimes(1);
    expect(getSelectedAiProvider()).toBe("google-account");
    expect(isAiEnabled()).toBe(true);
    expect(aiHeaders()).toMatchObject({
      "X-Google-Token": "permission-token",
      "X-Google-Project": "project-2",
    });
  });

  it("adds provider headers and reports busy state for the full fetch body", async () => {
    setSelectedAiProvider("claude");
    const busy: boolean[] = [];
    const unsubscribe = onAiBusyChange((value) => busy.push(value));
    vi.mocked(fetch).mockResolvedValue({
      status: 201,
      statusText: "Created",
      headers: new Headers({ "content-type": "text/plain" }),
      arrayBuffer: async () => new TextEncoder().encode("done").buffer,
    } as Response);

    const response = await aiFetch("/api/test", {
      headers: { "X-Test": "yes" },
    });
    expect(await response.text()).toBe("done");
    expect(response.status).toBe(201);
    expect(vi.mocked(fetch).mock.calls[0][1]).toMatchObject({
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-AI-Provider": "claude",
        "X-Test": "yes",
      },
    });
    expect(busy).toEqual([true, false]);
    expect(isAiBusy()).toBe(false);

    vi.mocked(fetch).mockRejectedValueOnce(new Error("network down"));
    await expect(aiFetch("/api/test")).rejects.toThrow("network down");
    expect(busy).toEqual([true, false, true, false]);
    expect(isAiBusy()).toBe(false);
    unsubscribe();
  });

  it("blocks disabled and cloud-only requests offline but permits local Gemma", async () => {
    const fetchMock = vi.mocked(fetch);
    setAiEnabled(false);
    await expect(aiFetch("/api/test")).rejects.toBeInstanceOf(AiDisabledError);
    expect(fetchMock).not.toHaveBeenCalled();

    setAiEnabled(true);
    Object.defineProperty(navigator, "onLine", { configurable: true, value: false });
    setSelectedAiProvider("claude");
    await expect(aiFetch("/api/test")).rejects.toBeInstanceOf(OfflineError);
    await expect(aiFetch("/api/find-product-image")).rejects.toBeInstanceOf(
      OfflineError
    );
    expect(providerNeedsInternet("claude")).toBe(true);

    setSelectedAiProvider("gemma");
    expect(providerNeedsInternet("gemma")).toBe(false);
    expect(() => assertAiAvailableOffline("/api/test")).not.toThrow();
    expect(() => assertAiAvailableOffline("/api/fetch-image-url")).toThrow(
      OfflineError
    );

    localStorage.removeItem("mrsheets:aiProvider");
    expect(() => assertAiAvailableOffline("/api/test")).toThrow(
      "necesita internet"
    );
  });

  it("explains providers that are not configured", () => {
    expect(
      providerUnavailableReason({
        id: "google-account",
        label: "Gemini account",
        configured: false,
        supportsImages: true,
        supportsWebSearch: true,
      })
    ).toContain("Conectar mi cuenta");
    expect(
      providerUnavailableReason({
        id: "gemma",
        label: "Local",
        configured: false,
        supportsImages: false,
        supportsWebSearch: false,
      })
    ).toContain("IA local");
    expect(
      providerUnavailableReason({
        id: "claude",
        label: "Claude",
        configured: true,
        supportsImages: true,
        supportsWebSearch: false,
      })
    ).toBeNull();
  });
});
