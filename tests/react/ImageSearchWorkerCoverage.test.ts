import { beforeEach, describe, expect, it, vi } from "vitest";

const transformer = vi.hoisted(() => ({
  env: { allowLocalModels: true, backends: { onnx: { wasm: {} as Record<string, unknown> } } },
  RawImage: { fromBlob: vi.fn(async () => ({ image: true })) },
  pipeline: vi.fn(),
}));

vi.mock("@huggingface/transformers", () => transformer);

describe("image search worker", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.resetModules();
    transformer.env.allowLocalModels = true;
    transformer.env.backends.onnx.wasm = {};
    transformer.RawImage.fromBlob.mockReset().mockResolvedValue({ image: true });
    transformer.pipeline.mockReset();
    vi.restoreAllMocks();
  });

  it("warms the model and normalizes embeddings", async () => {
    const extractor = vi.fn(async () => ({
      data: new Float32Array([3, 4, 100]),
      dims: [1, 2],
    }));
    transformer.pipeline.mockResolvedValue(extractor);
    const reply = vi.spyOn(self, "postMessage").mockImplementation(() => {});
    await import("../../src/lib/imageSearch.worker");

    await self.onmessage?.({ data: { id: 1, type: "warmup" } } as MessageEvent);
    expect(reply).toHaveBeenLastCalledWith({ id: 1 });
    await self.onmessage?.({ data: { id: 2, type: "embed", image: new Blob(["img"]) } } as MessageEvent);
    const vector = reply.mock.calls.at(-1)?.[0] as { id: number; vector: Float32Array };
    expect(vector.id).toBe(2);
    expect(vector.vector[0]).toBeCloseTo(0.6);
    expect(vector.vector[1]).toBeCloseTo(0.8);
    expect(transformer.env.allowLocalModels).toBe(false);
    expect(transformer.pipeline).toHaveBeenCalledWith(
      "image-feature-extraction",
      "Xenova/dinov2-small",
      { dtype: "q8", device: "wasm" }
    );
    expect(transformer.env.backends.onnx.wasm).toMatchObject({ numThreads: 1 });
  });

  it("handles zero vectors, loader failures and non-Error failures", async () => {
    const reply = vi.spyOn(self, "postMessage").mockImplementation(() => {});
    transformer.pipeline.mockResolvedValue(vi.fn(async () => ({
      data: new Float32Array([0, 0]),
      dims: [2],
    })));
    await import("../../src/lib/imageSearch.worker");
    await self.onmessage?.({ data: { id: 3, type: "embed", image: new Blob(["img"]) } } as MessageEvent);
    expect(Array.from((reply.mock.calls.at(-1)?.[0] as { vector: Float32Array }).vector)).toEqual([0, 0]);

    await vi.resetModules();
    transformer.pipeline.mockRejectedValueOnce(new Error("model failed"));
    await import("../../src/lib/imageSearch.worker");
    await self.onmessage?.({ data: { id: 4, type: "warmup" } } as MessageEvent);
    expect(reply).toHaveBeenLastCalledWith({ id: 4, error: "model failed" });

    await vi.resetModules();
    transformer.pipeline.mockRejectedValueOnce("broken");
    await import("../../src/lib/imageSearch.worker");
    await self.onmessage?.({ data: { id: 5, type: "warmup" } } as MessageEvent);
    expect(reply).toHaveBeenLastCalledWith({ id: 5, error: "broken" });
  });
});
