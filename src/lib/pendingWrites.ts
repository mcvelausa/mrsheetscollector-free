/**
 * Edits made without internet (or without a Google session): they wait in
 * IndexedDB, are shown right away in the local copy of the Sheets, and are
 * sent to Google, in order, when there is a connection again.
 */
import { useEffect, useState } from "react";
import { buildImageFormula } from "./driveImage";
import { getRememberedUser, GOOGLE_CACHE_PREFIX, idbEntries, idbGet, idbSet, OFFLINE_TOKEN } from "./offline";

export interface PendingWrite {
  id: string;
  url: string;
  method: "POST" | "PUT";
  body: string;
  /** For the local copy: which tab and what changed. */
  spreadsheetId: string;
  tabTitle: string;
  kind: "cells" | "append" | "format" | "photo";
  /** kind "photo": uploaded to Drive (Fotos) and put in that column. */
  photo?: { file: File; folderId: string; col: number };
  rowNumber?: number;
  changes?: Record<number, string | number>;
  values?: Array<string | number>;
  /** Account email that queued the edit (prevents cross-account replay). */
  ownerEmail?: string | null;
  at: number;
}

const QUEUE_KEY = "pending:writes";
const QUEUE_EVENT = "mrsheets:pending-writes";

let queue: PendingWrite[] | null = null;
let chain: Promise<unknown> = Promise.resolve();

/** Runs the queue operations one after the other. */
function serial<T>(fn: () => Promise<T>): Promise<T> {
  const next = chain.then(fn, fn);
  chain = next.catch(() => undefined);
  return next;
}

async function load(): Promise<PendingWrite[]> {
  queue ??= (await idbGet<PendingWrite[]>(QUEUE_KEY)) ?? [];
  return queue;
}

async function save(list: PendingWrite[]): Promise<void> {
  queue = list;
  await idbSet(QUEUE_KEY, list);
  window.dispatchEvent(new Event(QUEUE_EVENT));
}

export async function getPendingWrites(): Promise<PendingWrite[]> {
  return [...(await load())];
}

/** Number of edits waiting to be sent to Google Sheets. */
export function usePendingWritesCount(): number {
  const [count, setCount] = useState(queue?.length ?? 0);
  useEffect(() => {
    const update = () => void load().then((q) => setCount(q.length));
    update();
    window.addEventListener(QUEUE_EVENT, update);
    return () => window.removeEventListener(QUEUE_EVENT, update);
  }, []);
  return count;
}

// ---- Local copy: show the edit right away ----

const VALUES_URL = (spreadsheetId: string) =>
  `${GOOGLE_CACHE_PREFIX}https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}/values/`;

interface CachedResponse {
  status: number;
  body: string;
  savedAt: number;
}

function quotedTab(tabTitle: string): string {
  return `'${tabTitle.replace(/'/g, "''")}'`;
}

/** Changes the saved reads of that tab as if Google had them already. */
async function applyToLocalCopy(w: PendingWrite): Promise<void> {
  if (w.kind === "format" || w.kind === "photo") return;
  const prefix = VALUES_URL(w.spreadsheetId);
  const tab = quotedTab(w.tabTitle);
  for (const [key, cached] of await idbEntries<CachedResponse>(prefix)) {
    let range: string;
    try {
      range = decodeURIComponent(key.slice(prefix.length).split("?")[0]);
    } catch {
      continue;
    }
    const whole = range === `${tab}!A:ZZ`;
    const oneRow = w.rowNumber !== undefined && range === `${tab}!A${w.rowNumber}:ZZ${w.rowNumber}`;
    if (!whole && !oneRow) continue;
    let data: { values?: unknown[][] };
    try {
      data = JSON.parse(cached.body);
    } catch {
      continue;
    }
    const values = (data.values ??= []);
    if (w.kind === "append" && whole && w.values) {
      values.push(w.values.map((v) => String(v)));
    } else if (w.kind === "cells" && w.changes && w.rowNumber !== undefined) {
      const index = whole ? w.rowNumber - 1 : 0;
      while (values.length <= index) values.push([]);
      const row = values[index];
      for (const [col, value] of Object.entries(w.changes)) {
        const c = Number(col);
        while (row.length <= c) row.push("");
        row[c] = String(value);
      }
    } else {
      continue;
    }
    await idbSet(key, { ...cached, body: JSON.stringify(data) });
  }
}

/** Keeps the edit to send later, and shows it in the local copy now. */
export function queueWrite(w: Omit<PendingWrite, "id" | "at">): Promise<void> {
  return serial(async () => {
    const item: PendingWrite = {
      ...w,
      ownerEmail: w.ownerEmail ?? getRememberedUser()?.email ?? null,
      id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
      at: Date.now(),
    };
    await save([...(await load()), item]);
    await applyToLocalCopy(item);
  });
}

