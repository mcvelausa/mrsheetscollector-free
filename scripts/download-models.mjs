// Downloads the image model (object type) into models/ once. After that the
// server uses it from disk and never connects to the internet for it.
import path from "node:path";
import { fileURLToPath } from "node:url";
import { env, pipeline } from "@huggingface/transformers";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
env.cacheDir = path.join(root, "models");
const MODEL_ID = process.env.VISION_MODEL?.trim() || "Xenova/clip-vit-large-patch14";
console.log(`Downloading ${MODEL_ID} to models/...`);
await pipeline("zero-shot-image-classification", MODEL_ID, { dtype: "q8" });
console.log("Done.");
