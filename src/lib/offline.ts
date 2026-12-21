/**
 * Offline support: connectivity state, a tiny IndexedDB key-value store, the
 * remembered account for offline sessions and the "last synced" timestamp.
 */
import { useEffect, useState } from "react";
import { locale, t } from "./i18n";

// ---- Connectivity ----

export function isOnline(): boolean {
  return typeof navigator === "undefined" ? true : navigator.onLine;
}

export function onOnlineChange(listener: (online: boolean) => void): () => void {
  const on = () => listener(true);
  const off = () => listener(false);
  window.addEventListener("online", on);
  window.addEventListener("offline", off);
  return () => {
    window.removeEventListener("online", on);
    window.removeEventListener("offline", off);
  };
}

export function useOnline(): boolean {
  const [online, setOnline] = useState(isOnline());
  useEffect(() => onOnlineChange(setOnline), []);
  return online;
}

/** Thrown when something needs internet (or a Google session) and there is none. */
export class OfflineError extends Error {
  constructor(message = t("Sin conexión a internet.")) {
    super(message);
    this.name = "OfflineError";
  }
}

/** True for the TypeError fetch() throws when the network is unreachable. */
export function isNetworkError(err: unknown): boolean {
  return err instanceof TypeError || err instanceof OfflineError;
}

/**
 * Placeholder token for an offline session (no Google sign-in possible).
 * Google reads are served from the local copy; writes are refused.
 */
export const OFFLINE_TOKEN = "__offline__";

// ---- IndexedDB key-value store ----

const DB_NAME = "mrsheets-offline";
const STORE = "kv";
let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  dbPromise ??= new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => {
      dbPromise = null;
      reject(req.error);
    };
  });
  return dbPromise;
}

export async function idbGet<T>(key: string): Promise<T | undefined> {
  try {
    const db = await openDb();
    return await new Promise<T | undefined>((resolve, reject) => {
      const req = db.transaction(STORE, "readonly").objectStore(STORE).get(key);
      req.onsuccess = () => resolve(req.result as T | undefined);
      req.onerror = () => reject(req.error);
    });
  } catch (err) {
    console.warn("[offline] idbGet", key, err);
    return undefined;
  }
}

export async function idbSet(key: string, value: unknown): Promise<void> {
  try {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE, "readwrite");
      tx.objectStore(STORE).put(value, key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch (err) {
    console.warn("[offline] idbSet", key, err);
  }
}

/** Every [key, value] whose key starts with the prefix. */
export async function idbEntries<T>(prefix: string): Promise<Array<[string, T]>> {
  try {
    const db = await openDb();
    return await new Promise<Array<[string, T]>>((resolve, reject) => {
      const out: Array<[string, T]> = [];
      const range = IDBKeyRange.bound(prefix, `${prefix}\uffff`);
      const req = db.transaction(STORE, "readonly").objectStore(STORE).openCursor(range);
      req.onsuccess = () => {
        const cursor = req.result;
        if (!cursor) return resolve(out);
        out.push([String(cursor.key), cursor.value as T]);
        cursor.continue();
      };
      req.onerror = () => reject(req.error);
    });
  } catch (err) {
    console.warn("[offline] idbEntries", prefix, err);
    return [];
  }
}

/** Deletes one key from the offline store. */
export async function idbDelete(key: string): Promise<void> {
  try {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE, "readwrite");
      tx.objectStore(STORE).delete(key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch (err) {
    console.warn("[offline] idbDelete", key, err);
  }
}

/** Deletes every key that starts with the prefix (e.g. the Google copy). */
export async function idbDeletePrefix(prefix: string): Promise<void> {
  try {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE, "readwrite");
      const range = IDBKeyRange.bound(prefix, `${prefix}\uffff`);
      tx.objectStore(STORE).delete(range);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch (err) {
    console.warn("[offline] idbDeletePrefix", prefix, err);
  }
}

/** Prefix of the local copy of Google Drive/Sheets reads. */
export const GOOGLE_CACHE_PREFIX = "gapi:";

// ---- Remembered account (for offline sessions) ----

const LAST_USER_KEY = "mrsheets:lastUser";

export interface RememberedUser {
  email: string | null;
  displayName: string | null;
}

export function rememberUser(user: RememberedUser): void {
  try {
    localStorage.setItem(LAST_USER_KEY, JSON.stringify(user));
  } catch {
    // ignore
  }
}

export function getRememberedUser(): RememberedUser | null {
  try {
    const raw = localStorage.getItem(LAST_USER_KEY);
    return raw ? (JSON.parse(raw) as RememberedUser) : null;
  } catch {
    return null;
  }
}

export function forgetUser(): void {
  try {
    localStorage.removeItem(LAST_USER_KEY);
  } catch {
    // ignore
  }
}

// ---- Last time the local copy of the Sheets was refreshed ----

const LAST_SYNC_KEY = "mrsheets:lastSheetsSync";
const SYNC_EVENT = "mrsheets:last-sync-change";

export function markSheetsSynced(): void {
  try {
    localStorage.setItem(LAST_SYNC_KEY, String(Date.now()));
  } catch {
    // ignore
  }
  window.dispatchEvent(new Event(SYNC_EVENT));
}

export function getLastSheetsSync(): number | null {
  try {
    const v = Number(localStorage.getItem(LAST_SYNC_KEY));
    return Number.isFinite(v) && v > 0 ? v : null;
  } catch {
    return null;
  }
}

export function useLastSheetsSync(): number | null {
  const [value, setValue] = useState(getLastSheetsSync());
  useEffect(() => {
    const handler = () => setValue(getLastSheetsSync());
    window.addEventListener(SYNC_EVENT, handler);
    return () => window.removeEventListener(SYNC_EVENT, handler);
  }, []);
  return value;
}

export function formatSyncTime(ts: number | null): string {
  if (!ts) return t("nunca");
  return new Date(ts).toLocaleString(locale(), {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
}
