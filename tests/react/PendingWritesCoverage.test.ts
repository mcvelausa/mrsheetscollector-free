import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  writes: [] as Array<Record<string, unknown>>,
  cache: [] as Array<[string, { status: number; body: string; savedAt: number }]>,
  email: "collector@example.com" as string | null,
}));

vi.mock("../../src/lib/offline", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/lib/offline")>();
  return {
    ...actual,
    getRememberedUser: vi.fn(() =>
      state.email ? { email: state.email, displayName: "Collector" } : null
    ),
    idbEntries: vi.fn(async <T>() => state.cache as Array<[string, T]>),
    idbGet: vi.fn(async <T>() => state.writes as T),
    idbSet: vi.fn(async (key: string, value: unknown) => {
      if (key === "pending:writes") {
        state.writes = value as Array<Record<string, unknown>>;
      } else {
        const index = state.cache.findIndex(([cacheKey]) => cacheKey === key);
        if (index >= 0) state.cache[index][1] = value as (typeof state.cache)[number][1];
      }
    }),
  };
});

import {
  clearPendingWrites,
  flushPendingWrites,
  getPendingWrites,
  isSafePendingWriteUrl,
  pendingPhotoFor,
  queueWrite,
} from "../../src/lib/pendingWrites";
import { OFFLINE_TOKEN } from "../../src/lib/offline";

const validUrl = "https://sheets.googleapis.com/v4/spreadsheets/sheet-1/values:batchUpdate";

const write = (overrides: Record<string, unknown> = {}) => ({
  url: validUrl,
  method: "POST" as const,
  body: "{}",
  spreadsheetId: "sheet-1",
  tabTitle: "Tab",
  kind: "cells" as const,
  rowNumber: 2,
  changes: { 0: "Batman" },
  ...overrides,
});

const savedWrite = (overrides: Record<string, unknown> = {}) => ({
  ...write(),
  id: "queued-1",
  at: Date.now(),
  ownerEmail: "collector@example.com",
  ...overrides,
});

const seedWrites = async (writes: Array<Record<string, unknown>>) => {
  await clearPendingWrites();
  for (const queued of writes) await queueWrite(queued as ReturnType<typeof write>);
};

