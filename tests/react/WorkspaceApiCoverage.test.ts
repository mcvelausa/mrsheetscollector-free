import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../src/lib/offline", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/lib/offline")>();
  return {
    ...actual,
    idbDelete: vi.fn().mockResolvedValue(undefined),
    idbGet: vi.fn().mockResolvedValue(undefined),
    idbSet: vi.fn().mockResolvedValue(undefined),
    isOnline: vi.fn(() => true),
    markSheetsSynced: vi.fn(),
  };
});

vi.mock("../../src/lib/pendingWrites", () => ({
  flushPendingWrites: vi.fn().mockResolvedValue({ authExpired: false, left: 0 }),
  getPendingWrites: vi.fn().mockResolvedValue([]),
  queueWrite: vi.fn().mockResolvedValue(undefined),
}));

import {
  addSheetTab,
  appendSheetRow,
  areDrivePhotosPublic,
  createDriveFolder,
  createBackupCopySpreadsheet,
  ensureCategoryTabAndAppend,
  ensureFotosSubfolder,
  ensureMrSheetsCollectorFolder,
  extractSpreadsheetId,
  getChosenFolder,
  getDefaultCollectorFolder,
  getSpreadsheetMetadata,
  findOrCreateCategorySpreadsheet,
  headersMatchCategory,
  listAppSpreadsheets,
  listDriveFolders,
  listSpreadsheetsInFolder,
  loadAllCollectionsCatalog,
  readSheetRow,
  readSheetTabRows,
  readSheetTabRowsForDisplay,
  savePhotoToRow,
  sanitizeDriveId,
  setCellNumberFormat,
  setChosenFolder,
  setDrivePhotosPublic,
  updateSheetRowCells,
  uploadPhotoToDrive,
  WorkspaceAuthError,
  WorkspaceServiceDisabledError,
} from "../../src/lib/workspaceApi";
import { idbDelete, idbGet, isOnline, OFFLINE_TOKEN, OfflineError } from "../../src/lib/offline";
import { flushPendingWrites, getPendingWrites, queueWrite } from "../../src/lib/pendingWrites";
import type { CategoryDefinition } from "../../src/types/inventory";

const category: CategoryDefinition = {
  nombre: "Cómics",
  descripcion: "",
  campos: [
    { key: "titulo", label: "Título", description: "", tipo: "text" },
    { key: "cantidad", label: "Cantidad", description: "", tipo: "number" },
    { key: "moneda", label: "Moneda", description: "", tipo: "text" },
  ],
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });

const metadata = (sheets = [{ sheetId: 7, title: "Sheet1" }]) =>
  json({
    spreadsheetId: "sheet-1",
    spreadsheetUrl: "https://docs.google.com/spreadsheets/d/sheet-1/edit",
    properties: { title: "Colección" },
    sheets: sheets.map(({ sheetId, title }) => ({ properties: { sheetId, title } })),
  });

const routeFetch = (
  handler: (url: string, init: RequestInit) => Response | Promise<Response>
) => {
  const fetchMock = vi.fn((input: RequestInfo | URL, init: RequestInit = {}) =>
    handler(String(input), init)
  );
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
};

