// Copies the browser readers into public/, so the app serves them itself and
// they never need the internet: the text reader (Tesseract: worker, engine,
// Spanish + English data) in public/tesseract/ and the ONNX engine for the
// search by photo in public/ort/.
import fs from "node:fs";
import zlib from "node:zlib";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const nm = path.join(root, "node_modules");
const out = path.join(root, "public");

const files = [
  ["tesseract.js/dist/worker.min.js", "tesseract/worker.min.js"],
  ["tesseract.js-core/tesseract-core-lstm.wasm.js", "tesseract/core/tesseract-core-lstm.wasm.js"],
  ["tesseract.js-core/tesseract-core-simd-lstm.wasm.js", "tesseract/core/tesseract-core-simd-lstm.wasm.js"],
  ["tesseract.js-core/tesseract-core-relaxedsimd-lstm.wasm.js", "tesseract/core/tesseract-core-relaxedsimd-lstm.wasm.js"],
  ["onnxruntime-web/dist/ort-wasm-simd-threaded.mjs", "ort/ort-wasm-simd-threaded.mjs"],
  ["onnxruntime-web/dist/ort-wasm-simd-threaded.wasm", "ort/ort-wasm-simd-threaded.wasm"],
  // Unzipped: some servers send .gz files as "already compressed" and the
  // reader would then unzip them twice.
  ["@tesseract.js-data/spa/4.0.0_best_int/spa.traineddata.gz", "tesseract/lang/spa.traineddata"],
  ["@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz", "tesseract/lang/eng.traineddata"],
];

for (const [from, to] of files) {
  const src = path.join(nm, from);
  const dest = path.join(out, to);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const unzip = src.endsWith(".gz") && !dest.endsWith(".gz");
  if (fs.existsSync(dest) && fs.statSync(dest).mtimeMs >= fs.statSync(src).mtimeMs) continue;
  if (unzip) fs.writeFileSync(dest, zlib.gunzipSync(fs.readFileSync(src)));
  else fs.copyFileSync(src, dest);
}
console.log("Browser reader files ready in public/tesseract/ and public/ort/");
