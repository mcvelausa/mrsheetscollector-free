import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const hoisted = vi.hoisted(() => ({
  heicTo: vi.fn(),
  aiFetch: vi.fn(),
  readTextFromImage: vi.fn(),
  findSupplier: vi.fn(),
  getSuppliers: vi.fn(),
  readBarcodesInBrowser: vi.fn(),
  flushPendingWrites: vi.fn(),
  getPendingWrites: vi.fn(),
  queueWrite: vi.fn(),
  getApps: vi.fn(),
  initializeApp: vi.fn(),
  getAuth: vi.fn(),
  signInWithPopup: vi.fn(),
  onAuthStateChanged: vi.fn(),
  credentialFromResult: vi.fn(),
}));

vi.mock("heic-to", () => ({
  heicTo: hoisted.heicTo,
}));

vi.mock("../../src/lib/aiProvider", () => ({
  aiFetch: hoisted.aiFetch,
}));

vi.mock("../../src/lib/ocr", () => ({
  readTextFromImage: hoisted.readTextFromImage,
}));

vi.mock("../../src/lib/suppliers", () => ({
  findSupplier: hoisted.findSupplier,
  getSuppliers: hoisted.getSuppliers,
}));

vi.mock("../../src/lib/browserBarcodes", () => ({
  readBarcodesInBrowser: hoisted.readBarcodesInBrowser,
}));

vi.mock("../../src/lib/pendingWrites", () => ({
  flushPendingWrites: hoisted.flushPendingWrites,
  getPendingWrites: hoisted.getPendingWrites,
  queueWrite: hoisted.queueWrite,
}));

vi.mock("firebase/app", () => ({
  getApps: hoisted.getApps,
  initializeApp: hoisted.initializeApp,
}));

vi.mock("firebase/auth", () => ({
  getAuth: hoisted.getAuth,
  signInWithPopup: hoisted.signInWithPopup,
  onAuthStateChanged: hoisted.onAuthStateChanged,
  GoogleAuthProvider: class {
    addScope() {}
    static credentialFromResult = hoisted.credentialFromResult;
  },
}));

import {
  formatSyncTime,
  forgetUser,
  getLastSheetsSync,
  getRememberedUser,
  GOOGLE_CACHE_PREFIX,
  idbDelete,
  idbDeletePrefix,
  idbEntries,
  idbGet,
  idbSet,
  isNetworkError,
  isOnline,
  markSheetsSynced,
  OFFLINE_TOKEN,
  OfflineError,
  onOnlineChange,
  rememberUser,
  useLastSheetsSync,
  useOnline,
} from "../../src/lib/offline";
import {
  IMAGE_ACCEPT,
  isHeicFile,
  isImageFile,
  safeClientRasterMime,
  toUsableImage,
} from "../../src/lib/heic";
import {
  blobToSmallBase64,
  suggestLocally,
  suggestWithAi,
} from "../../src/lib/aiSuggest";
import {
  addSheetTab,
  appendSheetRow,
  buildCollectionSpreadsheetName,
  createBackupCopySpreadsheet,
  createDriveFolder,
  displaySheetName,
  ensureCategoryTabAndAppend,
  ensureMrSheetsCollectorFolder,
  getChosenFolder,
  getDefaultCollectorFolder,
  getSpreadsheetMetadata,
  listAppSpreadsheets,
  listDriveFolders,
  listSpreadsheetsInFolder,
  loadAllCollectionsCatalog,
  readSheetRow,
  readSheetTabRows,
  savePhotoToRow,
  setCellNumberFormat,
  setChosenFolder,
  setDrivePhotosPublic,
  updateSheetRowCells,
  WorkspaceAuthError,
  WorkspaceServiceDisabledError,
} from "../../src/lib/workspaceApi";
import type { CategoryDefinition } from "../../src/types/inventory";

interface FakeIdbControls {
  data: Map<string, unknown>;
  failNextOpen: boolean;
  failNextGet: boolean;
  failNextTx: boolean;
  failNextCursor: boolean;
}

