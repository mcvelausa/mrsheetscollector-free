// Downloads the image model (object type) into models/ once. After that the
// server uses it from disk and never connects to the internet for it.
import path from "node:path";
import { fileURLToPath } from "node:url";
import { env, pipeline } from "@huggingface/transformers";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
env.cacheDir = path.join(root, "models");
const MODEL_ID = process.env.VISION_MODEL?.trim() || "Xenova/clip-vit-large-patch14";
if (!/^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/.test(MODEL_ID) || MODEL_ID.includes("..")) {
  throw new Error(`Invalid VISION_MODEL: ${MODEL_ID}`);
}
const rawRev = process.env.VISION_MODEL_REVISION?.trim();
const revision = rawRev && /^[a-f0-9]{7,40}$/i.test(rawRev) ? rawRev : undefined;
console.log(`Downloading ${MODEL_ID}${revision ? ` @ ${revision}` : ""} to models/...`);
await pipeline("zero-shot-image-classification", MODEL_ID, {
  dtype: "q8",
  ...(revision ? { revision } : {}),
});
console.log("Done.");