describe("pending write coverage", () => {
  beforeEach(async () => {
    state.cache = [];
    state.email = "collector@example.com";
    await clearPendingWrites();
    state.writes = [];
  });

  afterEach(() => vi.unstubAllGlobals());

  it("validates replay URLs and queues edits into the local cached tab", async () => {
    expect(isSafePendingWriteUrl(validUrl)).toBe(true);
    expect(isSafePendingWriteUrl("http://sheets.googleapis.com/v4/spreadsheets/id")).toBe(false);
    expect(isSafePendingWriteUrl("https://user:pass@sheets.googleapis.com/v4/spreadsheets/id")).toBe(false);
    expect(isSafePendingWriteUrl("https://evil.example/v4/spreadsheets/id")).toBe(false);
    expect(isSafePendingWriteUrl("not a url")).toBe(false);

    state.cache = [[
      `gapi:https://sheets.googleapis.com/v4/spreadsheets/sheet-1/values/${encodeURIComponent("'Tab'!A:ZZ")}`,
      { status: 200, body: JSON.stringify({ values: [["Name"], ["Old"]] }), savedAt: 1 },
    ]];
    await queueWrite(write({ changes: { 0: "=unsafe", 1: "2" } }));
    expect(await getPendingWrites()).toHaveLength(1);
    expect((await getPendingWrites())[0]).toMatchObject({
      kind: "cells",
      ownerEmail: "collector@example.com",
    });
    expect(JSON.parse(state.cache[0][1].body)).toEqual({ values: [["Name"], ["=unsafe", "2"]] });

    await queueWrite(write({
      kind: "append",
      values: ["Superman"],
      changes: undefined,
      rowNumber: undefined,
    }));
    expect(JSON.parse(state.cache[0][1].body).values).toEqual([
      ["Name"],
      ["=unsafe", "2"],
      ["Superman"],
    ]);
  });

  it("skips malformed, unrelated, formatting and photo cache updates", async () => {
    const prefix = "gapi:https://sheets.googleapis.com/v4/spreadsheets/sheet-1/values/";
    state.cache = [
      [`${prefix}%E0%A4%A`, { status: 200, body: "{}", savedAt: 1 }],
      [`${prefix}${encodeURIComponent("'Other'!A:ZZ")}`, { status: 200, body: "{}", savedAt: 1 }],
      [`${prefix}${encodeURIComponent("'Tab'!A:ZZ")}`, { status: 200, body: "{", savedAt: 1 }],
    ];
    await queueWrite(write({ kind: "format" }));
    await queueWrite(write({ kind: "photo" }));
    await queueWrite(write());
    expect(state.cache.every(([, value]) => value.body === "{}" || value.body === "{")).toBe(true);
  });

  it("finds the newest matching pending photo and clears the queue", async () => {
    const first = new File(["first"], "first.jpg");
    const newest = new File(["newest"], "newest.jpg");
    await queueWrite(write({ kind: "photo", photo: { file: first, folderId: "folder", col: 0 } }));
    await queueWrite(write({ kind: "photo", photo: { file: newest, folderId: "folder", col: 0 } }));
    expect(await pendingPhotoFor("sheet-1", "Tab", 2)).toBe(newest);
    expect(await pendingPhotoFor("unknown", "Tab", 2)).toBeNull();

    await clearPendingWrites();
    expect(await getPendingWrites()).toEqual([]);
    expect(await pendingPhotoFor("sheet-1", "Tab", 2)).toBeNull();
  });

  it("drops cross-account and unsafe writes, sends successes and reports refused writes", async () => {
    await seedWrites([
      savedWrite({ ownerEmail: "someone@example.com" }),
      savedWrite({ url: "https://evil.example/not-sheets" }),
      savedWrite({ id: "sent", body: '{"ok":true}' }),
      savedWrite({ id: "refused" }),
    ]);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.stubGlobal("fetch", vi.fn()
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(new Response("bad request", { status: 400 })));

    await expect(flushPendingWrites("token")).resolves.toEqual({
      sent: 1,
      failed: 3,
      left: 0,
      authExpired: false,
    });
    expect(warn).toHaveBeenCalledOnce();
    expect(state.writes).toEqual([]);
  });

  it("waits for sign-in, authorization recovery, server retry and network retry", async () => {
    await seedWrites([savedWrite()]);
    await expect(flushPendingWrites(OFFLINE_TOKEN)).resolves.toMatchObject({ left: 1 });
    await expect(flushPendingWrites("")).resolves.toMatchObject({ left: 1 });

    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("", { status: 401 })));
    await expect(flushPendingWrites("token")).resolves.toMatchObject({
      sent: 0,
      left: 1,
      authExpired: true,
    });

    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("", { status: 503 })));
    await expect(flushPendingWrites("token")).resolves.toMatchObject({ left: 1 });

    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("offline")));
    await expect(flushPendingWrites("token")).resolves.toMatchObject({ left: 1 });
  });

  it("replays queued photos through Drive and Sheets, including multi-letter columns", async () => {
    const file = new File(["photo"], "cover.jpg", { type: "image/jpeg" });
    await seedWrites([
      write({
        kind: "photo",
        url: "",
        rowNumber: 4,
        photo: { file, folderId: "folder-1", col: 27 },
      }),
    ]);
    const requests: Array<{ url: string; init: RequestInit }> = [];
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = String(input);
      requests.push({ url, init });
      if (url.includes("files?q=")) {
        return new Response(JSON.stringify({ files: [{ id: "photos-1", name: "Fotos" }] }));
      }
      if (url.includes("upload/drive")) return new Response(JSON.stringify({ id: "photo-1" }));
      if (url.endsWith("/permissions")) return new Response("restricted", { status: 403 });
      return new Response(JSON.stringify({}));
    }));

    await expect(flushPendingWrites("token")).resolves.toMatchObject({
      sent: 1,
      failed: 0,
      left: 0,
    });
    const sheetWrite = requests.at(-1);
    expect(sheetWrite?.url).toContain("sheets.googleapis.com");
    expect(JSON.parse(String(sheetWrite?.init.body)).data[0]).toMatchObject({
      range: "'Tab'!AB4",
      values: [['=IMAGE("https://lh3.googleusercontent.com/d/photo-1")']],
    });
  });

  it("handles invalid photo spreadsheet IDs and authentication failures", async () => {
    const file = new File(["photo"], "cover.jpg", { type: "image/jpeg" });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await seedWrites([
      write({
        kind: "photo",
        spreadsheetId: "bad/id",
        url: "",
        photo: { file, folderId: "folder-1", col: 0 },
      }),
    ]);
    await expect(flushPendingWrites("token")).resolves.toMatchObject({ failed: 1, left: 0 });

    await seedWrites([
      write({
        kind: "photo",
        url: "",
        photo: { file, folderId: "folder-1", col: 0 },
      }),
    ]);
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("expired", { status: 401 })));
    await expect(flushPendingWrites("token")).resolves.toMatchObject({
      authExpired: true,
      left: 1,
    });
    expect(warn).toHaveBeenCalledWith("[pending-writes] refused", 400, "Invalid spreadsheetId");
  });

  it("drops queued writes from an unknown account and handles malformed cache entries", async () => {
    state.email = null;
    await seedWrites([savedWrite()]);
    await expect(flushPendingWrites("token")).resolves.toMatchObject({
      failed: 1,
      left: 0,
    });

    state.cache = [[
      "gapi:https://sheets.googleapis.com/v4/spreadsheets/sheet-1/values/%27Tab%27!A:ZZ",
      { status: 200, body: JSON.stringify({ values: [] }), savedAt: 1 },
    ]];
    await queueWrite(write({ ownerEmail: null }));
    expect(state.writes).toHaveLength(1);
  });
});
