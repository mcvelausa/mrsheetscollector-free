import "dotenv/config";
import express from "express";
import type { Request, Response } from "express";
import os from "os";
import path from "path";
import { L, langStore } from "./ai/lang";
import { readPhotoText, warmUpOcr } from "./ai/ocr";
import { describePhoto, OBJECT_NAMES, warmUpVision } from "./ai/vision";
import { checkOwnership, EmptyQueryError, type CheckOwnershipInput } from "./shared/ownership";
import { COLOR_NAMES } from "./ai/color";
import { readPhotoBarcodes } from "./ai/barcode";
import sharp from "sharp";
import { fileURLToPath } from "url";
import {
  formatAiError,
  generateJson,
  isProviderConfigured,
  listProviders,
  missingKeyMessage,
  defaultProvider,
  PROVIDER_INFO,
  resolveProvider,
  runWithGoogleAccount,
  isLocalOnly,
  checkGoogleAccountGemini,
  searchWebUrls,
  shouldAskProvider,
} from "./ai/providers.ts";

interface CategoryField {
  key: string;
  label: string;
  description: string;
  tipo: "text" | "number";
}

interface CategoryDefinition {
  nombre: string;
  descripcion: string;
  campos: CategoryField[];
}

interface AnalyzeBody {
  imageBase64?: string;
  mimeType?: string;
  forcedCategory?: string;
  categories?: CategoryDefinition[];
}

interface AnalyzeTextBody {
  productQuery?: string;
  forcedCategory?: string;
  categories?: CategoryDefinition[];
}

interface CategorizeRowsBody {
  headers?: string[];
  rows?: string[][];
  forcedCategory?: string;
  categories?: CategoryDefinition[];
  /** AI switched off: map columns by header name instead. */
  noAi?: boolean;
}

interface FindProductImageBody {
  query?: string;
  collectionName?: string;
  referenceImageBase64?: string;
  referenceMimeType?: string;
  referenceImageUrl?: string;
}

type CheckOwnershipBody = CheckOwnershipInput;

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);


function isPriceField(field: CategoryField): boolean {
  return /\b(precio|price|costo|coste|importe|valor)\b/i.test(
    `${field.key} ${field.label}`
  );
}

function isCurrencyField(field: CategoryField): boolean {
  return /\b(moneda|currency|divisa)\b/i.test(`${field.key} ${field.label}`);
}

function isQuantityField(field: CategoryField): boolean {
  return /\b(cantidad|stock|unidades|qty|quantity|ejemplares)\b/i.test(
    `${field.key} ${field.label}`
  );
}

function isTitleLikeField(field: CategoryField): boolean {
  return /\b(titulo|t[ií]tulo|title|nombre|name|producto|product|obra|serie)\b/i.test(
    `${field.key} ${field.label}`
  );
}