/** Clears all queued offline edits (e.g. on sign-out). */
export function clearPendingWrites(): Promise<void> {
  return serial(async () => {
    await save([]);
  });
}

// ---- Sending them ----

/** Only allow replaying queued offline writes against the official Google Sheets v4 API. */
export function isSafePendingWriteUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    return (
      parsed.protocol === "https:" &&
      !parsed.username &&
      !parsed.password &&
      parsed.hostname.toLowerCase() === "sheets.googleapis.com" &&
      parsed.pathname.startsWith("/v4/spreadsheets/")
    );
  } catch {
    return false;
  }
}

/** Uploads a waiting photo to Drive and writes it in its cell. */
async function sendPhoto(token: string, w: PendingWrite): Promise<Response> {
  if (!/^[a-zA-Z0-9_-]{1,200}$/.test(w.spreadsheetId || "")) {
    return new Response("Invalid spreadsheetId", { status: 400 });
  }
  const { areDrivePhotosPublic, ensureFotosSubfolder, uploadPhotoToDrive } = await import("./workspaceApi");
  const p = w.photo!;
  let cellValue: string;
  try {
    const fotos = await ensureFotosSubfolder(token, p.folderId);
    const uploaded = await uploadPhotoToDrive(token, p.file, fotos.id);
    cellValue = areDrivePhotosPublic()
      ? buildImageFormula(uploaded.directImageUrl)
      : uploaded.viewUrl;
  } catch (err) {
    const e = err as Error;
    if (e.name === "WorkspaceAuthError") return new Response("", { status: 401 });
    if (e.name === "OfflineError" || e instanceof TypeError) throw err; // try later
    return new Response(e.message, { status: 400 });
  }
  let col = "";
  for (let n = p.col + 1; n > 0; n = Math.floor((n - 1) / 26)) {
    col = String.fromCharCode(65 + ((n - 1) % 26)) + col;
  }
  return fetch(
    `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(w.spreadsheetId)}/values:batchUpdate`,
    {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        valueInputOption: "USER_ENTERED",
        data: [{ range: `'${w.tabTitle.replace(/'/g, "''")}'!${col}${w.rowNumber}`, values: [[cellValue]] }],
      }),
    }
  );
}

/** A photo for that row still waiting to be uploaded (to show it meanwhile). */
export async function pendingPhotoFor(
  spreadsheetId: string,
  tabTitle: string,
  rowNumber: number
): Promise<File | null> {
  const list = await load();
  for (let i = list.length - 1; i >= 0; i--) {
    const w = list[i];
    if (w.kind === "photo" && w.spreadsheetId === spreadsheetId && w.tabTitle === tabTitle && w.rowNumber === rowNumber) {
      return w.photo?.file ?? null;
    }
  }
  return null;
}

export interface FlushResult {
  sent: number;
  /** Refused by Google (e.g. the tab was deleted): dropped. */
  failed: number;
  /** Still waiting (no connection or the session expired). */
  left: number;
  authExpired: boolean;
}

/** Sends the waiting edits to Google, oldest first. */
export function flushPendingWrites(token: string): Promise<FlushResult> {
  return serial(async () => {
    const result: FlushResult = { sent: 0, failed: 0, left: 0, authExpired: false };
    if (!token || token === OFFLINE_TOKEN) {
      result.left = (await load()).length;
      return result;
    }
    const currentEmail = getRememberedUser()?.email?.toLowerCase() ?? null;
    let list = await load();
    while (list.length > 0) {
      const w = list[0];
      // Drop edits queued under a different Google account (or when current account email is unknown)
      // so data and OAuth tokens never cross accounts.
      if (w.ownerEmail && (!currentEmail || w.ownerEmail.toLowerCase() !== currentEmail)) {
        result.failed++;
        list = list.slice(1);
        await save(list);
        continue;
      }
      if (w.kind !== "photo" && !isSafePendingWriteUrl(w.url)) {
        result.failed++;
        list = list.slice(1);
        await save(list);
        continue;
      }
      let res: Response;
      try {
        res = w.kind === "photo" ? await sendPhoto(token, w) : await fetch(w.url, {
          method: w.method,
          headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
          body: w.body,
        });
      } catch {
        break; // no connection: try later
      }
      if (res.status === 401) {
        result.authExpired = true;
        break;
      }
      if (res.status === 429 || res.status >= 500) break; // try later
      if (res.ok) result.sent++;
      else {
        result.failed++;
        console.warn("[pending-writes] refused", res.status, await res.text().catch(() => ""));
      }
      list = list.slice(1);
      await save(list);
    }
    result.left = list.length;
    return result;
  });
}
