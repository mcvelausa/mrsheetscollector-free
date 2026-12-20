/// <reference lib="webworker" />
/**
 * Photo "fingerprints" in the browser, without AI and without the server:
 * DINOv2-small (24 MB, downloaded once and kept in the browser cache) turns a
 * photo into 384 numbers; two photos of the same product give close numbers.
 * Runs in a worker so the page doesn't freeze.
 */
import type { FeatureExtractionPipeline } from "@huggingface/transformers";

export const IMAGE_MODEL = "Xenova/dinov2-small";

type Request = { id: number; type: "embed"; image: Blob } | { id: number; type: "warmup" };
type Response = { id: number; vector?: Float32Array; error?: string };

let extractorPromise: Promise<(image: unknown) => Promise<{ data: Float32Array; dims: number[] }>> | null = null;
let RawImage: { fromBlob: (b: Blob) => Promise<unknown> } | null = null;

function getExtractor() {
  extractorPromise ??= (async () => {
    const tf = await import("@huggingface/transformers");
    tf.env.allowLocalModels = false;
    // The ONNX engine comes from the app itself (public/ort), not from a CDN.
    const onnx = tf.env.backends.onnx as { wasm?: { wasmPaths?: unknown; numThreads?: number } };
    if (onnx.wasm) {
      onnx.wasm.wasmPaths = {
        mjs: new URL("/ort/ort-wasm-simd-threaded.mjs", self.location.origin).href,
        wasm: new URL("/ort/ort-wasm-simd-threaded.wasm", self.location.origin).href,
      };
      onnx.wasm.numThreads = 1;
    }
    RawImage = tf.RawImage as unknown as { fromBlob: (b: Blob) => Promise<unknown> };
    const pipe = (await tf.pipeline("image-feature-extraction", IMAGE_MODEL, {
      dtype: "q8",
      device: "wasm",
    })) as unknown as FeatureExtractionPipeline;
    return pipe as unknown as (image: unknown) => Promise<{ data: Float32Array; dims: number[] }>;
  })().catch((err) => {
    extractorPromise = null;
    throw err;
  });
  return extractorPromise;
}

async function embed(image: Blob): Promise<Float32Array> {
  const extract = await getExtractor();
  const out = await extract(await RawImage!.fromBlob(image));
  const d = out.dims[out.dims.length - 1];
  // The first token ([CLS]) sums up the whole photo.
  const v = Float32Array.from(out.data.subarray(0, d));
  let norm = 0;
  for (const x of v) norm += x * x;
  norm = Math.sqrt(norm) || 1;
  for (let i = 0; i < d; i++) v[i] /= norm;
  return v;
}

self.onmessage = async (e: MessageEvent<Request>) => {
  const msg = e.data;
  const reply = (r: Response) => (self as unknown as Worker).postMessage(r);
  try {
    if (msg.type === "warmup") {
      await getExtractor();
      reply({ id: msg.id });
    } else {
      reply({ id: msg.id, vector: await embed(msg.image) });
    }
  } catch (err) {
    reply({ id: msg.id, error: err instanceof Error ? err.message : String(err) });
  }
};