function installFakeIndexedDb(): FakeIdbControls {
  const controls: FakeIdbControls = {
    data: new Map<string, unknown>(),
    failNextOpen: false,
    failNextGet: false,
    failNextTx: false,
    failNextCursor: false,
  };

  class FakeKeyRange {
    lower: string;
    upper: string;
    constructor(lower: string, upper: string) {
      this.lower = lower;
      this.upper = upper;
    }
    static bound(lower: string, upper: string) {
      return new FakeKeyRange(lower, upper);
    }
    matches(key: string) {
      return key >= this.lower && key <= this.upper;
    }
  }

  const db = {
    objectStoreNames: { contains: () => false },
    createObjectStore: vi.fn(() => ({})),
    transaction: (_storeName: string, _mode: string) => {
      const tx: {
        oncomplete: (() => void) | null;
        onerror: (() => void) | null;
        error: Error | null;
        objectStore: () => Record<string, unknown>;
      } = {
        oncomplete: null,
        onerror: null,
        error: null,
        objectStore: () => ({
          get: (key: string) => {
            const req: {
              result: unknown;
              error: Error | null;
              onsuccess: (() => void) | null;
              onerror: (() => void) | null;
            } = {
              result: undefined,
              error: null,
              onsuccess: null,
              onerror: null,
            };
            queueMicrotask(() => {
              if (controls.failNextGet) {
                controls.failNextGet = false;
                req.error = new Error("idb get failed");
                req.onerror?.();
                return;
              }
              req.result = controls.data.get(key);
              req.onsuccess?.();
            });
            return req;
          },
          put: (value: unknown, key: string) => {
            queueMicrotask(() => {
              if (controls.failNextTx) {
                controls.failNextTx = false;
                tx.error = new Error("idb put failed");
                tx.onerror?.();
                return;
              }
              controls.data.set(key, value);
              tx.oncomplete?.();
            });
            return {};
          },
          delete: (target: string | FakeKeyRange) => {
            queueMicrotask(() => {
              if (controls.failNextTx) {
                controls.failNextTx = false;
                tx.error = new Error("idb delete failed");
                tx.onerror?.();
                return;
              }
              if (target instanceof FakeKeyRange) {
                for (const k of [...controls.data.keys()]) {
                  if (target.matches(k)) controls.data.delete(k);
                }
              } else {
                controls.data.delete(target);
              }
              tx.oncomplete?.();
            });
            return {};
          },
          openCursor: (range?: FakeKeyRange) => {
            const keys = [...controls.data.keys()]
              .filter((k) => (!range ? true : range.matches(k)))
              .sort();
            let index = 0;
            const req: {
              result: unknown;
              error: Error | null;
              onsuccess: (() => void) | null;
              onerror: (() => void) | null;
            } = {
              result: null,
              error: null,
              onsuccess: null,
              onerror: null,
            };
            const advance = () => {
              queueMicrotask(() => {
                if (controls.failNextCursor) {
                  controls.failNextCursor = false;
                  req.error = new Error("idb cursor failed");
                  req.onerror?.();
                  return;
                }
                if (index >= keys.length) {
                  req.result = null;
                  req.onsuccess?.();
                  return;
                }
                const k = keys[index++];
                req.result = {
                  key: k,
                  value: controls.data.get(k),
                  continue: advance,
                };
                req.onsuccess?.();
              });
            };
            advance();
            return req;
          },
        }),
      };
      return tx;
    },
  };

  let upgraded = false;
  const fakeIndexedDb = {
    open: vi.fn(() => {
      const req: {
        result: unknown;
        error: Error | null;
        onupgradeneeded: (() => void) | null;
        onsuccess: (() => void) | null;
        onerror: (() => void) | null;
      } = {
        result: db,
        error: null,
        onupgradeneeded: null,
        onsuccess: null,
        onerror: null,
      };
      queueMicrotask(() => {
        if (controls.failNextOpen) {
          controls.failNextOpen = false;
          req.error = new Error("idb open failed");
          req.onerror?.();
          return;
        }
        if (!upgraded) {
          upgraded = true;
          req.onupgradeneeded?.();
        }
        req.onsuccess?.();
      });
      return req;
    }),
  };

  Object.defineProperty(globalThis, "IDBKeyRange", {
    configurable: true,
    writable: true,
    value: FakeKeyRange,
  });
  Object.defineProperty(globalThis, "indexedDB", {
    configurable: true,
    writable: true,
    value: fakeIndexedDb,
  });

  return controls;
}

const idbControls = installFakeIndexedDb();

function setNavigatorOnline(value: boolean) {
  Object.defineProperty(window.navigator, "onLine", {
    configurable: true,
    value,
  });
}

describe("offline.ts deep coverage", () => {
  beforeEach(() => {
    idbControls.data.clear();
    idbControls.failNextOpen = false;
    idbControls.failNextGet = false;
    idbControls.failNextTx = false;
    idbControls.failNextCursor = false;
    setNavigatorOnline(true);
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });

  afterEach(() => {
    setNavigatorOnline(true);
  });

  it("handles IndexedDB open error recovery, CRUD, prefix queries/deletes, and transaction errors", async () => {
    // First open fails -> dbPromise resets to null and idbGet returns undefined
    idbControls.failNextOpen = true;
    await expect(idbGet("missing")).resolves.toBeUndefined();

    // Next open succeeds (runs onupgradeneeded + onsuccess)
    await idbSet("sheet:1", { rows: 3 });
    await idbSet(`${GOOGLE_CACHE_PREFIX}a`, { status: 200 });
    await idbSet(`${GOOGLE_CACHE_PREFIX}b`, { status: 201 });
    await idbSet("z:other", "keep");

    await expect(idbGet<{ rows: number }>("sheet:1")).resolves.toEqual({ rows: 3 });

    const entries = await idbEntries<{ status: number }>(GOOGLE_CACHE_PREFIX);
    expect(entries).toEqual([
      [`${GOOGLE_CACHE_PREFIX}a`, { status: 200 }],
      [`${GOOGLE_CACHE_PREFIX}b`, { status: 201 }],
    ]);

    // Error paths on get, put, cursor, delete, deletePrefix
    idbControls.failNextGet = true;
    await expect(idbGet("sheet:1")).resolves.toBeUndefined();

    idbControls.failNextTx = true;
    await expect(idbSet("sheet:fail", 1)).resolves.toBeUndefined();

    idbControls.failNextCursor = true;
    await expect(idbEntries(GOOGLE_CACHE_PREFIX)).resolves.toEqual([]);

    idbControls.failNextTx = true;
    await expect(idbDelete("sheet:1")).resolves.toBeUndefined();

    idbControls.failNextTx = true;
    await expect(idbDeletePrefix(GOOGLE_CACHE_PREFIX)).resolves.toBeUndefined();

    // Successful delete and deletePrefix
    await idbDelete("sheet:1");
    await expect(idbGet("sheet:1")).resolves.toBeUndefined();

    await idbDeletePrefix(GOOGLE_CACHE_PREFIX);
    await expect(idbEntries(GOOGLE_CACHE_PREFIX)).resolves.toEqual([]);
    await expect(idbGet("z:other")).resolves.toBe("keep");
  });

  it("tracks online/offline events, hooks, OfflineError, remembered user, and sync timestamps", () => {
    expect(isOnline()).toBe(true);
    setNavigatorOnline(false);
    expect(isOnline()).toBe(false);

    const events: boolean[] = [];
    const unsub = onOnlineChange((state) => events.push(state));
    window.dispatchEvent(new Event("online"));
    window.dispatchEvent(new Event("offline"));
    unsub();
    window.dispatchEvent(new Event("online"));
    expect(events).toEqual([true, false]);

    setNavigatorOnline(true);
    const { result: onlineHook } = renderHook(() => useOnline());
    expect(onlineHook.current).toBe(true);
    act(() => {
      window.dispatchEvent(new Event("offline"));
    });
    expect(onlineHook.current).toBe(false);
    act(() => {
      window.dispatchEvent(new Event("online"));
    });
    expect(onlineHook.current).toBe(true);

    const defaultErr = new OfflineError();
    expect(defaultErr.name).toBe("OfflineError");
    expect(defaultErr.message).toContain("Sin conexión");
    expect(isNetworkError(defaultErr)).toBe(true);
    expect(isNetworkError(new TypeError("Failed to fetch"))).toBe(true);
    expect(isNetworkError(new Error("Other"))).toBe(false);

    // Remembered user + corrupted JSON fallback
    expect(getRememberedUser()).toBeNull();
    rememberUser({ email: "a@b.com", displayName: "Alice" });
    expect(getRememberedUser()).toEqual({ email: "a@b.com", displayName: "Alice" });
    localStorage.setItem("mrsheets:lastUser", "{not-json");
    expect(getRememberedUser()).toBeNull();
    forgetUser();
    expect(getRememberedUser()).toBeNull();

    // Sync time formatting & hook updates
    expect(getLastSheetsSync()).toBeNull();
    expect(formatSyncTime(null)).toBe("nunca");
    const { result: syncHook } = renderHook(() => useLastSheetsSync());
    expect(syncHook.current).toBeNull();

    act(() => {
      markSheetsSynced();
    });
    expect(syncHook.current).toBeTypeOf("number");
    expect(formatSyncTime(syncHook.current)).not.toBe("nunca");

    localStorage.setItem("mrsheets:lastSheetsSync", "-5");
    expect(getLastSheetsSync()).toBeNull();
  });
});