describe("workspace API coverage", () => {
  beforeEach(() => {
    vi.mocked(isOnline).mockReset().mockReturnValue(true);
    vi.mocked(idbGet).mockReset().mockResolvedValue(undefined);
    vi.mocked(idbDelete).mockReset().mockResolvedValue(undefined);
    vi.mocked(getPendingWrites).mockReset().mockResolvedValue([]);
    vi.mocked(flushPendingWrites)
      .mockReset()
      .mockResolvedValue({ sent: 0, failed: 0, left: 0, authExpired: false });
    vi.mocked(queueWrite).mockReset().mockResolvedValue(undefined);
    localStorage.clear();
  });

  afterEach(() => vi.unstubAllGlobals());

  it("validates Drive IDs and persists preferred folder and photo visibility", () => {
    expect(sanitizeDriveId(" folder_123- ")).toBe("folder_123-");
    expect(() => sanitizeDriveId("bad/id")).toThrow();
    expect(extractSpreadsheetId(" https://docs.google.com/spreadsheets/d/id_1/edit ")).toBe("id_1");
    expect(extractSpreadsheetId(" raw-id ")).toBe("raw-id");

    setChosenFolder({
      id: "folder-1",
      name: "Colección",
      url: "javascript:alert(1)",
    });
    expect(getChosenFolder()).toEqual({
      id: "folder-1",
      name: "Colección",
      url: "https://drive.google.com/drive/folders/folder-1",
    });
    setChosenFolder(null);
    expect(getChosenFolder()).toBeNull();

    expect(areDrivePhotosPublic()).toBe(true);
    setDrivePhotosPublic(false);
    expect(areDrivePhotosPublic()).toBe(false);
    setDrivePhotosPublic(true);
    expect(areDrivePhotosPublic()).toBe(true);
  });

  it("lists Drive and Sheets resources and maps unsafe links to safe fallbacks", async () => {
    const fetchMock = routeFetch((url) => {
      if (url.includes("pageSize=25")) {
        return json({ files: [{ id: "sheet-3", name: "Otro" }] });
      }
      if (url.includes("pageSize=50")) {
        return json({ files: [{ id: "sheet-2", name: "Cómics", webViewLink: "javascript:x" }] });
      }
      if (url.includes("drive/v3/files?q=")) {
        return json({ files: [{ id: "folder-2", name: "Fotos", webViewLink: "https://drive.google.com/custom" }] });
      }
      if (url.includes("sheets.googleapis.com")) return metadata([]);
      return json({ files: [{ id: "sheet-3", name: "Otro" }] });
    });

    expect(await listAppSpreadsheets("token")).toEqual([{ id: "sheet-3", name: "Otro" }]);
    expect(await listDriveFolders("token", "root")).toEqual([
      { id: "folder-2", name: "Fotos", url: "https://drive.google.com/custom" },
    ]);
    expect(await listDriveFolders("token", "root", "  Foto'\\s ")).toHaveLength(1);
    expect(await listSpreadsheetsInFolder("token", "parent-1")).toEqual([
      {
        id: "sheet-2",
        name: "Cómics",
        webViewLink: "https://docs.google.com/spreadsheets/d/sheet-2/edit",
        modifiedTime: undefined,
      },
    ]);
    expect(await getSpreadsheetMetadata("token", "https://docs.google.com/spreadsheets/d/sheet-1/edit")).toEqual({
      spreadsheetId: "sheet-1",
      title: "Colección",
      spreadsheetUrl: "https://docs.google.com/spreadsheets/d/sheet-1/edit",
      sheets: [],
    });
    expect(fetchMock.mock.calls.every(([, init]) => new Headers(init?.headers).get("Authorization") === "Bearer token")).toBe(true);
  });

  it("creates folders, reuses a chosen folder and falls back when it is unavailable", async () => {
    let searchCount = 0;
    routeFetch((url, init) => {
      if (init.method === "POST") return json({ id: "created-1", name: "Nueva" });
      if (url.includes("/files/chosen-1?")) return json({ id: "chosen-1", name: "Mi carpeta" });
      if (url.includes("/files/chosen-2?")) return json({}, 404);
      searchCount++;
      return searchCount === 1
        ? json({ files: [{ id: "existing-1", name: "MrSheetsCollector", webViewLink: "javascript:bad" }] })
        : json({ files: [] });
    });

    setChosenFolder({ id: "chosen-1", name: "Old", url: "" });
    expect((await ensureMrSheetsCollectorFolder("token")).id).toBe("chosen-1");

    setChosenFolder({ id: "chosen-2", name: "Deleted", url: "" });
    expect((await ensureMrSheetsCollectorFolder("token")).id).toBe("existing-1");
    expect(getChosenFolder()).toBeNull();

    expect(await getDefaultCollectorFolder("token")).toMatchObject({
      id: "created-1",
      url: "https://drive.google.com/drive/folders/created-1",
    });
    expect(await createDriveFolder("token", "Sub", "parent-1")).toMatchObject({ id: "created-1" });
  });

  it("uses safe metadata fallbacks and finds or creates category spreadsheets", async () => {
    let spreadsheetSearch = 0;
    routeFetch((url, init) => {
      if (url.includes("sheets.googleapis.com")) {
        return json({
          spreadsheetId: "sheet-1",
          spreadsheetUrl: "javascript:unsafe",
          properties: { title: "Catalog" },
        });
      }
      if (url.includes("files?q=") && url.includes("MrSheetsCollector")) {
        return json({ files: [] });
      }
      if (decodeURIComponent(url).includes("files?q=") && decodeURIComponent(url).includes("Cómics")) {
        spreadsheetSearch++;
        return spreadsheetSearch === 1 ? json({ files: [{ id: "existing-sheet" }] }) : json({ files: [] });
      }
      if (init.method === "POST") return json({ id: "new-sheet" });
      return json({ files: [] });
    });

    await expect(getDefaultCollectorFolder("token")).resolves.toMatchObject({
      id: "new-sheet",
      url: "https://drive.google.com/drive/folders/new-sheet",
    });
    await expect(ensureFotosSubfolder("token", "parent-1")).resolves.toMatchObject({
      id: "new-sheet",
    });
    await expect(getSpreadsheetMetadata("token", "sheet-1")).resolves.toMatchObject({
      spreadsheetUrl: "https://docs.google.com/spreadsheets/d/sheet-1/edit",
      sheets: [],
    });
    await expect(findOrCreateCategorySpreadsheet("token", "parent-1", "Cómics"))
      .resolves.toMatchObject({ spreadsheetId: "sheet-1" });
    await expect(findOrCreateCategorySpreadsheet("token", "parent-1", "Cómics"))
      .resolves.toMatchObject({ spreadsheetId: "sheet-1" });
  });

  it("reads a cached tab when the individual row was never cached", async () => {
    vi.mocked(isOnline).mockReturnValue(false);
    vi.mocked(idbGet)
      .mockResolvedValueOnce(undefined)
      .mockResolvedValue({
        status: 200,
        body: JSON.stringify({ values: [["Header"], ["Cached row"]] }),
        savedAt: Date.now(),
      });

    await expect(readSheetRow(OFFLINE_TOKEN, "sheet-1", "Tab", 2)).resolves.toEqual(["Cached row"]);
  });

  it("saves a photo to a row and keeps the private Drive link when sharing is disabled", async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    routeFetch((url, init) => {
      calls.push({ url, init });
      if (url.includes("files?q=")) return json({ files: [] });
      if (url.includes("/drive/v3/files?fields=")) return json({ id: "photos-folder", name: "Fotos" });
      if (url.includes("upload/drive")) return json({ id: "photo-private" });
      return json({});
    });
    setDrivePhotosPublic(false);
    const value = await savePhotoToRow(
      "token",
      "folder-1",
      "sheet-1",
      "Tab",
      4,
      2,
      new File(["photo"], "cover.jpg", { type: "image/jpeg" })
    );
    expect(value).toBe("https://drive.google.com/file/d/photo-private/view");
    expect(calls.some(({ url }) => url.endsWith("/permissions"))).toBe(false);
    expect(calls.at(-1)?.url).toContain("values:batchUpdate");
  });

  it("uses a recent offline cache, evicts expired data and surfaces authentication and API errors", async () => {
    const cached = { status: 200, body: JSON.stringify({ files: [{ id: "cached", name: "Offline" }] }), savedAt: Date.now() };
    vi.mocked(idbGet).mockResolvedValue(cached);
    vi.mocked(isOnline).mockReturnValue(false);
    expect(await listAppSpreadsheets("token")).toEqual([{ id: "cached", name: "Offline" }]);

    vi.mocked(idbGet).mockResolvedValue({ ...cached, savedAt: Date.now() - 31 * 24 * 60 * 60 * 1000 });
    await expect(listAppSpreadsheets("token")).rejects.toBeInstanceOf(OfflineError);
    expect(idbDelete).toHaveBeenCalledOnce();

    vi.mocked(isOnline).mockReturnValue(true);
    routeFetch(() => json({ error: { message: "expired" } }, 401));
    await expect(listAppSpreadsheets("token")).rejects.toBeInstanceOf(WorkspaceAuthError);

    routeFetch(() =>
      json({
        error: {
          details: [{
            reason: "SERVICE_DISABLED",
            metadata: { consumer: "projects/123", activationUrl: "https://console.cloud.google.com/enable", serviceTitle: "Drive" },
          }],
        },
      }, 403)
    );
    await expect(listAppSpreadsheets("token")).rejects.toMatchObject({
      name: "WorkspaceServiceDisabledError",
      projectNumber: "123",
    } satisfies Partial<WorkspaceServiceDisabledError>);

    routeFetch(() => json({ error: { message: "denied" } }, 403));
    await expect(listAppSpreadsheets("token")).rejects.toThrow(/denied/);

    routeFetch(() => {
      throw new TypeError("network unavailable");
    });
    vi.mocked(idbGet).mockResolvedValue(cached);
    expect(await listAppSpreadsheets("token")).toEqual([{ id: "cached", name: "Offline" }]);
  });

  it("queues edits offline, flushes earlier writes first, and writes rows and formats online", async () => {
    vi.mocked(isOnline).mockReturnValue(false);
    await updateSheetRowCells(OFFLINE_TOKEN, "sheet-1", "Tab", 4, { 0: "=1+1" });
    expect(queueWrite).toHaveBeenCalledWith(expect.objectContaining({ kind: "cells", rowNumber: 4 }));
    await expect(appendSheetRow(OFFLINE_TOKEN, "sheet-1", "Tab", ["x"])).resolves.toBeNull();

    vi.mocked(isOnline).mockReturnValue(true);
    vi.mocked(getPendingWrites).mockResolvedValue([{ id: "pending" }] as never);
    vi.mocked(flushPendingWrites).mockResolvedValue({ sent: 0, failed: 1, authExpired: true, left: 1 });
    await expect(appendSheetRow("token", "sheet-1", "Tab", ["x"])).rejects.toBeInstanceOf(WorkspaceAuthError);
    vi.mocked(flushPendingWrites).mockResolvedValue({ sent: 0, failed: 1, authExpired: false, left: 1 });
    await updateSheetRowCells("token", "sheet-1", "Tab", 4, { 0: 12 });
    expect(queueWrite).toHaveBeenLastCalledWith(expect.objectContaining({ kind: "cells" }));

    vi.mocked(getPendingWrites).mockResolvedValue([]);
    routeFetch((url) => {
      if (url.includes("values:batchUpdate")) return json({});
      if (url.includes(":append")) return json({ updates: { updatedRange: "'Tab'!A12:C12" } });
      return json({});
    });
    await updateSheetRowCells("token", "sheet-1", "A'B", 3, { 0: "safe", 26: 2 });
    await expect(appendSheetRow("token", "sheet-1", "Tab", ["ok"])).resolves.toBe(12);
    await setCellNumberFormat("token", "sheet-1", 7, 3, 1, "$0.00");
    await addSheetTab("token", "sheet-1", "Nueva");
    await updateSheetRowCells("token", "sheet-1", "Tab", 3, {});
  });

  it("reads rows, preserves image formulas for display and falls back to tab cache for a row", async () => {
    routeFetch((url) => {
      if (url.includes("FORMULA")) return json({ values: [["=IMAGE(\"https://example.com/a.png\")", "=1+1"]] });
      return json({ values: [["visible photo", "2"]] });
    });
    expect(await readSheetTabRows("token", "sheet-1", "O'Brien")).toEqual([["visible photo", "2"]]);
    expect(await readSheetTabRowsForDisplay("token", "sheet-1", "Tab")).toEqual([
      ['=IMAGE("https://example.com/a.png")', "2"],
    ]);
    expect(await readSheetRow("token", "sheet-1", "Tab", 2)).toEqual([
      '=IMAGE("https://example.com/a.png")',
      "=1+1",
    ]);

    vi.mocked(isOnline).mockReturnValue(false);
    vi.mocked(idbGet).mockResolvedValueOnce(undefined).mockResolvedValue({
      status: 200,
      body: JSON.stringify({ values: [["h"], ["offline row"]] }),
      savedAt: Date.now(),
    });
    expect(await readSheetRow(OFFLINE_TOKEN, "sheet-1", "Tab", 2)).toEqual(["offline row"]);
  });

  it("creates or renames category tabs, maps custom headers and appends sanitized data", async () => {
    let appendBody: { values: unknown[][] } | undefined;
    let renamed = false;
    routeFetch((url, init) => {
      if (url.includes("spreadsheets/sheet-1?")) return metadata();
      if (url.includes("batchUpdate") && init.method === "POST") {
        const body = JSON.parse(String(init.body));
        if (body.requests[0]?.updateSheetProperties) renamed = true;
        return json({ replies: [{ addSheet: { properties: { sheetId: 8, title: "Cómics" } } }] });
      }
      if (url.includes("/values/") && !url.includes(":append")) return json({ values: [] });
      if (url.includes(":append")) {
        appendBody = JSON.parse(String(init.body));
        return json({});
      }
      return json({});
    });

    await expect(
      ensureCategoryTabAndAppend("token", "sheet-1", category, [{
        campos: { titulo: "=unsafe", cantidad: 2, moneda: "Euros" },
        imageUrl: "https://example.com/photo.png",
      }], true, { useFirstTabIfSingle: true })
    ).resolves.toEqual({ tabTitle: "Cómics", appendedCount: 1 });
    expect(renamed).toBe(true);
    expect(appendBody?.values[0][1]).toBe("Título");
    expect(appendBody?.values[1][1]).toBe("'=unsafe");

    let customValues: unknown[][] = [];
    routeFetch((url, init) => {
      if (url.includes("spreadsheets/sheet-1?")) {
        return metadata([{ sheetId: 7, title: "Cómics" }]);
      }
      if (url.includes("/values/") && !url.includes(":append")) {
        return json({ values: [["Producto", "Stock", "Link", "Vista Previa"]] });
      }
      if (url.includes(":append")) {
        customValues = JSON.parse(String(init.body)).values;
        return json({});
      }
      return json({});
    });
    await ensureCategoryTabAndAppend(
      "token",
      "sheet-1",
      category,
      [{ campos: { titulo: "Batman", cantidad: 5 }, imageUrl: "javascript:bad" }],
      false,
      { tabTitle: " Cómics " }
    );
    expect(customValues[0]).toEqual(["Batman", 5, "", ""]);
    expect(headersMatchCategory(["Fecha Registro", "Título", "Cantidad", "Moneda", "Foto URL", "Vista Previa"], category)).toBe(true);
  });

  it("handles empty sheets, absent add-sheet replies and append response without a row number", async () => {
    routeFetch((url, init) => {
      if (url.includes("fields=spreadsheetId")) return metadata([{ sheetId: 7, title: "Named" }]);
      if (url.includes("batchUpdate") && init.method === "POST") return json({});
      if (url.includes("/values/") && !url.includes(":append")) return json({ values: [] });
      if (url.includes(":append")) return json({ updates: {} });
      return json({});
    });
    await expect(
      ensureCategoryTabAndAppend("token", "sheet-1", category, [], false, { tabTitle: "New" })
    ).resolves.toEqual({ tabTitle: "New", appendedCount: 0 });

    routeFetch((url) => {
      if (url.includes(":append")) return new Response("not json");
      return json({});
    });
    await expect(appendSheetRow("token", "sheet-1", "Tab", ["row"])).resolves.toBeNull();
  });

  it("uploads photos with optional public sharing and queues them when offline", async () => {
    const calls: string[] = [];
    routeFetch((url) => {
      calls.push(url);
      if (url.includes("drive/v3/files?q=")) return json({ files: [{ id: "photos-1", name: "Fotos" }] });
      if (url.includes("upload/drive")) return json({ id: "photo-1" });
      return json({});
    });
    const file = new File(["image"], "mi foto.jpg", { type: "image/jpeg" });
    const uploaded = await uploadPhotoToDrive("token", file, "photos-1");
    expect(uploaded).toMatchObject({
      fileId: "photo-1",
      viewUrl: "https://drive.google.com/file/d/photo-1/view",
      directImageUrl: "https://lh3.googleusercontent.com/d/photo-1",
    });
    expect(calls.some((url) => url.endsWith("/permissions"))).toBe(true);

    vi.mocked(isOnline).mockReturnValue(false);
    await expect(savePhotoToRow(OFFLINE_TOKEN, "folder-1", "sheet-1", "Tab", 2, 4, file)).resolves.toBeNull();
    expect(queueWrite).toHaveBeenCalledWith(expect.objectContaining({ kind: "photo" }));
  });

  it("loads catalog rows while skipping backups, empty rows and unsafe image links", async () => {
    routeFetch((url) => {
      if (url.includes("fields=spreadsheetId")) {
        return metadata([{ sheetId: 1, title: "Tab 1" }, { sheetId: 2, title: "Tab 2" }]);
      }
      if (url.includes("values/") && url.includes("Tab%201")) {
        return json({ values: [
          ["Fecha Registro", "Nombre", "Foto URL", "Vista Previa"],
          ["today", "Batman", "javascript:bad", ""],
          ["", "", "", ""],
          ["today", "Superman", "https://example.com/photo", ""],
        ] });
      }
      return json({ values: [["Nombre"], [""]] });
    });
    const results = await loadAllCollectionsCatalog("token", [
      { id: "backup", name: "Copia_backup", webViewLink: "" },
      { id: "collection", name: "Cómics-MrSheetsCollector", webViewLink: "" },
    ]);
    expect(results).toHaveLength(2);
    expect(results[0]).toMatchObject({
      id: "collection-1-2",
      coleccion: "Cómics (Tab 1)",
      baseColeccion: "Cómics",
      resumen: "Nombre: Batman",
    });
    expect(results[1].fotoUrl).toBe("https://example.com/photo");
  });

  it("returns an offline chosen folder and throws on failed photo upload", async () => {
    setChosenFolder({ id: "chosen-1", name: "Offline", url: "" });
    vi.mocked(isOnline).mockReturnValue(false);
    await expect(ensureMrSheetsCollectorFolder(OFFLINE_TOKEN)).resolves.toMatchObject({ id: "chosen-1" });
    vi.mocked(isOnline).mockReturnValue(true);
    routeFetch(() => json({ error: "upload failed" }, 500));
    await expect(uploadPhotoToDrive("token", new File(["x"], "x.jpg"), "folder-1")).rejects.toThrow(/upload failed/);
  });

  it("creates a backup sheet and skips empty catalog rows", async () => {
    let created = false;
    routeFetch((url, init) => {
      if (url.includes("drive/v3/files?fields=id,name,webViewLink") && init.method === "POST") {
        created = true;
        return json({ id: "backup-sheet" });
      }
      if (url.includes("fields=spreadsheetId")) return metadata([{ sheetId: 7, title: "Sheet1" }]);
      if (url.includes("batchUpdate") && init.method === "POST") {
        return json({ replies: [{ addSheet: { properties: { sheetId: 8, title: "Cómics" } } }] });
      }
      if (url.includes("/values/") && !url.includes(":append")) return json({ values: [] });
      if (url.includes(":append")) return json({});
      return json({});
    });
    await createBackupCopySpreadsheet("token", "folder-1", "Copia", [], false);
    expect(created).toBe(true);

    const catalog = await loadAllCollectionsCatalog("token", [
      { id: "backup-1", name: "Copia_backup", webViewLink: "" },
    ]);
    expect(catalog).toEqual([]);
  });
});