function isNumberLikeField(field: CategoryField): boolean {
  const combined = `${field.key} ${field.label}`.trim();
  return (
    /\b(numero|n[uú]mero|num|number|tomo|volumen|vol|ejemplar|issue)\b/i.test(
      combined
    ) || /(^|\s)(n[°º]|#)(\s|$)/i.test(combined)
  );
}

function isMeaningfulCellValue(val: unknown): boolean {
  const s = String(val ?? "").trim();
  if (!s) return false;
  if (/^(-+|n\/a|null|undefined|sin\s+(t[ií]tulo|n[uú]mero))$/i.test(s)) {
    return false;
  }
  return true;
}

/**
 * Without AI: match each source column to a collection field by name
 * ("Título" ↔ "titulo", "Editorial" ↔ "editorial"...), exact match first,
 * then one name containing the other.
 */
function mapRowByHeaders(
  category: CategoryDefinition,
  headers: string[],
  row: string[]
): { campos: Record<string, string>; imageUrl: string } {
  const norm = (v: string) =>
    String(v ?? "")
      .toLowerCase()
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/[^a-z0-9]+/g, " ")
      .trim();
  const headerNorms = headers.map(norm);
  const used = new Set<number>();
  const campos: Record<string, string> = {};

  // Usual alternative column names, keyed by normalized field name.
  const ALIASES: Record<string, string[]> = {
    numero: ["n", "no", "num", "nro", "number", "tomo", "vol", "volumen"],
    titulo: ["title", "nombre", "name", "producto", "articulo"],
    editorial: ["publisher", "editor", "marca", "brand"],
    precio: ["price", "pvp", "coste", "costo", "importe", "valor"],
    moneda: ["currency", "divisa"],
    autor: ["author", "autores", "guionista", "escritor"],
    cantidad: ["qty", "quantity", "unidades", "stock", "uds"],
    notas: ["notes", "nota", "observaciones", "comentarios"],
    fecha: ["date", "ano", "year"],
  };

  const findColumn = (field: CategoryField): number => {
    const base = [norm(field.label), norm(field.key)].filter(Boolean);
    const names = [
      ...base,
      ...base.flatMap((n) => ALIASES[n] ?? []),
    ];
    let idx = headerNorms.findIndex((h, i) => !used.has(i) && names.includes(h));
    if (idx < 0) {
      idx = headerNorms.findIndex(
        (h, i) =>
          !used.has(i) &&
          h.length >= 3 &&
          names.some((n) => n.length >= 3 && (h.includes(n) || n.includes(h)))
      );
    }
    return idx;
  };

  for (const field of category.campos) {
    const idx = findColumn(field);
    if (idx >= 0) {
      used.add(idx);
      campos[field.key] = String(row[idx] ?? "").trim();
    }
  }

  const imageUrl =
    row.map((c) => String(c ?? "").trim()).find((c) => /^https:\/\//i.test(c)) || "";
  return { campos, imageUrl };
}

function isValidImportedProduct(
  category: CategoryDefinition,
  campos: Record<string, string | number>
): boolean {
  const titleFields = category.campos.filter(isTitleLikeField);

  if (titleFields.length > 0) {
    return titleFields.some((f) => isMeaningfulCellValue(campos[f.key]));
  }

  return category.campos.some(
    (f) =>
      !isPriceField(f) &&
      !isCurrencyField(f) &&
      !isQuantityField(f) &&
      isMeaningfulCellValue(campos[f.key])
  );
}

function detectCurrency(raw: unknown): "Pesetas" | "Euros" | "Dolares" | "" {
  const s = String(raw ?? "").trim().toLowerCase();
  if (!s) return "";
  if (/\b(ptas?|pesetas?|esp)\b|pts\.?/i.test(s)) {
    return "Pesetas";
  }
  if (/€|\beur\b|\beuros?\b/.test(s)) {
    return "Euros";
  }
  if (/\$|\busd\b|\bd[oó]lar(?:es)?\b|\bdollars?\b|us\$/i.test(s)) {
    return "Dolares";
  }
  return "";
}

function parseLocalizedNumber(raw: unknown): number | null {
  if (typeof raw === "number") {
    return Number.isFinite(raw) ? raw : null;
  }
  const str = String(raw ?? "").trim();
  if (!str) return null;

  const match = str.match(/-?\d[\d.,\s]*\d|-?\d/);
  if (!match) return null;

  let token = match[0].replace(/\s+/g, "");
  const hasComma = token.includes(",");
  const hasDot = token.includes(".");

  if (hasComma && hasDot) {
    if (token.lastIndexOf(",") > token.lastIndexOf(".")) {
      token = token.replace(/\./g, "").replace(",", ".");
    } else {
      token = token.replace(/,/g, "");
    }
  } else if (hasComma) {
    if (/^-?\d{1,3}(,\d{3})+$/.test(token)) {
      token = token.replace(/,/g, "");
    } else {
      token = token.replace(",", ".");
    }
  } else if (hasDot) {
    if (/^-?\d{1,3}(\.\d{3}){2,}$/.test(token)) {
      token = token.replace(/\./g, "");
    }
  }

  const num = Number(token);
  return Number.isFinite(num) ? num : null;
}

function safeJsonParse<T>(raw: string | undefined, fallback: T): T {
  const trimmed = (raw || "").trim();
  if (!trimmed) return fallback;
  try {
    return JSON.parse(trimmed) as T;
  } catch {
    const fenced =
      trimmed.match(/```json\s*([\s\S]*?)\s*```/i) ||
      trimmed.match(/(\{[\s\S]*\}|\[[\s\S]*\])/);
    if (fenced && fenced[1]) {
      try {
        return JSON.parse(fenced[1]) as T;
      } catch {
        return fallback;
      }
    }
    return fallback;
  }
}

function buildExtractionSchema(category: CategoryDefinition) {
  const properties: Record<string, Record<string, unknown>> = {};
  const required: string[] = [];

  for (const field of category.campos) {
    if (!field.key || properties[field.key]) continue;
    required.push(field.key);
    if (isCurrencyField(field)) {
      properties[field.key] = {
        type: "string",
        description:
          'Moneda del precio: devuelve exactamente "Pesetas", "Euros" o "Dolares", o cadena vacía "" si no hay precio ni moneda.',
      };
    } else if (isPriceField(field)) {
      properties[field.key] = {
        type: "string",
        description: `${
          field.description || field.label
        }. Devuelve SOLO el número sin símbolo de moneda (ej. "19.95") o "" si no se conoce.`,
      };
    } else if (field.tipo === "number") {
      properties[field.key] = {
        type: "number",
        description: field.description || field.label,
      };
    } else {
      properties[field.key] = {
        type: "string",
        description: field.description || field.label,
      };
    }
  }

  if (Object.keys(properties).length === 0) {
    properties.nombre = { type: "string", description: "Nombre del producto" };
    required.push("nombre");
  }

  return {
    type: "object",
    properties,
    required,
  };
}

function normalizeFieldsForCategory(
  category: CategoryDefinition,
  rawEntries:
    | Array<{ key: string; value: string | number }>
    | Record<string, string | number>,
  sourceContext?: { headers?: string[]; row?: string[] }
): Record<string, string | number> {
  const map = new Map<string, string | number>();
  if (Array.isArray(rawEntries)) {
    for (const entry of rawEntries) {
      if (entry.key) {
        map.set(entry.key, entry.value ?? "");
      }
    }
  } else if (rawEntries && typeof rawEntries === "object") {
    for (const [k, v] of Object.entries(rawEntries)) {
      map.set(k, v ?? "");
    }
  }

  // Detect currency across Gemini currency field, Gemini price fields, and original imported row
  let detectedCurrency: "Pesetas" | "Euros" | "Dolares" | "" = "";

  for (const field of category.campos) {
    if (isCurrencyField(field)) {
      const c = detectCurrency(map.get(field.key));
      if (c) {
        detectedCurrency = c;
        break;
      }
    }
  }

  if (!detectedCurrency) {
    for (const field of category.campos) {
      if (isPriceField(field)) {
        const c = detectCurrency(map.get(field.key));
        if (c) {
          detectedCurrency = c;
          break;
        }
      }
    }
  }

  if (!detectedCurrency && sourceContext?.row) {
    const headers = sourceContext.headers || [];
    for (let i = 0; i < sourceContext.row.length; i++) {
      const cell = String(sourceContext.row[i] ?? "").trim();
      const hdr = String(headers[i] ?? "").trim();
      if (!cell) continue;
      const isPriceOrCurrencyHeader =
        /\b(precio|price|costo|coste|importe|valor|moneda|currency|divisa|pvp)\b/i.test(
          hdr
        );
      const looksLikePriceCell =
        /^\s*(?:[$€]|usd|eur|us\$|ptas?|pts\.?)?\s*-?\d+(?:[.,\s]\d+)*\s*(?:[$€]|usd|eur|euros?|d[oó]lar(?:es)?|dollars?|ptas?|pts\.?|pesetas?)?\s*$/i.test(
          cell
        );
      if (isPriceOrCurrencyHeader || looksLikePriceCell) {
        const c = detectCurrency(cell);
        if (c) {
          detectedCurrency = c;
          break;
        }
      }
    }
  }

  const normalized: Record<string, string | number> = {};
  for (const field of category.campos) {
    const rawVal = map.get(field.key) ?? "";

    if (isCurrencyField(field)) {
      normalized[field.key] = detectCurrency(rawVal) || detectedCurrency || "";
    } else if (isPriceField(field)) {
      const parsed = parseLocalizedNumber(rawVal);
      normalized[field.key] = parsed !== null ? parsed : "";
    } else if (field.tipo === "number") {
      const parsed = parseLocalizedNumber(rawVal);
      normalized[field.key] =
        parsed !== null ? parsed : isQuantityField(field) ? 1 : "";
    } else {
      normalized[field.key] = String(rawVal);
    }
  }
  return normalized;
}

function isSafeHttpUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      return false;
    }
    const host = parsed.hostname.toLowerCase();
    if (
      host === "localhost" ||
      host === "127.0.0.1" ||
      host.startsWith("10.") ||
      host.startsWith("192.168.") ||
      host.startsWith("169.254.")
    ) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

async function fetchImageAsBase64(
  imageUrl: string
): Promise<{ imageBase64: string; mimeType: string; sourceUrl: string } | null> {
  if (!isSafeHttpUrl(imageUrl)) return null;

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 7000);
    const resp = await fetch(imageUrl, {
      signal: controller.signal,
      headers: {
        "User-Agent":
          "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36",
        Accept: "image/*,*/*;q=0.8",
      },
    });
    clearTimeout(timer);

    if (!resp.ok) return null;
    const contentType = (resp.headers.get("content-type") || "").toLowerCase();
    if (!contentType.startsWith("image/")) return null;

    const arrBuf = await resp.arrayBuffer();
    if (arrBuf.byteLength === 0 || arrBuf.byteLength > 6 * 1024 * 1024) {
      return null;
    }

    const mimeType = contentType.split(";")[0].trim() || "image/jpeg";
    const imageBase64 = Buffer.from(arrBuf).toString("base64");
    return { imageBase64, mimeType, sourceUrl: imageUrl };
  } catch {
    return null;
  }
}