describe("heic.ts deep coverage", () => {
  beforeEach(() => {
    hoisted.heicTo.mockReset();
  });

  it("detects HEIC/raster files, rejects SVG, normalizes MIME, and converts HEIC with error handling", async () => {
    expect(IMAGE_ACCEPT).toContain(".heic");

    const heicByMime = new File(["x"], "img.bin", { type: "image/heic-sequence" });
    const heicByExt = new File(["x"], "IMG_001.HEIF", { type: "" });
    const jpegFile = new File(["x"], "photo.jpg", { type: "image/jpeg" });
    const jpgNoMime = new File(["x"], "photo.webp", { type: "" });
    const svgByExt = new File(["<svg/>"], "icon.svgz", { type: "image/png" });
    const svgByMime = new File(["<svg/>"], "icon.png", { type: "image/svg+xml" });
    const pdfFile = new File(["%PDF"], "doc.pdf", { type: "application/pdf" });
    const unknownNoMime = new File(["x"], "archive.zip", { type: "" });

    expect(isHeicFile(heicByMime)).toBe(true);
    expect(isHeicFile(heicByExt)).toBe(true);
    expect(isHeicFile(jpegFile)).toBe(false);

    expect(isImageFile(heicByMime)).toBe(true);
    expect(isImageFile(jpegFile)).toBe(true);
    expect(isImageFile(jpgNoMime)).toBe(true);
    expect(isImageFile(svgByExt)).toBe(false);
    expect(isImageFile(svgByMime)).toBe(false);
    expect(isImageFile(pdfFile)).toBe(false);
    expect(isImageFile(unknownNoMime)).toBe(false);

    expect(safeClientRasterMime(undefined)).toBe("image/jpeg");
    expect(safeClientRasterMime("IMAGE/JPG; quality=90")).toBe("image/jpeg");
    expect(safeClientRasterMime("image/png")).toBe("image/png");
    expect(safeClientRasterMime("image/svg+xml")).toBe("image/jpeg");

    // Non-HEIC passes through untouched
    await expect(toUsableImage(jpegFile)).resolves.toBe(jpegFile);

    // HEIC converts to JPEG preserving base name & lastModified
    hoisted.heicTo.mockResolvedValueOnce(new Blob(["jpeg-bytes"], { type: "image/jpeg" }));
    const converted = await toUsableImage(heicByExt);
    expect(converted.name).toBe("IMG_001.jpg");
    expect(converted.type).toBe("image/jpeg");
    expect(hoisted.heicTo).toHaveBeenCalledWith({
      blob: heicByExt,
      type: "image/jpeg",
      quality: 0.92,
    });

    // Conversion failure surfaces localized message
    hoisted.heicTo.mockRejectedValueOnce(new Error("corrupt heic"));
    await expect(toUsableImage(heicByExt)).rejects.toThrow(
      "No se pudo convertir la foto HEIC «IMG_001.HEIF»."
    );
  });
});

