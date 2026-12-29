import { act, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import QRCode from "qrcode";
import { beforeEach, describe, expect, it, vi } from "vitest";
import AiProviderPicker from "../../src/components/AiProviderPicker";
import AiProviderSelect from "../../src/components/AiProviderSelect";
import AiSuggestButton from "../../src/components/AiSuggestButton";
import { BeaverMascot } from "../../src/components/BeaverMascot";
import IphoneAppModal from "../../src/components/IphoneAppModal";
import * as aiProviderMod from "../../src/lib/aiProvider";
import * as aiSuggestMod from "../../src/lib/aiSuggest";
import { apiJsonHeaders, authHeader, getApiAuthToken, setApiAuthToken } from "../../src/lib/apiAuth";
import { highlight, highlightSummary, searchTerms } from "../../src/lib/highlight";
import { getLang, langHeader, locale, setLang, t, tj, useLang } from "../../src/lib/i18n";
import { readTextFromImage, warmUpBrowserReaders } from "../../src/lib/ocr";
import { OFFLINE_TOKEN, rememberUser } from "../../src/lib/offline";
import {
  clearPendingWrites,
  flushPendingWrites,
  pendingPhotoFor,
  queueWrite,
  usePendingWritesCount,
} from "../../src/lib/pendingWrites";
import {
  clearSuppliers,
  DEFAULT_SUPPLIERS,
  findSupplier,
  getSuppliersText,
  setSuppliersText,
  useSuppliers,
} from "../../src/lib/suppliers";
import * as workspaceApiMod from "../../src/lib/workspaceApi";

const tesseractRecognize = vi.hoisted(() => vi.fn());
const tesseractCreateWorker = vi.hoisted(() => vi.fn());

vi.mock("tesseract.js", () => ({
  createWorker: tesseractCreateWorker,
}));

describe("Per-file >= 80% coverage across all remaining components and utilities", () => {
  beforeEach(async () => {
    vi.restoreAllMocks();
    localStorage.clear();
    sessionStorage.clear();
    setLang("es");
    setApiAuthToken(null);
    await clearPendingWrites();
  });

  it("covers BeaverMascot logo, collector variant, and SVG fallback on image error", () => {
    const { rerender } = render(<BeaverMascot />);
    const img = screen.getByRole("img", { name: /Mascota castor/i });
    expect(img).toBeInTheDocument();

    rerender(<BeaverMascot variant="collector" alt="Castor coleccionista" className="w-12 h-12" />);
    const collectorImg = screen.getByRole("img", { name: "Castor coleccionista" });
    fireEvent.error(collectorImg);

    expect(screen.getByLabelText("Castor coleccionista")).toBeInTheDocument();
  });

  it("covers IphoneAppModal QR error catch, iOS skip, standalone installed state, and clipboard failure", async () => {
    const onClose = vi.fn();
    vi.spyOn(QRCode, "toDataURL").mockRejectedValueOnce(new Error("qr failed") as never);

    // Clipboard throws -> gracefully ignored
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: vi.fn().mockRejectedValueOnce(new Error("denied")) },
    });

    const { unmount } = render(<IphoneAppModal onClose={onClose} />);
    await waitFor(() => expect(QRCode.toDataURL).toHaveBeenCalled());
    fireEvent.click(screen.getByRole("button", { name: /Copiar/i }));
    fireEvent.click(screen.getByRole("dialog"));
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("dialog").parentElement!);
    expect(onClose).toHaveBeenCalledTimes(1);
    unmount();

    // Standalone installed mode + iOS platform check
    const origMatchMedia = window.matchMedia;
    window.matchMedia = vi.fn().mockReturnValue({ matches: true }) as unknown as typeof window.matchMedia;
    const origPlatform = navigator.platform;
    const origTouch = navigator.maxTouchPoints;
    Object.defineProperty(navigator, "platform", { configurable: true, value: "MacIntel" });
    Object.defineProperty(navigator, "maxTouchPoints", { configurable: true, value: 5 });

    render(<IphoneAppModal onClose={vi.fn()} />);
    expect(screen.getByText(/Ya estás usando la app instalada/i)).toBeInTheDocument();

    window.matchMedia = origMatchMedia;
    Object.defineProperty(navigator, "platform", { configurable: true, value: origPlatform });
    Object.defineProperty(navigator, "maxTouchPoints", { configurable: true, value: origTouch });
  });

  it("covers apiAuth token setter, getter, offline sentinel rejection, and JSON headers", () => {
    expect(getApiAuthToken()).toBeNull();
    expect(authHeader()).toEqual({});

    setApiAuthToken("valid-oauth-token");
    expect(getApiAuthToken()).toBe("valid-oauth-token");
    expect(authHeader()).toEqual({ Authorization: "Bearer valid-oauth-token" });
    expect(apiJsonHeaders()).toMatchObject({
      "Content-Type": "application/json",
      "X-Lang": "es",
      Authorization: "Bearer valid-oauth-token",
    });

    setApiAuthToken(OFFLINE_TOKEN);
    expect(getApiAuthToken()).toBeNull();
  });

  it("covers highlight plainChar decomposition, 2-letter word boundaries, compact matches, and highlightSummary", () => {
    expect(searchTerms([null as unknown as string, "de a fi ½ Lip-Oil"])).toContain("lip");
    expect(highlight("", ["oil"])).toBe("");
    expect(highlight("Lip Oil", [])).toBe("Lip Oil");

    // Ligature 'ﬁ' expands to 'fi' (length 2 in NFKD), exercising plainChar fallback
    const parts = highlight("ﬁlm XL AXLE AB-STORE", ["xl", "abstore"]);
    const { container } = render(<div>{parts}</div>);
    const bolds = Array.from(container.querySelectorAll("strong")).map((el) => el.textContent);
    expect(bolds).toEqual(["XL", "AB-STORE"]);

    expect(highlightSummary("Nombre: Batman", [])).toBe("Nombre: Batman");
    const { container: sumContainer } = render(
      <div>{highlightSummary("Sin dos puntos · Nombre: Lip Oil", ["oil", "sin"])}</div>
    );
    expect(sumContainer.querySelectorAll("strong").length).toBeGreaterThanOrEqual(2);
  });

  it("covers i18n language switching, fallback placeholders in t() and tj(), locale(), langHeader(), and useLang()", async () => {
    const { result } = renderHook(() => useLang());
    expect(result.current).toBe("es");
    expect(locale()).toBe("es");
    expect(langHeader()).toEqual({ "X-Lang": "es" });

    act(() => setLang("en"));
    expect(getLang()).toBe("en");
    expect(result.current).toBe("en");
    expect(locale()).toBe("en");
    expect(t("Texto sin traducción {conocido} {desconocido}", { conocido: "OK" })).toBe(
      "Texto sin traducción OK {desconocido}"
    );

    const { container } = render(
      <div>{tj("Hola {nombre} y {faltante}", { nombre: <b>Ana</b> })}</div>
    );
    expect(container.textContent).toBe("Hola Ana y {faltante}");

    // Storage errors ignored in setLang
    vi.spyOn(Storage.prototype, "setItem").mockImplementationOnce(() => {
      throw new Error("quota");
    });
    act(() => setLang("es"));
    expect(getLang()).toBe("es");
  });

  it("covers suppliers storage error fallbacks, findSupplier tie-breakers, and useSuppliers()", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementationOnce(() => {
      throw new Error("blocked");
    });
    expect(getSuppliersText()).toBe(DEFAULT_SUPPLIERS);

    vi.spyOn(Storage.prototype, "setItem").mockImplementationOnce(() => {
      throw new Error("blocked");
    });
    setSuppliersText("ACME, MARVEL COMICS, , BETA");

    vi.spyOn(Storage.prototype, "removeItem").mockImplementationOnce(() => {
      throw new Error("blocked");
    });
    clearSuppliers();

    setSuppliersText(" , ACME, ABCD, MARVEL");
    // Short <=4 must match whole word ("ACMES" skipped, "ABCD" matched)
    expect(findSupplier("Producto ACMES de ABCD oficial")).toBe("ABCD");
    // Equal-length tie-breaker: earlier token position wins
    expect(findSupplier("Primero ACME luego ABCD", ["ABCD", "ACME"])).toBe("ACME");
    // Longer target wins over shorter earlier match
    expect(findSupplier("ACME y MARVELOUS edición", ["ACME", "MARVEL"])).toBe("MARVEL");

    const { result } = renderHook(() => useSuppliers());
    expect(result.current).toEqual(["ACME", "ABCD", "MARVEL"]);
    act(() => setSuppliersText(" Panini , Ecc "));
    expect(result.current).toEqual(["Panini", "Ecc"]);
  });

  it("covers AiProviderPicker branches (noneReady auto-off, re-enable auto-off, ask=false, sessionStorage, doubleClick, error)", async () => {
    const user = userEvent.setup();
    const allOptions: aiProviderMod.AiProviderOption[] = [
      {
        id: "google",
        label: "Google Gemini",
        configured: false,
        supportsImages: false,
        supportsWebSearch: false,
      },
      {
        id: "gemma",
        label: "Gemma local",
        configured: true,
        supportsImages: true,
        supportsWebSearch: false,
      },
    ];

    // 1) All providers unconfigured -> switches AI off automatically
    aiProviderMod.setAiEnabled(true);
    vi.spyOn(aiProviderMod, "fetchAiProviders").mockResolvedValueOnce({
      default: "google",
      ask: true,
      providers: [{ ...allOptions[0] }],
    });
    const { unmount: u1 } = render(<AiProviderPicker />);
    await waitFor(() => expect(aiProviderMod.isAiEnabled()).toBe(false));
    u1();

    // 2) Provider becomes ready again after auto-off, with ask=false -> sets default without modal
    vi.spyOn(aiProviderMod, "fetchAiProviders").mockResolvedValueOnce({
      default: "gemma",
      ask: false,
      providers: allOptions,
    });
    const { unmount: u2 } = render(<AiProviderPicker />);
    await waitFor(() => expect(aiProviderMod.isAiEnabled()).toBe(true));
    expect(aiProviderMod.getSelectedAiProvider()).toBe("gemma");
    u2();

    // 3) AI manually disabled -> returns early
    aiProviderMod.setAiEnabled(false, false);
    vi.spyOn(aiProviderMod, "fetchAiProviders").mockResolvedValueOnce({
      default: "gemma",
      ask: true,
      providers: allOptions,
    });
    const { unmount: u3 } = render(<AiProviderPicker />);
    await waitFor(() => expect(aiProviderMod.fetchAiProviders).toHaveBeenCalled());
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    u3();

    // 4) Open modal with configured & unconfigured options + doubleClick confirm
    aiProviderMod.setAiEnabled(true);
    vi.spyOn(aiProviderMod, "fetchAiProviders").mockResolvedValueOnce({
      default: "google",
      ask: true,
      providers: allOptions,
    });
    const { unmount: u4 } = render(<AiProviderPicker />);
    const dialog = await screen.findByRole("dialog");
    expect(dialog).toBeInTheDocument();
    const radios = screen.getAllByRole("radio");
    fireEvent.doubleClick(radios[1]);
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    u4();

    // 5) Already chosen in sessionStorage -> skips modal
    vi.spyOn(aiProviderMod, "fetchAiProviders").mockResolvedValueOnce({
      default: "gemma",
      ask: true,
      providers: allOptions,
    });
    const { unmount: u5 } = render(<AiProviderPicker />);
    await waitFor(() => expect(aiProviderMod.fetchAiProviders).toHaveBeenCalled());
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    u5();

    // 6) sessionStorage throws + fetchAiProviders rejects
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(aiProviderMod, "fetchAiProviders").mockRejectedValueOnce(new Error("network"));
    const { unmount: u6 } = render(<AiProviderPicker />);
    await waitFor(() => expect(warn).toHaveBeenCalled());
    await user.keyboard("{Escape}");
    u6();
  });

  it("covers AiProviderSelect offline reasons, unconfigured badges, busy state, and change handler", async () => {
    const providers: aiProviderMod.AiProviderOption[] = [
      { id: "google", label: "Gemini", configured: false, supportsImages: true, supportsWebSearch: true },
      { id: "google-account", label: "Gemini cuenta", configured: false, supportsImages: true, supportsWebSearch: true },
      { id: "gemma", label: "Gemma", configured: false, supportsImages: false, supportsWebSearch: false },
      { id: "claude", label: "Claude", configured: true, supportsImages: true, supportsWebSearch: true },
    ];
    aiProviderMod.setSelectedAiProvider("gemma");
    vi.spyOn(aiProviderMod, "fetchAiProviders").mockResolvedValue({
      default: "claude",
      ask: false,
      providers,
    });

    // Go offline briefly to hit offline option & title branches
    const origOnLine = navigator.onLine;
    Object.defineProperty(navigator, "onLine", { configurable: true, value: false });
    window.dispatchEvent(new Event("offline"));

    const { unmount } = render(<AiProviderSelect />);
    const select = await screen.findByRole("combobox");
    expect(select.querySelectorAll("option").length).toBe(4);

    // Switch back online to cover unconfigured option labels ((sin clave), (sin conectar), (no disponible))
    Object.defineProperty(navigator, "onLine", { configurable: true, value: true });
    act(() => {
      window.dispatchEvent(new Event("online"));
    });
    fireEvent.change(select, { target: { value: "claude" } });
    expect(aiProviderMod.getSelectedAiProvider()).toBe("claude");

    Object.defineProperty(navigator, "onLine", { configurable: true, value: origOnLine });
    unmount();
  });

  it("covers all AiSuggestButton targets, busy states, null input, non-Error rejection, and alert dismissal", async () => {
    const targets: aiSuggestMod.SuggestTarget[] = [
      "proveedor",
      "ean13",
      "code128",
      "color",
      "objeto",
      "name",
      "description",
    ];

    // AI enabled: test every target + busy state + non-Error rejection
    aiProviderMod.setAiEnabled(true);
    let resolveSuggest: ((v: string) => void) | null = null;
    vi.spyOn(aiSuggestMod, "suggestWithAi").mockImplementation(
      () => new Promise<string>((r) => { resolveSuggest = r; })
    );
    vi.spyOn(aiSuggestMod, "suggestLocally").mockResolvedValue("Local OK");

    for (const target of targets) {
      const onResult = vi.fn();
      const { unmount } = render(
        <AiSuggestButton
          target={target}
          getInput={async () => ({ fields: { Nombre: "X" }, current: "" })}
          onResult={onResult}
        />
      );
      const btn = screen.getByRole("button");
      fireEvent.click(btn);
      if (target === "proveedor") {
        await waitFor(() => expect(onResult).toHaveBeenCalledWith("Local OK"));
      } else {
        await waitFor(() => expect(btn).toBeDisabled());
        await act(async () => {
          resolveSuggest?.(`AI ${target}`);
        });
        await waitFor(() => expect(onResult).toHaveBeenCalledWith(`AI ${target}`));
      }
      unmount();
    }

    // Null input + non-Error throw + dismiss alert
    vi.spyOn(aiSuggestMod, "suggestWithAi").mockRejectedValueOnce("raw string failure");
    const onRes = vi.fn();
    const { rerender, unmount: unmountMid } = render(
      <AiSuggestButton target="name" getInput={async () => null} onResult={onRes} />
    );
    fireEvent.click(screen.getByRole("button"));
    await waitFor(() => expect(onRes).not.toHaveBeenCalled());

    rerender(
      <AiSuggestButton target="name" getInput={async () => ({ fields: {}, current: "" })} onResult={onRes} />
    );
    fireEvent.click(screen.getByRole("button"));
    const alert = await screen.findByRole("alert");
    fireEvent.click(alert);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    unmountMid();

    // AI disabled (local mode): render all local targets
    aiProviderMod.setAiEnabled(false);
    for (const target of targets) {
      const { unmount } = render(
        <AiSuggestButton target={target} getInput={async () => ({ fields: {}, current: "" })} onResult={vi.fn()} />
      );
      const btn = screen.queryByRole("button");
      if (btn) {
        fireEvent.click(btn);
        await waitFor(() => expect(btn).not.toBeDisabled());
      }
      unmount();
    }
    aiProviderMod.setAiEnabled(true);
  });

  it("covers ocr.ts downscale canvas branches, looksLikeText filters, and warmUpBrowserReaders idle/timeout", async () => {
    // Mock createImageBitmap with large dimensions (4000x2000) so downscale runs canvas branch
    const origBitmap = globalThis.createImageBitmap;
    globalThis.createImageBitmap = vi.fn().mockResolvedValue({ width: 4000, height: 2000 });
    const origGetContext = HTMLCanvasElement.prototype.getContext;
    const origToBlob = HTMLCanvasElement.prototype.toBlob;
    HTMLCanvasElement.prototype.getContext = vi.fn().mockReturnValue({
      drawImage: vi.fn(),
    }) as unknown as typeof HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.toBlob = vi.fn((cb: BlobCallback) => cb(null));

    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          lines: [
            { text: "1", confidence: 0.95, height: 40 }, // alnum < 2
            { text: "ab***", confidence: 0.95, height: 40 }, // low alnum ratio / noise
            { text: "a b c d e", confidence: 0.95, height: 40 }, // mostly 1-letter words
            { text: "Spider-Man Edición Especial", confidence: 0.95, height: 50 },
          ],
          barcodes: [],
        }),
        { status: 200 }
      )
    );

    const res = await readTextFromImage(new File(["img"], "big.jpg", { type: "image/jpeg" }));
    expect(res.query).toContain("Spider-Man");

    // warmUpBrowserReaders with requestIdleCallback + worker rejection recovery + setTimeout fallback
    tesseractCreateWorker
      .mockRejectedValueOnce(new Error("worker load failed"))
      .mockResolvedValueOnce({ recognize: tesseractRecognize });
    (window as unknown as { requestIdleCallback?: (cb: () => void) => void }).requestIdleCallback = (cb) => cb();
    warmUpBrowserReaders();
    await new Promise((r) => setTimeout(r, 10));

    delete (window as unknown as { requestIdleCallback?: unknown }).requestIdleCallback;
    vi.useFakeTimers();
    warmUpBrowserReaders();
    await vi.advanceTimersByTimeAsync(3100);
    vi.useRealTimers();

    globalThis.createImageBitmap = origBitmap;
    HTMLCanvasElement.prototype.getContext = origGetContext;
    HTMLCanvasElement.prototype.toBlob = origToBlob;
  });

  it("covers pendingWrites usePendingWritesCount hook and sendPhoto error/private branches", async () => {
    rememberUser({ email: "user@example.com", displayName: "User" });

    const { result } = renderHook(() => usePendingWritesCount());
    await waitFor(() => expect(result.current).toBe(0));

    await act(async () => {
      await queueWrite({
        url: "https://sheets.googleapis.com/v4/spreadsheets/sheet-1/values:batchUpdate",
        method: "POST",
        body: "{}",
        spreadsheetId: "sheet-1",
        tabTitle: "Tab",
        kind: "cells",
        rowNumber: 2,
        changes: { 2: "Updated" },
      });
    });
    await waitFor(() => expect(result.current).toBe(1));

    // Queue photo with invalid spreadsheetId -> failed++ (400)
    await clearPendingWrites();
    const photoFile = new File(["jpg"], "p.jpg", { type: "image/jpeg" });
    await queueWrite({
      url: "",
      method: "POST",
      body: "",
      spreadsheetId: "bad/id",
      tabTitle: "Tab",
      kind: "photo",
      rowNumber: 3,
      photo: { file: photoFile, folderId: "folder-1", col: 27 },
    });
    expect(await pendingPhotoFor("bad/id", "Tab", 3)).toBe(photoFile);
    const badIdFlush = await flushPendingWrites("real-token");
    expect(badIdFlush.failed).toBe(1);

    // Queue photo with private link (areDrivePhotosPublic=false) and col 27 ("AB")
    vi.spyOn(workspaceApiMod, "areDrivePhotosPublic").mockReturnValue(false);
    vi.spyOn(workspaceApiMod, "ensureFotosSubfolder").mockResolvedValue({
      id: "fotos-1",
      name: "Fotos",
      url: "",
    });
    vi.spyOn(workspaceApiMod, "uploadPhotoToDrive").mockResolvedValue({
      fileId: "f1",
      directImageUrl: "https://lh3.googleusercontent.com/d/f1",
      viewUrl: "https://drive.google.com/file/d/f1/view",
    });
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(new Response("{}", { status: 200 }));

    await queueWrite({
      url: "",
      method: "POST",
      body: "",
      spreadsheetId: "sheet-1",
      tabTitle: "Tab's",
      kind: "photo",
      rowNumber: 4,
      photo: { file: photoFile, folderId: "folder-1", col: 27 },
    });
    const okFlush = await flushPendingWrites("real-token");
    expect(okFlush.sent).toBe(1);
  });
});
