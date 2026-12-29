import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const storage = vi.hoisted(() => ({ index: undefined as Record<string, Float32Array> | undefined }));

vi.mock("../../src/lib/offline", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/lib/offline")>();
  return {
    ...actual,
    idbDeletePrefix: vi.fn(async () => {
      storage.index = undefined;
    }),
    idbGet: vi.fn(async () => storage.index),
    idbSet: vi.fn(async (_key: string, value: unknown) => {
      storage.index = value as Record<string, Float32Array>;
    }),
    isOnline: vi.fn(() => true),
  };
});

import {
  clearImageIndex,
  searchByImage,
  syncImageIndex,
  VISUAL_MAYBE,
  VISUAL_SURE,
} from "../../src/lib/imageSearch";
import { isOnline } from "../../src/lib/offline";

interface WorkerRequest {
  id: number;
  type: "embed" | "warmup";
}

class TestWorker {
  static instances: TestWorker[] = [];
  static respond = (worker: TestWorker, request: WorkerRequest) => {
    queueMicrotask(() =>
      worker.onmessage?.({ data: { id: request.id, vector: new Float32Array([1, 0]) } } as MessageEvent)
    );
  };
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: ErrorEvent) => void) | null = null;
  messages: WorkerRequest[] = [];
  terminated = false;

  constructor() {
    TestWorker.instances.push(this);
  }

  postMessage(message: WorkerRequest) {
    this.messages.push(message);
    TestWorker.respond(this, message);
  }

  terminate() {
    this.terminated = true;
  }
}

const progress = vi.fn();
const urls = (count: number) => Array.from({ length: count }, (_, i) => `https://example.com/${i}.jpg`);

describe("image search coverage", () => {
  beforeEach(async () => {
    storage.index = undefined;
    for (const worker of TestWorker.instances) {
      worker.onerror?.({ message: "test cleanup" } as ErrorEvent);
    }
    TestWorker.instances = [];
    TestWorker.respond = (worker, request) => {
      queueMicrotask(() =>
        worker.onmessage?.({ data: { id: request.id, vector: new Float32Array([1, 0]) } } as MessageEvent)
      );
    };
    vi.mocked(isOnline).mockReset().mockReturnValue(true);
    vi.stubGlobal("Worker", TestWorker);
    vi.stubGlobal("fetch", vi.fn(() =>
      Promise.resolve(new Response("image", { headers: { "Content-Type": "image/jpeg" } }))
    ));
    progress.mockReset();
    await clearImageIndex();
  });

  afterEach(() => vi.unstubAllGlobals());

  it("skips empty, duplicate, already-indexed, offline and aborted work", async () => {
    const controller = new AbortController();
    await syncImageIndex([], progress, controller.signal);
    expect(progress).not.toHaveBeenCalled();

    await syncImageIndex([
      "https://drive.google.com/file/d/shared-id/view",
      "https://drive.google.com/uc?id=shared-id",
    ], progress, controller.signal);
    expect(progress).toHaveBeenCalledWith({ indexed: 0, total: 1 });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(storage.index).toHaveProperty("drive:shared-id");

    await syncImageIndex(["https://drive.google.com/file/d/shared-id/view"], progress, controller.signal);
    expect(fetch).toHaveBeenCalledTimes(1);

    vi.mocked(isOnline).mockReturnValue(false);
    await syncImageIndex(urls(1), progress, controller.signal);
    expect(fetch).toHaveBeenCalledTimes(1);

    vi.mocked(isOnline).mockReturnValue(true);
    controller.abort();
    await syncImageIndex(urls(1), progress, controller.signal);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("indexes photos, reports progress, deduplicates links and returns ranked matches", async () => {
    const controller = new AbortController();
    const [first, second] = urls(2);
    TestWorker.respond = (worker, request) => {
      const vector = request.type === "embed" && worker.messages.length === 2
        ? new Float32Array([0, 1])
        : new Float32Array([1, 0]);
      queueMicrotask(() => worker.onmessage?.({ data: { id: request.id, vector } } as MessageEvent));
    };
    await syncImageIndex([first, second, first, ""], progress, controller.signal);
    expect(progress).toHaveBeenNthCalledWith(1, { indexed: 0, total: 2 });
    expect(progress).toHaveBeenLastCalledWith({ indexed: 2, total: 2 });
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(storage.index).toHaveProperty(first);

    TestWorker.respond = (worker, request) => {
      queueMicrotask(() =>
        worker.onmessage?.({ data: { id: request.id, vector: new Float32Array([1, 0]) } } as MessageEvent)
      );
    };
    const result = await searchByImage(new Blob(["query"]), [first, second, first]);
    expect(result).toMatchObject({ indexed: 2, total: 2 });
    expect(result.matches[0].url).toBe(first);
    expect(result.matches[0].score).toBeCloseTo(1);
    expect(result.matches).toHaveLength(2);
    expect(VISUAL_SURE).toBeGreaterThan(VISUAL_MAYBE);
  });

  it("returns no matches without invoking the worker when no catalog image is indexed", async () => {
    await expect(searchByImage(new Blob(["query"]), urls(2))).resolves.toEqual({
      matches: [],
      indexed: 0,
      total: 2,
    });
    expect(TestWorker.instances).toHaveLength(0);
  });

  it("marks bad downloads as failed for the session and retries after clearing the index", async () => {
    const controller = new AbortController();
    const url = "https://example.com/not-an-image";
    vi.stubGlobal("fetch", vi.fn()
      .mockResolvedValueOnce(new Response("text", { headers: { "Content-Type": "text/plain" } }))
      .mockResolvedValueOnce(new Response("text", { headers: { "Content-Type": "text/plain" } })));
    await syncImageIndex([url], progress, controller.signal);
    await syncImageIndex([url], progress, controller.signal);
    expect(fetch).toHaveBeenCalledOnce();

    await clearImageIndex();
    await syncImageIndex([url], progress, controller.signal);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("resets a streak of download misses, rethrows aborts and stops after worker failure", async () => {
    const controller = new AbortController();
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("", { status: 503 })));
    await syncImageIndex(urls(6), progress, controller.signal);
    expect(fetch).toHaveBeenCalledTimes(5);

    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new DOMException("Aborted", "AbortError")));
    await expect(syncImageIndex(["https://example.com/abort.jpg"], progress, controller.signal))
      .rejects.toMatchObject({ name: "AbortError" });

    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(
      new Response("image", { headers: { "Content-Type": "image/jpeg" } })
    ));
    TestWorker.respond = (worker) => {
      queueMicrotask(() => worker.onerror?.({ message: "worker crashed" } as ErrorEvent));
    };
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await syncImageIndex(["https://example.com/worker.jpg"], progress, controller.signal);
    expect(warn).toHaveBeenCalledWith("[image-search]", expect.any(Error));
    expect(TestWorker.instances[0].terminated).toBe(true);
  });
});