describe("aiSuggest.ts remaining branches", () => {
  beforeEach(() => {
    hoisted.aiFetch.mockReset();
    hoisted.readTextFromImage.mockReset().mockResolvedValue({
      query: "",
      otherLines: [],
      text: "",
      barcodes: [],
    });
    hoisted.findSupplier.mockReset();
    hoisted.getSuppliers.mockReset().mockReturnValue([]);
    hoisted.readBarcodesInBrowser.mockReset().mockResolvedValue([]);

    Object.defineProperty(globalThis, "createImageBitmap", {
      configurable: true,
      writable: true,
      value: vi.fn(async () => ({
        width: 2560,
        height: 1280,
        close: vi.fn(),
      })),
    });
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
      drawImage: vi.fn(),
    } as unknown as CanvasRenderingContext2D);
    vi.spyOn(HTMLCanvasElement.prototype, "toDataURL").mockReturnValue(
      "data:image/jpeg;base64,c21hbGwtanBlZw=="
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("resizes blobs via blobToSmallBase64 and sends imageBase64 to suggestWithAi", async () => {
    const blob = new Blob(["raw-photo"], { type: "image/png" });
    const small = await blobToSmallBase64(blob);
    expect(small).toEqual({ data: "c21hbGwtanBlZw==", mimeType: "image/jpeg" });

    hoisted.aiFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ name: "4006381 333931" }),
    });
    await expect(
      suggestWithAi("ean13", { current: "", fields: {}, photo: blob })
    ).resolves.toBe("4006381333931");
    expect(hoisted.aiFetch.mock.calls[0][1]?.body).toContain("c21hbGwtanBlZw==");

    // Valid code128 from AI without fallback
    hoisted.aiFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ name: "ABC-999" }),
    });
    await expect(
      suggestWithAi("code128", { current: "", fields: {} })
    ).resolves.toBe("ABC-999");

    // Dash barcode from AI without photo falls through; empty barcode rejects
    hoisted.aiFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ name: "-" }),
    });
    await expect(
      suggestWithAi("ean13", { current: "", fields: {} })
    ).resolves.toBe("-");

    hoisted.aiFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ name: "" }),
    });
    await expect(
      suggestWithAi("ean13", { current: "", fields: {} })
    ).rejects.toThrow();
  });

  it("covers UPC-A to EAN-13 barcode conversion, direct EAN-13, and missing barcode errors", async () => {
    const rawBlob = new Blob(["barcode"]);

    hoisted.readBarcodesInBrowser.mockResolvedValueOnce([
      { code: "036000291452", format: "UPC-A" },
    ]);
    await expect(
      suggestLocally("ean13", { current: "", fields: {}, photo: rawBlob })
    ).resolves.toBe("0036000291452");

    hoisted.readBarcodesInBrowser.mockResolvedValueOnce([
      { code: "4006381333931", format: "EAN-13" },
    ]);
    await expect(
      suggestLocally("ean13", { current: "", fields: {}, photo: rawBlob })
    ).resolves.toBe("4006381333931");

    // Neither browser barcode nor OCR digits match -> EAN-13 error
    hoisted.readBarcodesInBrowser.mockResolvedValueOnce([
      { code: "999", format: "QR" },
    ]);
    hoisted.readTextFromImage.mockResolvedValueOnce({
      query: "",
      otherLines: [],
      text: "no digits here",
      barcodes: [],
    });
    await expect(
      suggestLocally("ean13", { current: "", fields: {}, photo: rawBlob })
    ).rejects.toThrow("No se encontró ningún código EAN-13");

    // CODE128 not found
    hoisted.readBarcodesInBrowser.mockResolvedValueOnce([]);
    await expect(
      suggestLocally("code128", { current: "", fields: {}, photo: rawBlob })
    ).rejects.toThrow("No se encontró ningún código CODE128");
  });

  it("covers localName known barcode brand deduplication, mixed case, field size, and empty OCR", async () => {
    const photo = new Blob(["img"], { type: "image/jpeg" });

    // Known barcode info where brand is distinct from title + size comes from fields
    hoisted.readTextFromImage.mockResolvedValueOnce({
      query: "",
      otherLines: [],
      text: "",
      barcodes: [
        {
          code: "9788412345678",
          format: "ean13",
          info: { brand: "Panini", title: "Spider-Man", subtitle: "Deluxe" },
        },
      ],
    });
    await expect(
      suggestLocally("name", {
        current: "",
        fields: { Formato: "250 g" },
        photo,
      })
    ).resolves.toBe("Panini Spider-Man Deluxe 250g");

    // Empty OCR + no barcode -> throws
    hoisted.readTextFromImage.mockResolvedValueOnce({
      query: "   ",
      otherLines: [],
      text: "",
      barcodes: [],
    });
    await expect(
      suggestLocally("name", { current: "", fields: {}, photo })
    ).rejects.toThrow("No se pudo leer texto en la foto");
  });

  it("covers localDescription with photo enrichment, localSupplier with Blob, and /api/describe-photo objeto/color", async () => {
    const photo = new Blob(["img"]);
    hoisted.readTextFromImage.mockResolvedValueOnce({
      query: "BATMAN",
      otherLines: [],
      text: "500 ml",
      objeto: "",
      color: "Negro",
      barcodes: [],
    });

    const desc = await suggestLocally("description", {
      current: "",
      fields: {
        Formula: "=SUM(A1:A2)",
        LongText: "x".repeat(70),
        Editorial: "ECC",
      },
      photo,
    });
    expect(desc).toContain("Producto «Batman» en color negro, formato 500ml.");
    expect(desc).toContain("Editorial: ECC.");
    expect(desc).not.toContain("Formula");
    expect(desc).not.toContain("LongText");

    // localSupplier with raw Blob (not File)
    hoisted.getSuppliers.mockReturnValueOnce(["ECC"]);
    hoisted.findSupplier.mockReturnValueOnce("ECC");
    hoisted.readTextFromImage.mockResolvedValueOnce({
      query: "",
      otherLines: [],
      text: "ECC Ediciones",
      barcodes: [],
    });
    await expect(
      suggestLocally("proveedor", { current: "", fields: {}, photo })
    ).resolves.toBe("ECC");

    // suggestLocally("objeto") and ("color") via /api/describe-photo
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ objeto: "Cómic", color: "Azul" }), { status: 200 })
    );
    await expect(
      suggestLocally("objeto", { current: "", fields: { Nota: "grapa" }, photo })
    ).resolves.toBe("Cómic");

    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ objeto: "Cómic", color: "Azul" }), { status: 200 })
    );
    await expect(
      suggestLocally("color", { current: "", fields: {}, photo })
    ).resolves.toBe("Azul");

    // Missing color / objeto in 200 response
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ objeto: "Cómic" }), { status: 200 })
    );
    await expect(
      suggestLocally("color", { current: "", fields: {}, photo })
    ).rejects.toThrow("No se pudo reconocer el color");

    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ color: "Rojo" }), { status: 200 })
    );
    await expect(
      suggestLocally("objeto", { current: "", fields: {}, photo })
    ).rejects.toThrow("No se pudo reconocer el tipo de objeto");

    // Non-ok non-JSON error from /api/describe-photo
    fetchMock.mockResolvedValueOnce(new Response("bad gateway", { status: 502 }));
    await expect(
      suggestLocally("objeto", { current: "", fields: {}, photo })
    ).rejects.toThrow("No se pudo reconocer la foto.");
  });
});