function extractOgImageFromHtml(html: string, baseUrl: string): string[] {
  const candidates: string[] = [];
  const patterns = [
    /<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)["']/gi,
    /<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:image["']/gi,
    /<meta[^>]+name=["']twitter:image["'][^>]+content=["']([^"']+)["']/gi,
    /<meta[^>]+content=["']([^"']+)["'][^>]+name=["']twitter:image["']/gi,
  ];

  for (const regex of patterns) {
    let match: RegExpExecArray | null;
    while ((match = regex.exec(html)) !== null) {
      const raw = match[1]?.trim();
      if (raw) {
        try {
          const resolved = new URL(raw, baseUrl).toString();
          if (!candidates.includes(resolved)) {
            candidates.push(resolved);
          }
        } catch {
          // Ignore invalid URL
        }
      }
    }
  }
  return candidates;
}

async function fetchOpenLibraryCover(query: string): Promise<{
  imageBase64: string;
  mimeType: string;
  sourceUrl: string;
} | null> {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 6000);
    const resp = await fetch(
      `https://openlibrary.org/search.json?q=${encodeURIComponent(query)}&limit=5`,
      { signal: controller.signal }
    );
    clearTimeout(timer);
    if (!resp.ok) return null;

    const data = (await resp.json()) as {
      docs?: Array<{ cover_i?: number }>;
    };
    const coverId = data.docs?.find((d) => d.cover_i)?.cover_i;
    if (!coverId) return null;

    const coverUrl = `https://covers.openlibrary.org/b/id/${coverId}-L.jpg`;
    return await fetchImageAsBase64(coverUrl);
  } catch {
    return null;
  }
}

async function fetchWikipediaImage(query: string): Promise<{
  imageBase64: string;
  mimeType: string;
  sourceUrl: string;
} | null> {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 6000);
    const resp = await fetch(
      `https://es.wikipedia.org/w/api.php?action=query&generator=search&gsrsearch=${encodeURIComponent(
        query
      )}&gsrlimit=3&prop=pageimages&piprop=thumbnail&pithumbsize=600&format=json`,
      { signal: controller.signal }
    );
    clearTimeout(timer);
    if (!resp.ok) return null;

    const data = (await resp.json()) as {
      query?: {
        pages?: Record<string, { thumbnail?: { source?: string } }>;
      };
    };
    const pages = Object.values(data.query?.pages || {});
    for (const p of pages) {
      if (p.thumbnail?.source) {
        const fetched = await fetchImageAsBase64(p.thumbnail.source);
        if (fetched) return fetched;
      }
    }
    return null;
  } catch {
    return null;
  }
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: "25mb" }));
  // Gemini with the user's Google account: the sign-in token travels with
  // each AI request (only used to call Gemini, never stored).
  app.use((req: Request, _res: Response, next) => {
    runWithGoogleAccount(req.header("x-google-token"), req.header("x-google-project"), next);
  });
  app.use((req, _res, next) => {
    const lang = req.header("x-lang") === "en" ? "en" : "es";
    langStore.run(lang, next);
  });

  // Addresses of this computer on the local network (Wi-Fi), so the phone can
  // open the app while the server runs here.
  app.get("/api/lan-addresses", (req: Request, res: Response) => {
    const port = req.socket.localPort;
    const urls = Object.values(os.networkInterfaces())
      .flat()
      .filter((a) => a && a.family === "IPv4" && !a.internal)
      .map((a) => `http://${a!.address}:${port}`);
    res.json({ urls });
  });

  app.get("/api/health", (_req: Request, res: Response) => {
    res.json({ ok: true });
  });

  // Can the signed-in Google account use Gemini (no API key)?
  app.post("/api/gemini-account", async (_req: Request, res: Response) => {
    if (isLocalOnly()) {
      res.json({ ok: false, reason: "local-only" });
      return;
    }
    if (process.env.GEMINI_API_KEY?.trim()) {
      res.json({ ok: true, viaKey: true });
      return;
    }
    res.json(await checkGoogleAccountGemini());
  });

  app.get("/api/ai-providers", async (_req: Request, res: Response) => {
    res.json({
      default: defaultProvider(),
      ask: shouldAskProvider(),
      providers: await listProviders(),
    });
  });

  app.post("/api/analyze", async (req: Request, res: Response) => {
    const provider = resolveProvider(req.header("x-ai-provider"));
    try {
      const body = req.body as AnalyzeBody;
      const imageBase64 = body.imageBase64?.trim();
      const mimeType = body.mimeType || "image/jpeg";
      const forcedCategory = body.forcedCategory || "auto";
      const categories = Array.isArray(body.categories) ? body.categories : [];

      if (!imageBase64) {
        res.status(400).json({ error: L("Falta la imagen para analizar.", "The image to analyze is missing.") });
        return;
      }

      if (categories.length === 0) {
        res.status(400).json({
          error: L("Debe haber al menos una colección configurada.", "At least one collection must be set up."),
        });
        return;
      }

      if (!isProviderConfigured(provider)) {
        res.status(500).json({ error: missingKeyMessage(provider) });
        return;
      }

      let selectedCategory =
        forcedCategory !== "auto"
          ? categories.find((c) => c.nombre === forcedCategory)
          : undefined;

      if (!selectedCategory) {
        if (categories.length === 1) {
          selectedCategory = categories[0];
        } else {
          const categoryNames = Array.from(
            new Set(categories.map((c) => c.nombre))
          );
          const categoryGuide = categories
            .map((c) => `- "${c.nombre}": ${c.descripcion}`)
            .join("\n");

          const classifyText = await generateJson(provider, {
            system: "Eres un clasificador preciso de colecciones e inventario visual. Responde siempre con el nombre exacto de la colección más adecuada.",
            prompt: `Clasifica el producto de esta imagen en exactamente una de las siguientes colecciones:\n${categoryGuide}\n\nDevuelve únicamente el nombre exacto de la colección elegida.`,
            image: { data: imageBase64, mimeType: mimeType },
            schema: {
                type: "object",
                properties: {
                  categoria: {
                    type: "string",
                    enum: categoryNames,
                    description: "Nombre exacto de la colección seleccionada.",
                  },
                },
                required: ["categoria"],
              },
          });

          const parsedClass = safeJsonParse<{ categoria?: string }>(
            classifyText,
            {}
          );
          selectedCategory =
            categories.find((c) => c.nombre === parsedClass.categoria) ||
            categories[0];
        }
      }

      const extractionSchema = buildExtractionSchema(selectedCategory);

      const extractText = await generateJson(provider, {
        system: "Eres un especialista en catalogación de colecciones (cómics, libros, figuras, artículos de tienda y coleccionables). Extraes metadatos limpios, reales y bien formateados en español.",
        prompt: `Analiza esta fotografía perteneciente a la colección "${selectedCategory.nombre}" (${selectedCategory.descripcion}). Extrae los valores de cada campo en español con máxima precisión. Si un dato de texto no es visible ni deducible, devuelve una cadena vacía "". Si un campo numérico de cantidad o stock no se distingue, usa 1.`,
        image: { data: imageBase64, mimeType: mimeType },
        schema: extractionSchema,
      });

      const parsedFields = safeJsonParse<Record<string, string | number>>(
        extractText,
        {}
      );

      res.json({
        categoria: selectedCategory.nombre,
        campos: normalizeFieldsForCategory(selectedCategory, parsedFields),
      });
    } catch (error) {
      const formatted = formatAiError(error, L("Error analizando imagen.", "Error analyzing the image."), provider);
      console.error("[/api/analyze error]", formatted.logDetail);
      res.status(formatted.status).json({ error: formatted.message });
    }
  });

  app.post("/api/analyze-text", async (req: Request, res: Response) => {
    const provider = resolveProvider(req.header("x-ai-provider"));
    try {
      const body = req.body as AnalyzeTextBody;
      const productQuery = body.productQuery?.trim();
      const forcedCategory = body.forcedCategory || "auto";
      const categories = Array.isArray(body.categories) ? body.categories : [];

      if (!productQuery) {
        res.status(400).json({ error: L("Escribe el nombre del producto.", "Type the product name.") });
        return;
      }

      if (categories.length === 0) {
        res.status(400).json({
          error: L("Debe haber al menos una colección configurada.", "At least one collection must be set up."),
        });
        return;
      }

      if (!isProviderConfigured(provider)) {
        res.status(500).json({ error: missingKeyMessage(provider) });
        return;
      }

      let selectedCategory =
        forcedCategory !== "auto"
          ? categories.find((c) => c.nombre === forcedCategory)
          : undefined;

      if (!selectedCategory) {
        if (categories.length === 1) {
          selectedCategory = categories[0];
        } else {
          const categoryNames = Array.from(
            new Set(categories.map((c) => c.nombre))
          );
          const categoryGuide = categories
            .map((c) => `- "${c.nombre}": ${c.descripcion}`)
            .join("\n");

          const classifyText = await generateJson(provider, {
            system: "Eres un clasificador de colecciones. Responde únicamente con el nombre exacto de la colección.",
            prompt: `Clasifica el siguiente producto en exactamente una colección:\nProducto: "${productQuery}"\n\nColecciones:\n${categoryGuide}`,
            schema: {
                type: "object",
                properties: {
                  categoria: {
                    type: "string",
                    enum: categoryNames,
                  },
                },
                required: ["categoria"],
              },
          });

          const parsedClass = safeJsonParse<{ categoria?: string }>(
            classifyText,
            {}
          );
          selectedCategory =
            categories.find((c) => c.nombre === parsedClass.categoria) ||
            categories[0];
        }
      }

      const extractionSchema = buildExtractionSchema(selectedCategory);

      const extractText = await generateJson(provider, {
        system: "Eres un catalogador de colecciones y productos comerciales. Rellenas fichas de inventario precisas en español.",
        prompt: `Completa la ficha de inventario para el producto "${productQuery}" dentro de la colección "${selectedCategory.nombre}" (${selectedCategory.descripcion}). Completa todos los datos conocidos con precisión en español; si un dato no es conocido, deja "". Si es cantidad/stock numérico, usa 1.`,
        schema: extractionSchema,
      });

      const parsedFields = safeJsonParse<Record<string, string | number>>(
        extractText,
        {}
      );

      res.json({
        categoria: selectedCategory.nombre,
        campos: normalizeFieldsForCategory(selectedCategory, parsedFields),
      });
    } catch (error) {
      const formatted = formatAiError(error, L("Error analizando producto.", "Error analyzing the product."), provider);
      console.error("[/api/analyze-text error]", formatted.logDetail);
      res.status(formatted.status).json({ error: formatted.message });
    }
  });

  app.post("/api/categorize-rows", async (req: Request, res: Response) => {
    const provider = resolveProvider(req.header("x-ai-provider"));
    try {
      const body = req.body as CategorizeRowsBody;
      const headers = Array.isArray(body.headers) ? body.headers : [];
      const rows = Array.isArray(body.rows) ? body.rows : [];
      const forcedCategory = body.forcedCategory || "auto";
      const categories = Array.isArray(body.categories) ? body.categories : [];

      if (rows.length === 0) {
        res.status(400).json({ error: L("No hay filas para clasificar.", "There are no rows to classify.") });
        return;
      }

      if (categories.length === 0) {
        res.status(400).json({
          error: L("Debe haber al menos una colección configurada.", "At least one collection must be set up."),
        });
        return;
      }

      if (body.noAi) {
        // AI switched off: deterministic mapping by column name.
        const catDef =
          categories.find((c) => c.nombre === forcedCategory) || categories[0];
        const items: Array<{
          rowIndex: number;
          categoria: string;
          campos: Record<string, string | number>;
          imageUrl: string;
        }> = [];
        let skipped = 0;
        rows.forEach((row, rowIndex) => {
          const firstCell = String(row.find((c) => String(c ?? "").trim()) ?? "")
            .trim()
            .toLowerCase();
          if (/^(sub)?total(es)?\b|^suma\b/.test(firstCell)) {
            skipped += 1;
            return;
          }
          const mapped = mapRowByHeaders(catDef, headers, row);
          const campos = normalizeFieldsForCategory(catDef, mapped.campos, {
            headers,
            row,
          });
          if (!isValidImportedProduct(catDef, campos)) {
            skipped += 1;
            return;
          }
          items.push({
            rowIndex,
            categoria: catDef.nombre,
            campos,
            imageUrl: mapped.imageUrl,
          });
        });
        res.json({ items, skippedCount: skipped });
        return;
      }

      if (!isProviderConfigured(provider)) {
        res.status(500).json({ error: missingKeyMessage(provider) });
        return;
      }

      const categoryNames = Array.from(
        new Set(categories.map((c) => c.nombre))
      );
      const schemaGuide = categories
        .map((c) => {
          const cols = c.campos
            .map((f) => `${f.key} (${f.label}: ${f.description})`)
            .join(", ");
          return `- Colección "${c.nombre}" (${c.descripcion}): campos [${cols}]`;
        })
        .join("\n");

      const chunkSize = 25;
      const results: Array<{
        rowIndex: number;
        categoria: string;
        campos: Record<string, string | number>;
        imageUrl: string;
      }> = [];
      let skippedCount = 0;

      for (let start = 0; start < rows.length; start += chunkSize) {
        const chunk = rows.slice(start, start + chunkSize);
        const formattedRows = chunk.map((row, idx) => {
          const rowObj: Record<string, string> = {};
          headers.forEach((h, cIdx) => {
            rowObj[h || `Columna_${cIdx + 1}`] = row[cIdx] ?? "";
          });
          return { rowIndex: start + idx, datos: rowObj };
        });

        const forcedNote =
          forcedCategory !== "auto" && categoryNames.includes(forcedCategory)
            ? `Todas las filas deben asignarse obligatoriamente a la colección "${forcedCategory}".`
            : `Elige para cada fila la colección más adecuada de: ${categoryNames.join(
                ", "
              )}.`;

        const interactionText = await generateJson(provider, {
          system: "Eres un asistente de normalización de colecciones. Mapeas filas de hojas de cálculo al esquema de columnas exacto de cada colección en español.",
          prompt: `Tienes filas importadas de un Excel de Google y debes clasificarlas y mapearlas al esquema exacto de cada colección.

Esquemas disponibles:
${schemaGuide}

${forcedNote}

Reglas importantes:
- NO inventes ni rellenes un título si la fila no lo contiene realmente. Si la fila es un encabezado intermedio, separador, subtotal/total, nota suelta o no tiene producto real, deja el título en cadena vacía "". Si tiene título pero no número, impórtala igualmente dejando el número en "".
- Si la fila tiene un precio o costo (ej. "$19.95", "19,95 €", "500 ptas", "25 USD", "30 EUR", "15 euros", "20 dólares", "1000 pesetas"), sepáralo:
  1. En el campo numérico de precio/costo devuelve ÚNICAMENTE el número (ej. "19.95"), sin símbolos de moneda. Si no hay precio, deja "".
  2. En el campo de moneda ("moneda") devuelve exclusivamente "Pesetas" (para ptas, pts, pesetas), "Euros" (para €, EUR, euro/s) o "Dolares" (para $, USD, dólar/es), o "" si no hay moneda ni precio.
- Si alguna celda contiene un enlace https:// hacia una foto o imagen, devuélvelo en "imageUrl"; si no, deja "" en "imageUrl".

Filas de entrada:
${JSON.stringify(formattedRows)}`,
          schema: {
              type: "object",
              properties: {
                items: {
                  type: "array",
                  items: {
                    type: "object",
                    properties: {
                      rowIndex: { type: "number" },
                      categoria: {
                        type: "string",
                        enum: categoryNames,
                      },
                      imageUrl: { type: "string" },
                      campos: {
                        type: "array",
                        items: {
                          type: "object",
                          properties: {
                            key: { type: "string" },
                            value: { type: "string" },
                          },
                          required: ["key", "value"],
                        },
                      },
                    },
                    required: ["rowIndex", "categoria", "imageUrl", "campos"],
                  },
                },
              },
              required: ["items"],
            },
        });

        const parsed = safeJsonParse<{
          items?: Array<{
            rowIndex: number;
            categoria: string;
            imageUrl?: string;
            campos?: Array<{ key: string; value: string }>;
          }>;
        }>(interactionText, { items: [] });

        for (const item of parsed.items || []) {
          const catDef =
            categories.find((c) => c.nombre === item.categoria) ||
            categories[0];
          const sourceRow =
            typeof item.rowIndex === "number" ? rows[item.rowIndex] : undefined;
          const normalizedCampos = normalizeFieldsForCategory(
            catDef,
            item.campos || [],
            {
              headers,
              row: sourceRow,
            }
          );
          if (!isValidImportedProduct(catDef, normalizedCampos)) {
            skippedCount += 1;
            continue;
          }
          results.push({
            rowIndex: item.rowIndex,
            categoria: catDef.nombre,
            campos: normalizedCampos,
            imageUrl: item.imageUrl || "",
          });
        }
      }

      res.json({ items: results, skippedCount });
    } catch (error) {
      const formatted = formatAiError(error, L("Error clasificando filas de Google Sheets.", "Error classifying Google Sheets rows."), provider);
      console.error("[/api/categorize-rows error]", formatted.logDetail);
      res.status(formatted.status).json({ error: formatted.message });
    }
  });

  // Search for a product image on the web and return base64 bytes so the app can store a copy in Drive
  app.post("/api/find-product-image", async (req: Request, res: Response) => {
    const provider = resolveProvider(req.header("x-ai-provider"));
    try {
      const body = req.body as FindProductImageBody;
      const query = body.query?.trim();
      const collectionName = body.collectionName?.trim() || "";
      let refBase64 = body.referenceImageBase64?.trim() || "";
      let refMime = body.referenceMimeType?.trim() || "image/jpeg";
      const refUrl = body.referenceImageUrl?.trim() || "";

      if (!query) {
        res.status(400).json({ error: L("Falta el nombre del producto para buscar imagen.", "The product name is needed to search for an image.") });
        return;
      }

      let refHost = "";
      if (refUrl && isSafeHttpUrl(refUrl)) {
        try {
          refHost = new URL(refUrl).hostname.replace(/^www\./i, "");
        } catch {
          refHost = "";
        }
        if (!refBase64) {
          const directRef = await fetchImageAsBase64(refUrl);
          if (directRef) {
            refBase64 = directRef.imageBase64;
            refMime = directRef.mimeType;
          }
        }
      }

      const hasReference = Boolean(refBase64 || refHost);

      // 1. Without a visual/source reference, try fast OpenLibrary & Wikipedia thumbnails first
      if (!hasReference) {
        const isBookLike = /c[oó]mic|manga|libro|novela|tomo|batman|spider|x-men|marvel|dc/i.test(
          `${collectionName} ${query}`
        );
        if (isBookLike) {
          const olCover = await fetchOpenLibraryCover(query);
          if (olCover) {
            res.json(olCover);
            return;
          }
        }

        const wikiImg = await fetchWikipediaImage(query);
        if (wikiImg) {
          res.json(wikiImg);
          return;
        }
      }

      // 2. Use the selected provider's web search (Gemini Google Search grounding or Claude web search),
      //    using the example image as visual/source reference if provided
      if (isProviderConfigured(provider) && PROVIDER_INFO[provider].supportsWebSearch) {
        const refInstructions = hasReference
          ? ` El usuario ha proporcionado una imagen de ejemplo de referencia${
              refHost ? ` (del sitio ${refHost})` : ""
            }. Analiza el estilo visual, encuadre, tipo de fotografía (portada plana, producto aislado, edición/idioma, fondo) y busca una imagen equivalente para "${query}" que siga esa misma línea${
              refHost ? `, priorizando resultados de ${refHost} o fuentes similares` : ""
            }.`
          : "";

        const searchPrompt = `Busca la portada o fotografía oficial del producto: "${query}"${
          collectionName ? ` (colección: ${collectionName})` : ""
        }.${refInstructions} Devuelve enlaces directos a páginas oficiales o fichas del producto.`;

        const pageUrls = await searchWebUrls(provider, {
          prompt: searchPrompt,
          query: [query, collectionName, refHost]
            .filter(Boolean)
            .join(" "),
          image: refBase64 ? { data: refBase64, mimeType: refMime } : undefined,
        });

        // Prioritize URLs matching the reference host if one was supplied
        if (refHost) {
          pageUrls.sort((a, b) => {
            const aMatch = a.toLowerCase().includes(refHost.toLowerCase()) ? 0 : 1;
            const bMatch = b.toLowerCase().includes(refHost.toLowerCase()) ? 0 : 1;
            return aMatch - bMatch;
          });
        }

        // Inspect top grounded pages for og:image / twitter:image
        for (const pageUrl of pageUrls.slice(0, 5)) {
          if (!isSafeHttpUrl(pageUrl)) continue;
          const directImg = await fetchImageAsBase64(pageUrl);
          if (directImg) {
            res.json(directImg);
            return;
          }

          try {
            const controller = new AbortController();
            const timer = setTimeout(() => controller.abort(), 5000);
            const pageResp = await fetch(pageUrl, {
              signal: controller.signal,
              headers: {
                "User-Agent":
                  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36",
              },
            });
            clearTimeout(timer);
            if (!pageResp.ok) continue;
            const cType = (pageResp.headers.get("content-type") || "").toLowerCase();
            if (!cType.includes("text/html")) continue;

            const html = await pageResp.text();
            const imgUrls = extractOgImageFromHtml(html, pageUrl);
            for (const candidateUrl of imgUrls.slice(0, 3)) {
              const fetched = await fetchImageAsBase64(candidateUrl);
              if (fetched) {
                res.json(fetched);
                return;
              }
            }
          } catch {
            // Try next grounded URL
          }
        }
      }

      // 3. Last-resort fallback for reference searches if no grounded og:image succeeded
      if (hasReference) {
        const isBookLike = /c[oó]mic|manga|libro|novela|tomo|batman|spider|x-men|marvel|dc/i.test(
          `${collectionName} ${query}`
        );
        if (isBookLike) {
          const olCover = await fetchOpenLibraryCover(query);
          if (olCover) {
            res.json(olCover);
            return;
          }
        }
        const wikiImg = await fetchWikipediaImage(query);
        if (wikiImg) {
          res.json(wikiImg);
          return;
        }
      }

      res.json({
        imageBase64: null,
        mimeType: null,
        sourceUrl: null,
      });
    } catch (error) {
      const formatted = formatAiError(error, L("Error buscando imagen.", "Error searching for the image."), provider);
      console.error("[/api/find-product-image error]", formatted.logDetail);
      res.status(formatted.status).json({ error: formatted.message });
    }
  });

  app.post("/api/fetch-image-url", async (req: Request, res: Response) => {
    try {
      const rawUrl = (req.body as { url?: string })?.url?.trim() || "";
      if (!rawUrl || !isSafeHttpUrl(rawUrl)) {
        res.status(400).json({ error: L("Introduce un enlace http/https válido.", "Enter a valid http/https link.") });
        return;
      }

      const directImg = await fetchImageAsBase64(rawUrl);
      if (directImg) {
        res.json(directImg);
        return;
      }

      try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 6000);
        const pageResp = await fetch(rawUrl, {
          signal: controller.signal,
          headers: {
            "User-Agent":
              "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36",
          },
        });
        clearTimeout(timer);

        if (pageResp.ok) {
          const cType = (pageResp.headers.get("content-type") || "").toLowerCase();
          if (cType.includes("text/html")) {
            const html = await pageResp.text();
            const imgUrls = extractOgImageFromHtml(html, rawUrl);
            for (const candidateUrl of imgUrls.slice(0, 3)) {
              const fetched = await fetchImageAsBase64(candidateUrl);
              if (fetched) {
                res.json(fetched);
                return;
              }
            }
          }
        }
      } catch {
        // Fallback below
      }

      res.json({
        imageBase64: null,
        mimeType: null,
        sourceUrl: rawUrl,
      });
    } catch (error) {
      const message =
        error instanceof Error ? error.message : L("Error descargando el enlace.", "Error downloading the link.");
      console.error("[/api/fetch-image-url error]", message);
      res.status(500).json({ error: message });
    }
  });

  // Check if a product (by photo and/or text) already exists in any registered collection
  // Step 1 of a photo search: the AI only reads the text on the photo.
  // The client puts it in the text box and searches with /api/check-ownership.
  // Reads the photo text and barcodes WITHOUT AI (PaddleOCR + ZXing on this server).
  /**
   * A small copy of a catalog photo for the search by photo, which runs in
   * the browser (Drive images can't be read there directly: no CORS).
   */
  app.get("/api/photo-thumb", async (req: Request, res: Response) => {
    const url = typeof req.query.url === "string" ? req.query.url : "";
    const id =
      url.match(/drive\.google\.com\/file\/d\/([\w-]+)/)?.[1] ||
      url.match(/drive\.google\.com\/(?:uc|open|thumbnail)\?(?:.*&)?id=([\w-]+)/)?.[1] ||
      url.match(/lh3\.googleusercontent\.com\/d\/([\w-]+)/)?.[1];
    const target = id ? `https://lh3.googleusercontent.com/d/${id}=w320` : url;
    if (!target || !isSafeHttpUrl(target)) {
      res.status(400).end();
      return;
    }
    const photo = await fetchImageAsBase64(target);
    if (!photo) {
      res.status(502).end();
      return;
    }
    try {
      const small = await sharp(Buffer.from(photo.imageBase64, "base64"))
        .rotate()
        .resize({ width: 320, height: 320, fit: "inside", withoutEnlargement: true })
        .jpeg({ quality: 85 })
        .toBuffer();
      res.set("Cache-Control", "public, max-age=86400");
      res.type("image/jpeg").send(small);
    } catch {
      res.status(415).end();
    }
  });

  app.post("/api/ocr-photo", async (req: Request, res: Response) => {
    try {
      const { imageBase64, mimeType } = req.body as { imageBase64?: string; mimeType?: string };
      if (!imageBase64) {
        res.status(400).json({ error: L("Falta la foto.", "The photo is missing.") });
        return;
      }
      // The photo comes big (thin barcode bars need the detail); the text
      // reader works better and faster on a 1600px copy.
      const original = Buffer.from(imageBase64, "base64");
      const forText = await sharp(original)
        .rotate()
        .resize({ width: 1600, height: 1600, fit: "inside", withoutEnlargement: true })
        .jpeg({ quality: 92 })
        .toBuffer()
        .catch(() => original);
      const lines = await readPhotoText(forText.toString("base64"), "image/jpeg");
      const barcodes = await readPhotoBarcodes(
        original,
        lines.map((l) => l.text)
      ).catch((err) => {
        console.warn("[/api/ocr-photo barcode]", err);
        return [];
      });
      // Object type and colour (local model, no internet); never blocks the rest.
      const vision = await describePhoto(
        forText,
        lines.map((l) => l.text).join("\n"),
        barcodes.map((b) => b.kind)
      ).catch((err) => {
        console.warn("[/api/ocr-photo vision]", err instanceof Error ? err.message : err);
        return null;
      });
      res.json({ lines, barcodes, objeto: vision?.objeto || "", color: vision?.color || "" });
    } catch (error) {
      console.error("[/api/ocr-photo error]", error);
      res.status(500).json({
        error: L("No se pudo leer el texto de la foto.", "Couldn't read the text in the photo."),
      });
    }
  });

  // Object type and colour of a photo with the local model (no AI, no internet).
  app.post("/api/describe-photo", async (req: Request, res: Response) => {
    try {
      const { imageBase64, text } = req.body as { imageBase64?: string; text?: string };
      if (!imageBase64) {
        res.status(400).json({ error: L("Falta la foto.", "The photo is missing.") });
        return;
      }
      const original = Buffer.from(imageBase64, "base64");
      const small = await sharp(original)
        .rotate()
        .resize({ width: 1024, height: 1024, fit: "inside", withoutEnlargement: true })
        .jpeg({ quality: 90 })
        .toBuffer()
        .catch(() => original);
      const vision = await describePhoto(small, String(text || ""));
      res.json({ objeto: vision.objeto || "", color: vision.color || "" });
    } catch (error) {
      console.error("[/api/describe-photo error]", error);
      res.status(500).json({
        error: L("No se pudo reconocer la foto.", "Couldn't recognise the photo."),
      });
    }
  });

  app.post("/api/read-photo-text", async (req: Request, res: Response) => {
    const provider = resolveProvider(req.header("x-ai-provider"));
    try {
      const body = req.body as { imageBase64?: string; mimeType?: string; hint?: string };
      const imageBase64 = body.imageBase64?.trim() || "";
      const mimeType = body.mimeType || "image/jpeg";
      const queryText = body.hint?.trim() || "";

      if (!imageBase64) {
        res.status(400).json({ error: L("Falta la foto.", "The photo is missing.") });
        return;
      }
      if (!isProviderConfigured(provider)) {
        res.status(500).json({ error: missingKeyMessage(provider) });
        return;
      }
      if (!PROVIDER_INFO[provider].supportsImages) {
        res.status(400).json({
          error: L(
            `${PROVIDER_INFO[provider].label} no puede analizar fotos. Elige otro proveedor o busca por texto.`,
            `${PROVIDER_INFO[provider].label} can't analyze photos. Choose another provider or search by text.`
          ),
        });
        return;
      }

      const visionPrompt = `Lee y analiza con máxima precisión esta fotografía de un producto o artículo de colección${
          queryText ? ` (el usuario añadió esta pista de texto: "${queryText}")` : ""
        }.
Extrae todo el texto visible (título, número de ejemplar/tomo, marca, editorial, subtítulo, edición, autor, código/SKU) para poder buscarlo luego por texto en el inventario.`;

      const visionText = await generateJson(provider, {
          system: "Eres un lector experto de portadas, etiquetas y empaques de coleccionables y productos. Extraes el nombre exacto y palabras clave limpias para búsquedas de texto.",
          prompt: visionPrompt,
          image: { data: imageBase64, mimeType: mimeType },
          schema: {
              type: "object",
              properties: {
                detectedName: {
                  type: "string",
                  description: "Título o nombre principal del producto leído en la foto.",
                },
                detectedDetails: {
                  type: "string",
                  description:
                    "Editorial/marca, número/tomo, autor, edición, SKU u otros detalles leídos.",
                },
                searchQuery: {
                  type: "string",
                  description:
                    "Frase de búsqueda corta y precisa con el texto leído de la foto (ej. 'Spider-Man 1 Marvel' o 'Batman Año Uno').",
                },
                altSearchQuery: {
                  type: "string",
                  description:
                    "Término alternativo si aplica (ej. traducción común o título sin subtítulo).",
                },
              },
              required: [
                "detectedName",
                "detectedDetails",
                "searchQuery",
                "altSearchQuery",
              ],
            },
        });

      const parsed = safeJsonParse<{
        detectedName?: string;
        detectedDetails?: string;
        searchQuery?: string;
        altSearchQuery?: string;
      }>(visionText, {});

      res.json({
        detectedName: parsed.detectedName?.trim() || "",
        detectedDetails: parsed.detectedDetails?.trim() || "",
        searchQuery: parsed.searchQuery?.trim() || parsed.detectedName?.trim() || "",
        altSearchQuery: parsed.altSearchQuery?.trim() || "",
      });
    } catch (error) {
      const formatted = formatAiError(error, L("No se pudo leer la foto.", "Couldn't read the photo."), provider);
      console.error("[/api/read-photo-text error]", formatted.logDetail);
      res.status(formatted.status).json({ error: formatted.message });
    }
  });

  // AI: a clear product name (or description) from all the row's fields and its photo.
  app.post("/api/suggest-name", async (req: Request, res: Response) => {
    const provider = resolveProvider(req.header("x-ai-provider"));
    try {
      const body = req.body as {
        fields?: Record<string, unknown>;
        currentName?: string;
        imageBase64?: string;
        mimeType?: string;
        imageUrl?: string;
        target?: string;
      };
      const target = ["description", "objeto", "color", "ean13", "code128"].includes(String(body.target)) ? String(body.target) : "name";
      const isBarcode = target === "ean13" || target === "code128";
      const isDescription = target === "description";
      const fields = Object.entries(body.fields || {})
        .map(([k, v]) => [String(k).trim(), String(v ?? "").trim()] as const)
        .filter(([k, v]) => k && v && !/^=IMAGE\(/i.test(v) && !/^https?:\/\//i.test(v))
        .map(([k, v]) => `- ${k}: ${v.length > 600 ? `${v.slice(0, 600)}…` : v}`);
      const currentName = body.currentName?.trim() || "";

      if (!isProviderConfigured(provider)) {
        res.status(500).json({ error: missingKeyMessage(provider) });
        return;
      }

      let image: { data: string; mimeType: string } | undefined;
      if (PROVIDER_INFO[provider].supportsImages) {
        if (body.imageBase64?.trim()) {
          image = { data: body.imageBase64.trim(), mimeType: body.mimeType || "image/jpeg" };
        } else if (body.imageUrl?.trim()) {
          const fetched = await fetchImageAsBase64(body.imageUrl.trim());
          if (fetched) image = { data: fetched.imageBase64, mimeType: fetched.mimeType };
        }
      }

      if (isBarcode && !image) {
        res.status(400).json({
          error: PROVIDER_INFO[provider].supportsImages
            ? L("Hace falta la foto del producto para leer el código.", "The product photo is needed to read the code.")
            : L(`${PROVIDER_INFO[provider].label} no puede analizar fotos.`, `${PROVIDER_INFO[provider].label} can't analyse photos.`),
        });
        return;
      }

      if (fields.length === 0 && !image) {
        res.status(400).json({
          error: isDescription
            ? L("Este producto no tiene datos ni foto para proponer una descripción.", "This product has no details or photo to suggest a description from.")
            : L("Este producto no tiene datos ni foto para proponer un nombre.", "This product has no details or photo to suggest a name from."),
        });
        return;
      }

      const currentLabel = isDescription
        ? "Descripción actual"
        : target === "objeto"
        ? "Tipo de objeto actual"
        : target === "color"
        ? "Color actual"
        : "Nombre actual";
      const rowData = `Datos de la fila en la hoja de cálculo:
${fields.length > 0 ? fields.join("\n") : "(sin datos)"}
${image ? "También tienes la foto del producto." : "No hay foto."}`;
      const prompt = isBarcode
        ? `Lee en la foto el código de barras ${target === "ean13" ? "EAN-13 (13 cifras; si es un UPC-A de 12 cifras, pon un 0 delante)" : "CODE128 (letras, números o símbolos)"} del producto.

Reglas:
- Copia exactamente los caracteres impresos bajo las barras, sin espacios.
- Si no ves ningún código de ese tipo, o no se lee entero, responde "-". No inventes ni completes cifras.`
        : target === "objeto"
        ? `Di qué tipo de objeto es este producto de un inventario de colección.
${currentName ? `${currentLabel}: "${currentName}"\n` : ""}${rowData}

Reglas:
- Responde con el tipo de objeto, de 1 a 4 palabras, en español y con la primera letra en mayúscula.
- Si encaja, usa exactamente uno de estos: ${OBJECT_NAMES.join(", ")}.
- Si ninguno encaja, pon un nombre genérico corto (ej. "Taza", "Llavero").`
        : target === "color"
        ? `Di el color principal de este producto (el del propio producto, no el del fondo).
${currentName ? `${currentLabel}: "${currentName}"\n` : ""}${rowData}

Reglas:
- Una sola palabra, en español, con la primera letra en mayúscula.
- Usa uno de estos: ${COLOR_NAMES.join(", ")}.
- Si es transparente o de varios colores sin uno dominante, pon "Transparente" o "Multicolor".`
        : isDescription
        ? `Escribe una descripción para este producto de un inventario de colección.
${currentName ? `${currentLabel}: "${currentName}"\n` : ""}Datos de la fila en la hoja de cálculo:
${fields.length > 0 ? fields.join("\n") : "(sin datos)"}
${image ? "También tienes la foto del producto." : "No hay foto."}

Reglas:
- De 2 a 4 frases, clara y natural: qué es, marca, variante/tono/color, tamaño o formato, y rasgos que se vean en la foto o estén en los datos.
- No inventes datos que no aparezcan; si algo no se sabe, no lo menciones.
- Sin precios, sin stock, sin códigos de barras, sin comillas.
- Escríbela en el idioma de la descripción actual; si no hay, en español.`
        : `Propón un nombre claro y coherente para este producto de un inventario de colección.
${currentName ? `${currentLabel}: "${currentName}"\n` : ""}Datos de la fila en la hoja de cálculo:
${fields.length > 0 ? fields.join("\n") : "(sin datos)"}
${image ? "También tienes la foto del producto." : "No hay foto."}

Reglas:
- Usa lo que se ve en la foto y los datos (marca, producto, modelo, variante, tono/color, tamaño o número/tomo) cuando existan; no inventes datos que no aparezcan.
- Orden recomendado: Marca + producto + variante/tono + tamaño.
- Breve (máximo unas 10 palabras), sin comillas, sin precios, sin códigos de barras ni stock.
- Respeta mayúsculas de nombres propios y marcas.
- Escríbelo en el idioma del nombre actual; si no hay, en español.`;

      const text = await generateJson(provider, {
        system: isBarcode
          ? "Lees códigos de barras en fotos con total exactitud. Nunca inventas cifras."
          : target === "objeto" || target === "color"
          ? "Eres un catalogador experto de productos y coleccionables. Respondes con una etiqueta corta y precisa."
          : isDescription
          ? "Eres un catalogador experto de productos y coleccionables. Escribes descripciones breves, precisas y naturales."
          : "Eres un catalogador experto de productos y coleccionables. Pones nombres precisos, cortos y homogéneos.",
        prompt,
        image,
        schema: {
          type: "object",
          properties: isBarcode
            ? { code: { type: "string", description: "El código leído, o \"-\" si no se lee." } }
            : isDescription
            ? { description: { type: "string", description: "Descripción de 2 a 4 frases." } }
            : target === "objeto"
            ? { objeto: { type: "string", description: "Tipo de objeto." } }
            : target === "color"
            ? { color: { type: "string", description: "Color principal." } }
            : { name: { type: "string", description: "Nombre propuesto para el producto." } },
          required: [isBarcode ? "code" : isDescription ? "description" : target === "objeto" ? "objeto" : target === "color" ? "color" : "name"],
        },
      });
      const parsed = safeJsonParse<{ name?: string; description?: string; objeto?: string; color?: string; code?: string }>(text, {});
      const picked = isBarcode
        ? parsed.code
        : isDescription
        ? parsed.description
        : target === "objeto"
        ? parsed.objeto
        : target === "color"
        ? parsed.color
        : parsed.name;
      const name = (picked || parsed.name || "")
        .replace(/^["'«“]+|["'»”]+$/g, "")
        .trim();
      if (!name) {
        res.status(502).json({ error: L("La IA no devolvió ningún texto.", "The AI returned no text.") });
        return;
      }
      res.json({ name, usedPhoto: Boolean(image) });
    } catch (error) {
      const formatted = formatAiError(error, L("No se pudo proponer el texto con IA.", "Couldn't suggest the text with AI."), provider);
      console.error("[/api/suggest-name error]", formatted.logDetail);
      res.status(formatted.status).json({ error: formatted.message });
    }
  });

  // Ownership search: plain text matching over the searchable fields, no AI.
  app.post("/api/check-ownership", async (req: Request, res: Response) => {
    try {
      res.json(checkOwnership(req.body as CheckOwnershipBody, L));
    } catch (error) {
      if (error instanceof EmptyQueryError) {
        res.status(400).json({ error: error.message });
        return;
      }
      console.error("[/api/check-ownership error]", error);
      res.status(500).json({ error: L("Error comprobando si tienes el producto.", "Error checking whether you have the product.") });
    }
  });

  if (process.env.NODE_ENV !== "production") {
    const { createServer: createViteServer } = await import("vite");
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, "dist");
    app.use(express.static(distDir));
    app.get("*", (_req: Request, res: Response) => {
      res.sendFile(path.join(distDir, "index.html"));
    });
  }

  const port = Number(process.env.PORT) || 3000;
  warmUpOcr();
  warmUpVision();
  app.listen(port, "0.0.0.0", () => {
    console.log(`MrSheetsCollector server listening on http://localhost:${port}`);
  });
}

startServer();
