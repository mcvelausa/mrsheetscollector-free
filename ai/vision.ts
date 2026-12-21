/**
 * What object is on a photo and its colour, without AI in the cloud. The
 * object: words on the photo first ("lip oil", "ISBN"…), otherwise CLIP
 * (transformers.js + onnxruntime) on this server with the model saved in
 * models/; it never connects to the internet (`npm run models` downloads it
 * once). The colour is measured from the pixels (ai/color.ts).
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { dominantColorName } from "./color";

const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url));
const MODELS_DIR =
  path.basename(MODULE_DIR) === "ai"
    ? path.resolve(MODULE_DIR, "..", "models")
    : path.resolve(MODULE_DIR, "models");
/** Memory limit of this container (cgroup), or null when there's none. */
function memoryLimitBytes(): number | null {
  for (const file of ["/sys/fs/cgroup/memory.max", "/sys/fs/cgroup/memory/memory.limit_in_bytes"]) {
    try {
      const n = Number(fs.readFileSync(file, "utf8").trim());
      // "max" or a huge number = no limit.
      if (Number.isFinite(n) && n > 0 && n < 2 ** 50) return n;
    } catch {
      // not there
    }
  }
  return null;
}

/**
 * The photo model. VISION_MODEL chooses it ("off" turns it off). Otherwise it
 * depends on the memory: the large one needs ~1.2 GB, the small one ~0.6 GB;
 * with less than 1 GB (small hosting plans) it's off, so the server doesn't
 * run out of memory. Text, barcodes and the search in the sheets still work.
 */
function pickModel(): string {
  const chosen = process.env.VISION_MODEL?.trim();
  if (chosen) {
    if (/^(off|none|no|false|0)$/i.test(chosen)) return "";
    if (!/^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/.test(chosen) || chosen.includes("..")) return "";
    return chosen;
  }
  const limit = memoryLimitBytes();
  const GB = 1024 ** 3;
  if (limit === null || limit >= 3 * GB) return "Xenova/clip-vit-large-patch14";
  if (limit >= 1 * GB) return "Xenova/clip-vit-base-patch32";
  return "";
}
export const MODEL_ID = pickModel();

/** Object types: Spanish name for the sheet ↔ English prompt for CLIP. Add more here. */
const OBJECTS: Array<[string, string]> = [
  ["CD de música", "a music CD case"],
  ["Disco de vinilo", "a vinyl record"],
  ["Casete", "an audio cassette tape"],
  ["DVD / Blu-ray", "a DVD or Blu-ray movie case"],
  ["Videojuego", "a video game case"],
  ["Libro", "a book"],
  ["Cómic", "a comic book"],
  ["Revista", "a magazine"],
  ["Figura", "an action figure"],
  ["Funko Pop", "a Funko Pop vinyl figure in its box"],
  ["Muñeca", "a doll"],
  ["Peluche", "a stuffed toy"],
  ["Carta coleccionable", "a trading card"],
  ["Moneda", "a coin"],
  ["Billete", "a banknote"],
  ["Sello", "a postage stamp"],
  ["Póster", "a poster"],
  ["Barra de labios", "a lipstick"],
  ["Brillo / aceite de labios", "a lip gloss or lip oil"],
  ["Paleta de maquillaje", "a makeup palette"],
  ["Esmalte de uñas", "a nail polish bottle"],
  ["Perfume", "a perfume bottle"],
  ["Crema", "a jar or tube of cream"],
  ["Champú / gel", "a shampoo or shower gel bottle"],
  ["Reloj", "a wristwatch"],
  ["Joya", "a piece of jewelry"],
  ["Gafas de sol", "sunglasses"],
  ["Bolso", "a handbag"],
  ["Cartera", "a wallet"],
  ["Zapatos", "a pair of shoes"],
  ["Ropa", "a piece of clothing"],
  ["Gorra / sombrero", "a cap or hat"],
  ["Taza", "a mug"],
  ["Botella", "a bottle"],
  ["Coche de juguete", "a toy car"],
  ["Juguete de construcción", "a building blocks toy set"],
  ["Juego de mesa", "a board game box"],
  ["Puzle", "a jigsaw puzzle box"],
  ["Auriculares", "headphones"],
  ["Aparato electrónico", "an electronic device"],
  ["Vela", "a candle"],
  ["Utensilio de cocina", "a kitchen utensil"],
  ["Alimento", "a food package"],
];