describe("workspaceApi.ts remaining error & edge branches", () => {
  const category: CategoryDefinition = {
    nombre: "Cómics",
    descripcion: "",
    campos: [{ key: "titulo", label: "Título", description: "", tipo: "text" }],
  };

  beforeEach(() => {
    idbControls.data.clear();
    setNavigatorOnline(true);
    hoisted.getPendingWrites.mockReset().mockResolvedValue([]);
    hoisted.flushPendingWrites
      .mockReset()
      .mockResolvedValue({ sent: 0, failed: 0, left: 0, authExpired: false });
    hoisted.queueWrite.mockReset().mockResolvedValue(undefined);
    localStorage.clear();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    setNavigatorOnline(true);
  });

  it("covers non-JSON errors, SERVICE_DISABLED defaults, offline write errors, and writeOrQueue network drop", async () => {
    expect(displaySheetName("   -MrSheetsCollector")).toBe("   -MrSheetsCollector");
    expect(buildCollectionSpreadsheetName("   ")).toBe("General-MrSheetsCollector");
    expect(buildCollectionSpreadsheetName("Cómics-MrSheetsCollector")).toBe(
      "Cómics-MrSheetsCollector"
    );

    localStorage.setItem("mrsheets:driveFolder", "{bad-json");
    expect(getChosenFolder()).toBeNull();
    localStorage.setItem("mrsheets:driveFolder", JSON.stringify({ id: "bad/id" }));
    expect(getChosenFolder()).toBeNull();

    // Non-JSON error body in throwWorkspaceError
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response("Upstream timeout", { status: 504 }))
    );
    await expect(listAppSpreadsheets("tok")).rejects.toThrow(/Upstream timeout/);

    // SERVICE_DISABLED without metadata fields
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({ error: { details: [{ reason: "SERVICE_DISABLED" }] } }),
          { status: 403 }
        )
      )
    );
    await expect(listAppSpreadsheets("tok")).rejects.toBeInstanceOf(
      WorkspaceServiceDisabledError
    );

    // Offline session write while online -> prompts connecting Google account
    await expect(createDriveFolder(OFFLINE_TOKEN, "Test", "root")).rejects.toThrow(
      /Conecta tu cuenta de Google/
    );

    // Disconnected write -> offline error
    setNavigatorOnline(false);
    await expect(createDriveFolder("tok", "Test", "root")).rejects.toThrow(
      /Sin conexión/
    );

    // Network drop during writeOrQueue -> queues write and returns null
    setNavigatorOnline(true);
    vi.stubGlobal(
      "fetch",
      vi.fn().mockRejectedValue(new TypeError("Failed to fetch"))
    );
    await expect(appendSheetRow("tok", "s1", "Tab", ["a"])).resolves.toBeNull();
    expect(hoisted.queueWrite).toHaveBeenCalledOnce();
  });

  it("covers chosen folder trashed/auth-error/generic-error and API failure branches across endpoints", async () => {
    // Chosen folder trashed -> resets and falls back to MrSheetsCollector
    setChosenFolder({ id: "trashed-1", name: "Old", url: "" });
    vi.stubGlobal(
      "fetch",
      vi.fn((input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes("/files/trashed-1")) {
          return Promise.resolve(
            new Response(JSON.stringify({ id: "trashed-1", name: "Old", trashed: true }), {
              status: 200,
            })
          );
        }
        return Promise.resolve(
          new Response(JSON.stringify({ files: [{ id: "def-1", name: "MrSheetsCollector" }] }), {
            status: 200,
          })
        );
      })
    );
    await expect(ensureMrSheetsCollectorFolder("tok")).resolves.toMatchObject({ id: "def-1" });
    expect(getChosenFolder()).toBeNull();

    // Chosen folder throws 401 -> propagates WorkspaceAuthError
    setChosenFolder({ id: "auth-fail", name: "Old", url: "" });
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response("unauth", { status: 401 }))
    );
    await expect(ensureMrSheetsCollectorFolder("tok")).rejects.toBeInstanceOf(
      WorkspaceAuthError
    );

    // Failing Drive/Sheets endpoints (fresh Response per call)
    vi.stubGlobal(
      "fetch",
      vi.fn(() =>
        Promise.resolve(
          new Response(JSON.stringify({ error: { message: "boom" } }), { status: 500 })
        )
      )
    );
    await expect(getDefaultCollectorFolder("tok")).rejects.toThrow(/boom/);
    await expect(createDriveFolder("tok", "Sub", "root")).rejects.toThrow(/boom/);
    await expect(listDriveFolders("tok", "root")).rejects.toThrow(/boom/);
    await expect(listSpreadsheetsInFolder("tok", "root")).rejects.toThrow(/boom/);
    await expect(getSpreadsheetMetadata("tok", "s1")).rejects.toThrow(/boom/);
    await expect(readSheetTabRows("tok", "s1", "Tab")).rejects.toThrow(/boom/);
    await expect(readSheetRow("tok", "s1", "Tab", 2)).rejects.toThrow(/boom/);
    await expect(updateSheetRowCells("tok", "s1", "Tab", 2, { 0: "x" })).rejects.toThrow(/boom/);
    await expect(appendSheetRow("tok", "s1", "Tab", ["x"])).rejects.toThrow(/boom/);
    await expect(setCellNumberFormat("tok", "s1", 1, 2, 0)).rejects.toThrow(/boom/);
    await expect(addSheetTab("tok", "s1", "New")).rejects.toThrow(/boom/);

    // savePhotoToRow when network drops mid-upload -> queues write
    vi.stubGlobal(
      "fetch",
      vi.fn().mockRejectedValue(new TypeError("Connection reset"))
    );
    await expect(
      savePhotoToRow(
        "tok",
        "folder-1",
        "s1",
        "Tab",
        2,
        1,
        new File(["p"], "p.jpg", { type: "image/jpeg" })
      )
    ).resolves.toBeNull();
    expect(hoisted.queueWrite).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "photo" })
    );

    // savePhotoToRow with public photos enabled -> writes =IMAGE(...)
    setDrivePhotosPublic(true);
    vi.stubGlobal(
      "fetch",
      vi.fn((input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes("files?q=")) {
          return Promise.resolve(
            new Response(JSON.stringify({ files: [{ id: "fotos-id", name: "Fotos" }] }))
          );
        }
        if (url.includes("upload/drive")) {
          return Promise.resolve(new Response(JSON.stringify({ id: "img-99" })));
        }
        if (url.endsWith("/permissions")) {
          return Promise.reject(new Error("org policy"));
        }
        return Promise.resolve(new Response(JSON.stringify({})));
      })
    );
    await expect(
      savePhotoToRow(
        "tok",
        "folder-1",
        "s1",
        "Tab",
        2,
        1,
        new File(["p"], "p.jpg", { type: "image/jpeg" })
      )
    ).resolves.toBe('=IMAGE("https://lh3.googleusercontent.com/d/img-99")');
  });

  it("covers ensureCategoryTabAndAppend rename/add/append/format failures, multi-group backup, and catalog edge cases", async () => {
    // Rename fails -> falls back to Sheet1; append fails -> throws
    vi.stubGlobal(
      "fetch",
      vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes("fields=spreadsheetId")) {
          return Promise.resolve(
            new Response(
              JSON.stringify({
                spreadsheetId: "s1",
                spreadsheetUrl: "https://docs.google.com/spreadsheets/d/s1/edit",
                properties: { title: "Test" },
                sheets: [{ properties: { sheetId: 1, title: "Hoja 1" } }],
              })
            )
          );
        }
        if (url.includes(":batchUpdate") && init?.method === "POST") {
          return Promise.resolve(new Response("rename denied", { status: 403 }));
        }
        if (url.includes("/values/") && !url.includes(":append")) {
          return Promise.resolve(new Response(JSON.stringify({ values: [] })));
        }
        if (url.includes(":append")) {
          return Promise.resolve(new Response("append denied", { status: 500 }));
        }
        return Promise.resolve(new Response("{}"));
      })
    );

    await expect(
      ensureCategoryTabAndAppend("tok", "s1", category, [{ campos: { titulo: "X" } }], true, {
        useFirstTabIfSingle: true,
      })
    ).rejects.toThrow(/append denied/);

    // addSheet fails -> throws
    vi.stubGlobal(
      "fetch",
      vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes("fields=spreadsheetId")) {
          return Promise.resolve(
            new Response(
              JSON.stringify({
                spreadsheetId: "s1",
                spreadsheetUrl: "https://docs.google.com/spreadsheets/d/s1/edit",
                properties: { title: "Test" },
                sheets: [{ properties: { sheetId: 1, title: "Existing" } }],
              })
            )
          );
        }
        if (url.includes(":batchUpdate") && init?.method === "POST") {
          return Promise.resolve(new Response("cannot add tab", { status: 400 }));
        }
        return Promise.resolve(new Response("{}"));
      })
    );
    await expect(
      ensureCategoryTabAndAppend("tok", "s1", category, [], false, { tabTitle: "NewTab" })
    ).rejects.toThrow(/cannot add tab/);

    // createBackupCopySpreadsheet with 2 groups + non-fatal formatting failure
    vi.stubGlobal(
      "fetch",
      vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes("drive/v3/files?fields=id,name,webViewLink") && init?.method === "POST") {
          return Promise.resolve(new Response(JSON.stringify({ id: "backup-id" })));
        }
        if (url.includes("fields=spreadsheetId")) {
          return Promise.resolve(
            new Response(
              JSON.stringify({
                spreadsheetId: "backup-id",
                spreadsheetUrl: "https://docs.google.com/spreadsheets/d/backup-id/edit",
                properties: { title: "Backup" },
                sheets: [{ properties: { sheetId: 1, title: "Sheet1" } }],
              })
            )
          );
        }
        if (url.includes(":batchUpdate") && init?.method === "POST") {
          const parsed = JSON.parse(String(init.body));
          if (parsed.requests?.[0]?.repeatCell) {
            return Promise.reject(new Error("format failed"));
          }
          return Promise.resolve(
            new Response(
              JSON.stringify({
                replies: [{ addSheet: { properties: { sheetId: 2, title: "Group2" } } }],
              })
            )
          );
        }
        return Promise.resolve(new Response(JSON.stringify({ values: [] })));
      })
    );

    const secondCat: CategoryDefinition = {
      nombre: "Juegos",
      descripcion: "",
      campos: [{ key: "titulo", label: "Título", description: "", tipo: "text" }],
    };
    const backupMeta = await createBackupCopySpreadsheet(
      "tok",
      "folder-1",
      "Copia_Total",
      [
        { categoryDef: category, rows: [{ campos: { titulo: "A" } }] },
        { categoryDef: secondCat, rows: [{ campos: { titulo: "B" } }] },
      ],
      true
    );
    expect(backupMeta.spreadsheetId).toBe("backup-id");

    // loadAllCollectionsCatalog: row with only Fecha Registro skipped; https:// in generic col captured
    vi.stubGlobal(
      "fetch",
      vi.fn((input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes("fields=spreadsheetId")) {
          return Promise.resolve(
            new Response(
              JSON.stringify({
                spreadsheetId: "col-1",
                spreadsheetUrl: "https://docs.google.com/spreadsheets/d/col-1/edit",
                properties: { title: "Cómics" },
                sheets: [{ properties: { sheetId: 1, title: "Principal" } }],
              })
            )
          );
        }
        return Promise.resolve(
          new Response(
            JSON.stringify({
              values: [
                ["Fecha Registro", "Título", "Portada"],
                ["2026-01-01", "", ""],
                ["2026-01-02", "Watchmen", "https://example.com/watchmen.jpg"],
              ],
            })
          )
        );
      })
    );
    const catalog = await loadAllCollectionsCatalog("tok", [
      { id: "col-1", name: "Cómics-MrSheetsCollector", webViewLink: "" },
    ]);
    expect(catalog).toHaveLength(1);
    expect(catalog[0]).toMatchObject({
      coleccion: "Cómics",
      fotoUrl: "https://example.com/watchmen.jpg",
    });

    // Offline readSheetRow when neither single row nor tab cache exists -> throws OfflineError
    idbControls.data.clear();
    setNavigatorOnline(false);
    await expect(readSheetRow(OFFLINE_TOKEN, "missing", "Tab", 2)).rejects.toBeInstanceOf(
      OfflineError
    );
  });
});

