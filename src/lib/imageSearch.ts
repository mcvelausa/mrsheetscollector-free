/**
 * Search by photo without AI, all in the browser: each catalog photo gets a
 * fingerprint (imageSearch.worker.ts) saved on this device (IndexedDB). A new
 * photo is compared with them here: no server model, no internet needed once
 * the catalog photos are prepared. Works on any hosting plan.
 */
import { authHeader } from "./apiAuth";
import { idbDeletePrefix, idbGet, idbSet, isOnline } from "./offline";

export interface ImageIndexProgress {
  indexed: number;
  total: number;
}

export interface VisualMatch {
  url: string;
  /** 0–1: how alike the photos are. */
  score: number;
}

/** Same product for sure / maybe the same product. */
export const VISUAL_SURE = 0.8;
export const VISUAL_MAYBE = 0.65;

const INDEX_KEY = "imgidx:dinov2-small:v1";

// ---- Worker ----

let worker: Worker | null = null;
let nextId = 1;
const pending = new Map<number, { resolve: (v?: Float32Array) => void; reject: (e: Error) => void }>();

function getWorker(): Worker {
  if (!worker) {
    worker = new Worker(new URL("./imageSearch.worker.ts", import.meta.url), { type: "module" });
    worker.onmessage = (e: MessageEvent<{ id: number; vector?: Float32Array; error?: string }>) => {
      const p = pending.get(e.data.id);
      if (!p) return;
      pending.delete(e.data.id);
      if (e.data.error) p.reject(new Error(e.data.error));
      else p.resolve(e.data.vector);
    };
    worker.onerror = (e) => {
      for (const p of pending.values()) p.reject(new Error(e.message || "worker"));
      pending.clear();
      worker?.terminate();
      worker = null;
    };
  }
  return worker;
}

function ask(msg: { type: "embed"; image: Blob } | { type: "warmup" }): Promise<Float32Array | undefined> {
  const id = nextId++;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    getWorker().postMessage({ id, ...msg });
  });
}

async function embed(image: Blob): Promise<Float32Array> {
  const v = await ask({ type: "embed", image });
  if (!v) throw new Error("no vector");
  return v;
}

// ---- Index (on this device) ----

let index: Map<string, Float32Array> | null = null;
/** Photos that couldn't be downloaded or read: not retried in this session. */
const failed = new Set<string>();

async function loadIndex(): Promise<Map<string, Float32Array>> {
  if (index) return index;
  const stored = await idbGet<Record<string, Float32Array>>(INDEX_KEY);
  index = new Map(Object.entries(stored ?? {}));
  return index;
}

async function saveIndex(): Promise<void> {
  if (!index) return;
  await idbSet(INDEX_KEY, Object.fromEntries(index));
}

/** Same photo, same key: Drive links by file id, the rest by URL. */
function photoKey(url: string): string {
  const id =
    url.match(/drive\.google\.com\/file\/d\/([\w-]+)/)?.[1] ||
    url.match(/drive\.google\.com\/(?:uc|open|thumbnail)\?(?:.*&)?id=([\w-]+)/)?.[1] ||
    url.match(/lh3\.googleusercontent\.com\/d\/([\w-]+)/)?.[1];
  return id ? `drive:${id}` : url.trim();
}

/** A small copy of a catalog photo, through the app's server (Drive has no CORS). */
async function downloadThumb(url: string, signal: AbortSignal): Promise<Blob | null> {
  try {
    const res = await fetch(`/api/photo-thumb?url=${encodeURIComponent(url)}`, {
      signal,
      headers: authHeader(),
    });
    if (!res.ok) return null;
    const blob = await res.blob();
    return blob.type.startsWith("image/") ? blob : null;
  } catch (err) {
    if ((err as Error).name === "AbortError") throw err;
    return null;
  }
}

/** Clears cached visual search fingerprints from memory and IndexedDB (e.g. on sign-out). */
export async function clearImageIndex(): Promise<void> {
  index = null;
  failed.clear();
  await idbDeletePrefix("imgidx:");
}

/**
 * Adds the catalog photos that are missing to the index on this device, one
 * by one, until all are in, the signal aborts or there's no internet.
 */
export async function syncImageIndex(
  urls: string[],
  onProgress: (p: ImageIndexProgress) => void,
  signal: AbortSignal
): Promise<void> {
  const byKey = new Map<string, string>();
  for (const url of urls) if (url && !byKey.has(photoKey(url))) byKey.set(photoKey(url), url);
  if (byKey.size === 0) return;
  const idx = await loadIndex();
  const report = () =>
    onProgress({ indexed: [...byKey.keys()].filter((k) => idx.has(k)).length, total: byKey.size });
  report();
  let unsaved = 0;
  let misses = 0;
  const recentMisses: string[] = [];
  try {
    for (const [key, url] of byKey) {
      if (signal.aborted || !isOnline()) break;
      if (idx.has(key) || failed.has(key)) continue;
      const thumb = await downloadThumb(url, signal);
      if (!thumb) {
        failed.add(key);
        recentMisses.push(key);
        // Many in a row: probably no connection to the server. Those aren't
        // broken links: try them again later.
        if (++misses >= 5) {
          recentMisses.forEach((k) => failed.delete(k));
          break;
        }
        continue;
      }
      misses = 0;
      recentMisses.length = 0;
      try {
        idx.set(key, await embed(thumb));
      } catch (err) {
        failed.add(key);
        console.warn("[image-search]", err);
        if (String(err).includes("Failed to fetch") || String(err).includes("worker")) break;
        continue;
      }
      report();
      if (++unsaved >= 10) {
        unsaved = 0;
        await saveIndex();
      }
    }
  } finally {
    if (unsaved > 0) await saveIndex();
  }
}

/** The catalog photos most like this one (only those already prepared). */
export async function searchByImage(
  photo: Blob,
  urls: string[]
): Promise<{ matches: VisualMatch[]; indexed: number; total: number }> {
  const idx = await loadIndex();
  const byKey = new Map<string, string>();
  for (const url of urls) if (url && !byKey.has(photoKey(url))) byKey.set(photoKey(url), url);
  const known = [...byKey].filter(([k]) => idx.has(k));
  if (known.length === 0) return { matches: [], indexed: 0, total: byKey.size };
  const q = await embed(photo);
  const matches = known
    .map(([k, url]) => {
      const v = idx.get(k)!;
      let dot = 0;
      for (let i = 0; i < v.length; i++) dot += v[i] * q[i];
      return { url, score: dot };
    })
    .sort((a, b) => b.score - a.score)
    .slice(0, 8);
  return { matches, indexed: known.length, total: byKey.size };
}