/** Words on the photo that say what it is (checked in order, before CLIP). */
const TEXT_HINTS: Array<[RegExp, string]> = [
  [/lip\s*(oil|gloss|balm)|brillo\s*de\s*labios|aceite\s*de\s*labios|b[aá]lsamo\s*labial/i, "Brillo / aceite de labios"],
  [/lipstick|barra\s*de\s*labios|pintalabios/i, "Barra de labios"],
  [/eyeshadow|sombras?\s*de\s*ojos|makeup\s*palette|paleta/i, "Paleta de maquillaje"],
  [/nail\s*polish|esmalte/i, "Esmalte de uñas"],
  [/eau\s*de\s*(parfum|toilette)|perfume|parfum|cologne/i, "Perfume"],
  [/shampoo|champ[uú]|shower\s*gel|gel\s*de\s*ducha/i, "Champú / gel"],
  [/\bcream\b|\bcrema\b|lotion|loci[oó]n|moisturi[sz]er/i, "Crema"],
  [/funko/i, "Funko Pop"],
  [/playstation|\bps[2-5]\b|xbox|nintendo|game\s*boy/i, "Videojuego"],
  [/blu-?ray|\bdvd\b/i, "DVD / Blu-ray"],
  [/vinyl|vinilo|\b33\s*rpm\b|\b45\s*rpm\b/i, "Disco de vinilo"],
  [/compact\s*disc|\bcd\b|cd-rom/i, "CD de música"],
  [/c[oó]mics?\b|marvel|dc\s*comics/i, "Cómic"],
  [/candle|\bvela\b/i, "Vela"],
  [/kcal|nutrition\s*facts|informaci[oó]n\s*nutricional|valor\s*energ/i, "Alimento"],
];


/** Spanish names of the object types the local model knows (also a guide for the AI). */
export const OBJECT_NAMES: string[] = OBJECTS.map(([es]) => es);

export interface VisionResult {
  /** Spanish object name, or "" when unsure. */
  objeto: string;
  color: string;
  objetoScore: number;
  colorScore: number;
  /** Where the object came from. */
  objetoFrom: "text" | "barcode" | "image" | "";
}

type Classifier = (
  image: unknown,
  labels: string[],
  options: { hypothesis_template: string }
) => Promise<Array<{ label: string; score: number }>>;

let classifierPromise: Promise<{ classify: Classifier; RawImage: { fromBlob: (b: Blob) => Promise<unknown> } }> | null =
  null;

function getClassifier() {
  if (!classifierPromise) {
    classifierPromise = (async () => {
      if (!MODEL_ID) {
        throw new Error("photo model off (VISION_MODEL=off or less than 1 GB of memory)");
      }
      const tf = await import("@huggingface/transformers");
      tf.env.cacheDir = MODELS_DIR;
      tf.env.localModelPath = MODELS_DIR;
      // In production the model must already exist on disk (never download remote weights at runtime).
      const onDisk = fs.existsSync(path.join(MODELS_DIR, MODEL_ID, "onnx"));
      const isProd = process.env.NODE_ENV === "production";
      if (!onDisk && isProd) {
        throw new Error(`photo model ${MODEL_ID} missing from models/ in production`);
      }
      tf.env.allowRemoteModels = !onDisk && !isProd;
      if (!onDisk) console.log(`[vision] ${MODEL_ID} not in models/: downloading it once…`);
      const rawRev = process.env.VISION_MODEL_REVISION?.trim();
      const revision = rawRev && /^[a-f0-9]{7,40}$/i.test(rawRev) ? rawRev : undefined;
      const classify = (await tf.pipeline("zero-shot-image-classification", MODEL_ID, {
        dtype: "q8",
        ...(revision ? { revision } : {}),
      })) as unknown as Classifier;
      return { classify, RawImage: tf.RawImage as unknown as { fromBlob: (b: Blob) => Promise<unknown> } };
    })().catch((err) => {
      classifierPromise = null;
      throw err;
    });
  }
  return classifierPromise;
}

/** Loads the model in the background so the first photo is fast. */
export function warmUpVision(): void {
  const limit = memoryLimitBytes();
  console.log(
    `[vision] photo model: ${MODEL_ID || "off"}` +
      (limit ? ` (memory limit ${(limit / 1024 ** 3).toFixed(1)} GB)` : "")
  );
  if (!MODEL_ID) return;
  getClassifier().catch((err) =>
    console.warn("[vision] model not available (run `npm run models`):", err instanceof Error ? err.message : err)
  );
}

/** Below this, the answer is too doubtful to write in the sheet. */
const MIN_OBJECT_SCORE = 0.35;

/**
 * Object type and main colour of a JPEG/PNG photo. The text read from the
 * photo and the barcode kinds (isbn/issn) help with the object.
 */
export async function describePhoto(
  image: Buffer,
  text = "",
  barcodeKinds: string[] = []
): Promise<VisionResult> {
  const color = await dominantColorName(image).catch(() => "");

  const hint = TEXT_HINTS.find(([re]) => re.test(text))?.[1];
  if (hint) return { objeto: hint, color, objetoScore: 1, colorScore: 1, objetoFrom: "text" };
  if (barcodeKinds.includes("isbn")) return { objeto: "Libro", color, objetoScore: 1, colorScore: 1, objetoFrom: "barcode" };
  if (barcodeKinds.includes("issn")) return { objeto: "Revista", color, objetoScore: 1, colorScore: 1, objetoFrom: "barcode" };

  const { classify, RawImage } = await getClassifier();
  const raw = await RawImage.fromBlob(new Blob([new Uint8Array(image)]));
  const objects = await classify(raw, OBJECTS.map(([, en]) => en), { hypothesis_template: "a photo of {}." });
  const top = objects[0];
  const name = OBJECTS.find(([, en]) => en === top?.label)?.[0] ?? "";
  const sure = Boolean(top && top.score >= MIN_OBJECT_SCORE);
  return {
    objeto: sure ? name : "",
    color,
    objetoScore: top?.score ?? 0,
    colorScore: 1,
    objetoFrom: sure ? "image" : "",
  };
}