describe("firebaseAuth.ts remaining branches", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    hoisted.getApps.mockReturnValue([]);
    hoisted.initializeApp.mockReturnValue({ name: "app" });
    hoisted.getAuth.mockReturnValue({ signOut: vi.fn().mockResolvedValue(undefined) });
    sessionStorage.clear();
    document
      .querySelectorAll('script[src="https://accounts.google.com/gsi/client"]')
      .forEach((el) => el.remove());
    Reflect.deleteProperty(window, "google");
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    Reflect.deleteProperty(window, "google");
    document
      .querySelectorAll('script[src="https://accounts.google.com/gsi/client"]')
      .forEach((el) => el.remove());
  });

  async function importFreshAuth(
    configResponse?: () => Promise<Response>
  ) {
    vi.resetModules();
    vi.stubGlobal(
      "fetch",
      vi.fn(
        configResponse ??
          (async () =>
            new Response(
              JSON.stringify({
                firebase: { apiKey: "k", projectId: "proj-1", appId: "app-1" },
                oAuthClientId: "gis-client",
              }),
              { status: 200 }
            ))
      )
    );
    return import("../../src/lib/firebaseAuth");
  }

  it("handles GisScript dynamic loading, error events, existing script tags, and revoke on logout", async () => {
    const auth = await importFreshAuth();

    // Dynamic script creation + error event
    const pFail = auth.googleSignInDirect();
    await vi.waitFor(() =>
      expect(
        document.querySelector('script[src="https://accounts.google.com/gsi/client"]')
      ).not.toBeNull()
    );
    const createdScript = document.querySelector<HTMLScriptElement>(
      'script[src="https://accounts.google.com/gsi/client"]'
    )!;
    createdScript.onerror?.(new Event("error"));
    await expect(pFail).rejects.toThrow("No se pudo cargar Google Identity Services");

    // Existing script tag already in head -> attaches load listener, but window.google still missing
    const pExisting = auth.googleSignInDirect();
    await vi.waitFor(() => expect(vi.mocked(fetch)).toHaveBeenCalled());
    createdScript.dispatchEvent(new Event("load"));
    await expect(pExisting).rejects.toThrow(
      "Google Identity Services no está disponible todavía"
    );

    // Existing script tag -> error listener
    const pExistingErr = auth.requestGeminiPermission();
    await Promise.resolve();
    createdScript.dispatchEvent(new Event("error"));
    await expect(pExistingErr).rejects.toThrow(
      "No se pudo cargar Google Identity Services"
    );

    // Dynamic script load sets window.google + error_callback + profile fetch network error + logout revoke
    createdScript.remove();
    const revoke = vi.fn();
    let triggerMode: "error_cb" | "ok" = "error_cb";
    const pDynamicErr = auth.googleSignInDirect();
    await vi.waitFor(() =>
      expect(
        document.querySelector('script[src="https://accounts.google.com/gsi/client"]')
      ).not.toBeNull()
    );
    Object.defineProperty(window, "google", {
      configurable: true,
      value: {
        accounts: {
          oauth2: {
            revoke,
            initTokenClient: vi.fn(({ callback, error_callback }) => ({
              requestAccessToken: vi.fn(() => {
                if (triggerMode === "error_cb") {
                  error_callback?.({ type: "popup_closed" });
                } else {
                  callback({
                    access_token: "gis-tok",
                    scope:
                      "openid https://www.googleapis.com/auth/generative-language.retriever",
                  });
                }
              }),
            })),
          },
        },
      },
    });
    document
      .querySelector<HTMLScriptElement>(
        'script[src="https://accounts.google.com/gsi/client"]'
      )!
      .onload?.(new Event("load"));
    await expect(pDynamicErr).rejects.toThrow("popup_closed");

    // Now succeed with fetch throwing on Drive profile -> fallback displayName, then revoke on logout
    triggerMode = "ok";
    vi.mocked(fetch).mockRejectedValueOnce(new Error("network down"));
    const signed = await auth.googleSignInDirect();
    expect(signed).toEqual({
      user: { email: null, displayName: "Cuenta de Google" },
      accessToken: "gis-tok",
    });

    // requestGeminiPermission happy path & error_callback path
    await expect(auth.requestGeminiPermission()).resolves.toBe("gis-tok");
    triggerMode = "error_cb";
    await expect(auth.requestGeminiPermission()).rejects.toThrow("popup_closed");

    auth.preloadGoogleIdentity();
    await auth.logout();
    expect(revoke).toHaveBeenCalledWith("gis-tok");
  });

  it("covers popup cancellation, preferGis shortcut, GIS fallback on popup failure, missing config, and initAuth branches", async () => {
    // 1. Config fetch !ok + neither Firebase nor GIS configured -> googleSignIn throws setup error
    const unconfigured = await importFreshAuth(async () => new Response("err", { status: 500 }));
    const unsubEarly = unconfigured.initAuth(vi.fn(), vi.fn());
    unsubEarly(); // cancelled before loadClientConfig resolves
    await expect(unconfigured.googleSignIn()).rejects.toThrow(
      /Falta configurar el inicio de sesión/
    );
    await expect(unconfigured.requestGeminiPermission()).rejects.toThrow(
      /Falta oAuthClientId/
    );

    // 2. Firebase absent (getAuth throws) + GIS configured -> googleSignIn delegates to GIS, and initAuth reuses cachedUser!
    hoisted.getApps.mockReturnValue([{ name: "existing" }]);
    hoisted.getAuth.mockImplementation(() => {
      throw new Error("bad firebase config");
    });
    const gisOnly = await importFreshAuth(
      async () =>
        new Response(
          JSON.stringify({
            firebase: { apiKey: "k", projectId: "p" },
            oAuthClientId: "gis-only-id",
          }),
          { status: 200 }
        )
    );
    Object.defineProperty(window, "google", {
      configurable: true,
      value: {
        accounts: {
          oauth2: {
            initTokenClient: vi.fn(({ callback }) => ({
              requestAccessToken: vi.fn(() => callback({ access_token: "direct-tok" })),
            })),
          },
        },
      },
    });
    await expect(gisOnly.googleSignIn()).resolves.toMatchObject({
      accessToken: "direct-tok",
    });

    const onCachedSuccess = vi.fn();
    gisOnly.initAuth(onCachedSuccess, vi.fn());
    await vi.waitFor(() =>
      expect(onCachedSuccess).toHaveBeenCalledWith(
        { email: null, displayName: null },
        "direct-tok"
      )
    );
    gisOnly.clearCachedToken();
    expect(gisOnly.getAccessToken()).toBeNull();

    // 3. Firebase active: popup closed by user, missing credential token -> GIS fallback fail, preferGis shortcut
    hoisted.getAuth.mockReturnValue({ signOut: vi.fn().mockResolvedValue(undefined) });
    const fbAuth = await importFreshAuth();
    // Prime resolvedConfig
    const onFail = vi.fn();
    hoisted.onAuthStateChanged.mockImplementation((_a, cb) => {
      cb(null);
      return vi.fn();
    });
    fbAuth.initAuth(vi.fn(), onFail);
    await vi.waitFor(() => expect(onFail).toHaveBeenCalledOnce());

    // Popup closed by user -> surfaces directly without GIS fallback
    hoisted.signInWithPopup.mockRejectedValueOnce({
      code: "auth/popup-closed-by-user",
      message: "closed",
    });
    await expect(fbAuth.googleSignIn()).rejects.toThrow("Cerraste la ventana");

    // Cancelled popup request -> does not fallback to GIS
    hoisted.signInWithPopup.mockRejectedValueOnce({
      code: "auth/cancelled-popup-request",
      message: "dup",
    });
    await expect(fbAuth.googleSignIn()).rejects.toThrow(
      /auth\/cancelled-popup-request/
    );

    // Credential missing accessToken -> falls back to GIS; when GIS also fails, surfaces combined error
    hoisted.signInWithPopup.mockResolvedValueOnce({
      user: { email: "u@example.com", displayName: "U" },
    });
    hoisted.credentialFromResult.mockReturnValueOnce(null);
    Object.defineProperty(window, "google", {
      configurable: true,
      value: {
        accounts: {
          oauth2: {
            initTokenClient: vi.fn(({ callback }) => ({
              requestAccessToken: vi.fn(() => callback({ error: "gis_denied" })),
            })),
          },
        },
      },
    });
    await expect(fbAuth.googleSignIn()).rejects.toThrow(/gis_denied/);

    // preferGis set in sessionStorage -> skips signInWithPopup and uses GIS directly
    sessionStorage.setItem("mrsheets:preferGisSignIn", "1");
    Object.defineProperty(window, "google", {
      configurable: true,
      value: {
        accounts: {
          oauth2: {
            initTokenClient: vi.fn(({ callback }) => ({
              requestAccessToken: vi.fn(() => callback({ access_token: "pref-gis-tok" })),
            })),
          },
        },
      },
    });
    hoisted.signInWithPopup.mockClear();
    await expect(fbAuth.googleSignIn()).resolves.toMatchObject({
      accessToken: "pref-gis-tok",
    });
    expect(hoisted.signInWithPopup).not.toHaveBeenCalled();
  });
});
