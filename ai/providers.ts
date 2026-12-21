/**
 * Multi-provider AI layer: Google (Gemini), Claude (Anthropic) and Gemma 4
 * running locally through Ollama.
 *
 * Every route in server.ts asks for one of two things:
 *  - generateJson(): system + prompt (+ optional image) constrained to a JSON schema,
 *    returning the raw JSON text.
 *  - searchWebUrls(): a grounded web search that returns the source page URLs.
 */
import { L } from "./lang";
import Anthropic from "@anthropic-ai/sdk";
import { GoogleGenAI } from "@google/genai";
import { OAuth2Client } from "google-auth-library";
import { AsyncLocalStorage } from "node:async_hooks";
import { Agent, fetch as undiciFetch } from "undici";
import { readBodyWithLimit } from "./security";

const MAX_LOCAL_AI_RESPONSE_BYTES = 2 * 1024 * 1024;

export type AiProviderId = "google" | "claude" | "gemma";

export const AI_PROVIDER_IDS: readonly AiProviderId[] = [
  "google",
  "claude",
  "gemma",
];

interface ProviderInfo {
  label: string;
  /** Env var holding the API key; empty for local providers. */
  envKey: string;
  supportsImages: boolean;
  supportsWebSearch: boolean;
}

export const PROVIDER_INFO: Record<AiProviderId, ProviderInfo> = {
  google: {
    label: "Google Gemini",
    envKey: "GEMINI_API_KEY",
    supportsImages: true,
    supportsWebSearch: true,
  },
  claude: {
    label: "Claude (Anthropic)",
    envKey: "ANTHROPIC_API_KEY",
    supportsImages: true,
    supportsWebSearch: true,
  },
  gemma: {
    get label() {
      return LOCAL_AI_URL ? "IA local (llama.cpp)" : "Gemma 4 (local, Ollama)";
    },
    envKey: "",
    supportsImages: true,
    // Local models can't search the web, and nothing is sent to cloud search APIs.
    supportsWebSearch: false,
  },
};

const GEMINI_MODEL = process.env.GEMINI_MODEL || "gemini-3.5-flash-lite";
const CLAUDE_MODEL = process.env.CLAUDE_MODEL || "claude-opus-5-5";
const GEMMA_MODEL = process.env.GEMMA_MODEL || "gemma4:e4b";
const OLLAMA_BASE_URL = (
  process.env.OLLAMA_BASE_URL || "http://localhost:11434"
).replace(/\/$/, "");

/**
 * LOCAL_AI_URL: an OpenAI-compatible local server (llama.cpp's llama-server,
 * e.g. the one Open WebUI starts). When set, the local provider uses it
 * instead of Ollama. LOCAL_AI_MODEL picks the model; empty = the first listed.
 */
const LOCAL_AI_URL = (process.env.LOCAL_AI_URL || "")
  .trim()
  .replace(/\/$/, "")
  .replace(/\/v1$/, "");
const LOCAL_AI_MODEL = (process.env.LOCAL_AI_MODEL || "").trim();

/** Error with an HTTP status and a user-facing (Spanish) message. */
export class AiProviderError extends Error {
  constructor(
    public status: number,
    message: string
  ) {
    super(message);
    this.name = "AiProviderError";
  }
}

export function isAiProviderId(value: unknown): value is AiProviderId {
  return (
    typeof value === "string" &&
    (AI_PROVIDER_IDS as readonly string[]).includes(value)
  );
}

/**
 * AI_LOCAL_ONLY=true: every AI call goes to Gemma on Ollama (this Mac), whatever
 * the browser asks for. Cloud providers (Gemini, Claude) are never called, so
 * there are no token costs, quota or credit warnings.
 */
export function isLocalOnly(): boolean {
  const value = process.env.AI_LOCAL_ONLY?.trim().toLowerCase();
  return ["true", "1", "yes", "on", "si", "sí"].includes(value ?? "");
}

export function defaultProvider(): AiProviderId {
  if (isLocalOnly()) return "gemma";
  const fromEnv = process.env.AI_PROVIDER?.trim().toLowerCase();
  return isAiProviderId(fromEnv) ? fromEnv : "google";
}

/**
 * Whether the app asks the user to pick a provider on startup.
 * AI_PROVIDER_ASK=false (or 0/no/off) skips the question and uses AI_PROVIDER.
 */
export function shouldAskProvider(): boolean {
  if (isLocalOnly()) return false;
  const value = process.env.AI_PROVIDER_ASK?.trim().toLowerCase();
  return !["false", "0", "no", "off"].includes(value ?? "");
}

/** Reads the provider chosen in the UI (X-AI-Provider header), else the default. */
export function resolveProvider(headerValue: unknown): AiProviderId {
  if (isLocalOnly()) return "gemma";
  const value =
    typeof headerValue === "string" ? headerValue.trim().toLowerCase() : "";
  return isAiProviderId(value) ? value : defaultProvider();
}

/**
 * Whether the provider can be tried. Local providers need no key; whether
 * Ollama is actually running is reported by listProviders() and at call time.
 */
export function isProviderConfigured(provider: AiProviderId): boolean {
  const { envKey } = PROVIDER_INFO[provider];
  if (provider === "google" && !process.env.GEMINI_API_KEY?.trim() && currentGoogleAccount()) return true;
  return !envKey || Boolean(process.env[envKey]?.trim());
}

// ---------------------------------------------------------------------------
// Gemini with the user's Google account (no API key): the browser sends the
// Google sign-in token (with the Gemini permission) in X-Google-Token, and
// the Google Cloud project of the sign-in in X-Google-Project.
// ---------------------------------------------------------------------------

interface GoogleAccount {
  token: string;
  project?: string;
}
const googleAccountStore = new AsyncLocalStorage<GoogleAccount | null>();

/** Runs a request with the user's Google token available to Gemini. */
export function runWithGoogleAccount<T>(token: unknown, project: unknown, fn: () => T): T {
  const tok = typeof token === "string" ? token.trim() : "";
  const proj = typeof project === "string" ? project.trim() : "";
  const valid = /^[\w.\-~+/=]{20,4096}$/.test(tok);
  return googleAccountStore.run(
    valid ? { token: tok, project: /^[a-z][a-z0-9-]{4,62}$/.test(proj) ? proj : undefined } : null,
    fn
  );
}

function currentGoogleAccount(): GoogleAccount | null {
  return googleAccountStore.getStore() ?? null;
}

function geminiForAccount(account: GoogleAccount): GoogleGenAI {
  const authClient = new OAuth2Client();
  authClient.setCredentials({ access_token: account.token });
  return new GoogleGenAI({
    googleAuthOptions: {
      authClient,
      scopes: ["https://www.googleapis.com/auth/generative-language.retriever"],
    } as never,
    httpOptions: {
      headers: account.project ? { "x-goog-user-project": account.project } : {},
    },
  });
}

/** Google's error for the Gemini check, in plain words with what to do. */
function explainGeminiAccountError(status: number, reason: string, message: string, project?: string): string {
  const text = `${reason} ${message}`;
  const enableUrl =
    message.match(/https:\/\/console\.developers\.google\.com\/[^\s"]+|https:\/\/console\.cloud\.google\.com\/[^\s"]+/)?.[0] ??
    `https://console.cloud.google.com/apis/library/generativelanguage.googleapis.com${project ? `?project=${project}` : ""}`;
  if (/SERVICE_DISABLED|has not been used in project|is disabled/i.test(text)) {
    return L(
      `La «Generative Language API» no está activada en el proyecto de Google Cloud de la app. Actívala aquí y espera 2-3 minutos: ${enableUrl}`,
      `The “Generative Language API” isn't enabled in the app's Google Cloud project. Enable it here and wait 2-3 minutes: ${enableUrl}`
    );
  }
  if (/SCOPE_INSUFFICIENT|insufficient authentication scopes/i.test(text)) {
    return L(
      "Tu sesión de Google no tiene el permiso de Gemini. Pulsa «Conectar mi cuenta» y acepta el permiso en la ventana de Google.",
      "Your Google session lacks the Gemini permission. Press “Connect my account” and accept it in Google's window."
    );
  }
  if (status === 401) {
    return L(
      "La sesión de Google ha caducado. Pulsa «Conectar mi cuenta» otra vez.",
      "The Google session expired. Press “Connect my account” again."
    );
  }
  if (status === 429 || /RESOURCE_EXHAUSTED|quota/i.test(text)) {
    return L(
      "Se ha agotado la cuota gratuita de Gemini del proyecto por ahora. Prueba más tarde.",
      "The project's free Gemini quota is used up for now. Try again later."
    );
  }
  if (/location is not supported|not available in your country|FAILED_PRECONDITION/i.test(text)) {
    return L(
      `Google no permite usar la API de Gemini desde aquí: ${message}`,
      `Google doesn't allow the Gemini API from here: ${message}`
    );
  }
  return `${status} ${reason}: ${message}`.trim();
}

/**
 * Whether the user's Google account can use Gemini: a free countTokens call
 * with their token. If sending the project fails, it is tried without it.
 */
export async function checkGoogleAccountGemini(): Promise<{ ok: boolean; reason?: string; noProject?: boolean }> {
  const account = currentGoogleAccount();
  if (!account) {
    return { ok: false, reason: L("No hay sesión de Google con permiso para Gemini.", "There's no Google session with Gemini permission.") };
  }
  const attempt = async (withProject: boolean) => {
    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(GEMINI_MODEL)}:countTokens`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${account.token}`,
          ...(withProject && account.project ? { "x-goog-user-project": account.project } : {}),
        },
        body: JSON.stringify({ contents: [{ parts: [{ text: "hola" }] }] }),
        signal: AbortSignal.timeout(10000),
      }
    );
    if (res.ok) return { ok: true as const };
    const data = (await res.json().catch(() => ({}))) as {
      error?: { message?: string; status?: string; details?: Array<{ reason?: string }> };
    };
    const reason = [data.error?.status, ...(data.error?.details ?? []).map((d) => d.reason)].filter(Boolean).join(" ");
    return { ok: false as const, status: res.status, reason, message: data.error?.message ?? "" };
  };
  try {
    const first = await attempt(true);
    if (first.ok) return { ok: true };
    // The project header can be refused (no permission on that project):
    // try again letting Google use the sign-in's own project.
    if (account.project && first.status === 403 && !/SCOPE_INSUFFICIENT/i.test(first.reason)) {
      const second = await attempt(false);
      if (second.ok) return { ok: true, noProject: true };
    }
    console.warn("[gemini-account]", first.status, first.reason, first.message);
    return { ok: false, reason: explainGeminiAccountError(first.status, first.reason, first.message, account.project) };
  } catch (err) {
    return { ok: false, reason: err instanceof Error ? err.message : String(err) };
  }
}

export function missingKeyMessage(provider: AiProviderId): string {
  const info = PROVIDER_INFO[provider];
  if (process.env.NODE_ENV === "production") {
    return L(
      `El proveedor ${info.label} no está configurado en el servidor.`,
      `The ${info.label} provider isn't configured on the server.`
    );
  }
  return L(
    `${info.envKey} no está configurada en el .env del servidor (proveedor: ${info.label}).`,
    `${info.envKey} isn't set in the server .env (provider: ${info.label}).`
  );
}

/** Checks that Ollama is running and the Gemma model has been pulled. */
async function ollamaModelAvailable(): Promise<boolean> {
  try {
    const res = await fetch(`${OLLAMA_BASE_URL}/api/tags`, {
      signal: AbortSignal.timeout(1500),
    });
    if (!res.ok) return false;
    const data = (await res.json()) as { models?: Array<{ name?: string }> };
    const wanted = GEMMA_MODEL.includes(":") ? GEMMA_MODEL : `${GEMMA_MODEL}:latest`;
    return (data.models ?? []).some((m) => m.name === wanted);
  } catch {
    return false;
  }
}

/** Models served by the llama.cpp server (ids), or null when it isn't reachable. */
async function localAiModels(): Promise<string[] | null> {
  try {
    const res = await fetch(`${LOCAL_AI_URL}/v1/models`, {
      signal: AbortSignal.timeout(1500),
    });
    if (!res.ok) return null;
    const data = (await res.json()) as {
      data?: Array<{ id?: string }>;
      models?: Array<{ name?: string; model?: string }>;
    };
    const ids = (data.data ?? []).map((m) => m.id ?? "");
    for (const m of data.models ?? []) ids.push(m.model || m.name || "");
    return [...new Set(ids.filter(Boolean))];
  } catch {
    return null;
  }
}

async function localModelReady(): Promise<boolean> {
  if (!LOCAL_AI_URL) return ollamaModelAvailable();
  const models = await localAiModels();
  if (!models) return false;
  return LOCAL_AI_MODEL ? models.includes(LOCAL_AI_MODEL) : models.length > 0;
}

export async function listProviders() {
  const gemmaReady = await localModelReady();
  const ids = isLocalOnly() ? (["gemma"] as AiProviderId[]) : AI_PROVIDER_IDS;
  return ids.map((id) => {
    const info = PROVIDER_INFO[id];
    return {
      id,
      label: info.label,
      supportsImages: info.supportsImages,
      supportsWebSearch: info.supportsWebSearch,
      configured: id === "gemma" ? gemmaReady : isProviderConfigured(id),
    };
  });
}

// ---------------------------------------------------------------------------
// Clients (created lazily so a missing key only matters for that provider)
// ---------------------------------------------------------------------------

let geminiClient: GoogleGenAI | null = null;
function gemini(): GoogleGenAI {
  // No server key: the user's own Google account (sign-in token).
  const account = currentGoogleAccount();
  if (!process.env.GEMINI_API_KEY?.trim() && account) return geminiForAccount(account);
  geminiClient ??= new GoogleGenAI({
    apiKey: process.env.GEMINI_API_KEY,
    httpOptions: { headers: { "User-Agent": "aistudio-build" } },
  });
  return geminiClient;
}

let anthropicClient: Anthropic | null = null;
function anthropic(): Anthropic {
  // Reads ANTHROPIC_API_KEY from the environment.
  anthropicClient ??= new Anthropic();
  return anthropicClient;
}

// Models that accept server-side refusal fallbacks with the "default" routing.
const CLAUDE_FALLBACK_MODELS = new Set([
  "claude-fable-5-2",
  "claude-fable-5-1",
  "claude-opus-5-5",
  "claude-opus-5",
  "claude-sonnet-5-5",
]);
const CLAUDE_FALLBACK_BETA = "server-side-fallback-2026-07-01";

function claudeFallbackParams() {
  return CLAUDE_FALLBACK_MODELS.has(CLAUDE_MODEL)
    ? { betas: [CLAUDE_FALLBACK_BETA], fallbacks: "default" as const }
    : {};
}

// ---------------------------------------------------------------------------
// generateJson
// ---------------------------------------------------------------------------

export interface AiImage {
  data: string; // base64, no data: prefix
  mimeType: string;
}

export interface GenerateJsonParams {
  system: string;
  prompt: string;
  image?: AiImage;
  schema: Record<string, unknown>;
}

export async function generateJson(
  provider: AiProviderId,
  params: GenerateJsonParams
): Promise<string> {
  if (!isProviderConfigured(provider)) {
    throw new AiProviderError(500, missingKeyMessage(provider));
  }
  if (params.image && !PROVIDER_INFO[provider].supportsImages) {
    throw new AiProviderError(
      400,
      L(
        `${PROVIDER_INFO[provider].label} no puede analizar imágenes.`,
        `${PROVIDER_INFO[provider].label} can't analyze images.`
      )
    );
  }
  switch (provider) {
    case "google":
      return geminiGenerateJson(params);
    case "claude":
      return claudeGenerateJson(params);
    case "gemma":
      return LOCAL_AI_URL ? llamaCppGenerateJson(params) : gemmaGenerateJson(params);
  }
}

async function geminiGenerateJson({
  system,
  prompt,
  image,
  schema,
}: GenerateJsonParams): Promise<string> {
  const input = image
    ? [
        { type: "image" as const, mime_type: image.mimeType, data: image.data },
        { type: "text" as const, text: prompt },
      ]
    : prompt;
  const interaction = await gemini().interactions.create({
    model: GEMINI_MODEL,
    input,
    system_instruction: system,
    store: false,
    response_format: {
      type: "text",
      mime_type: "application/json",
      schema,
    },
  });
  return interaction.output_text ?? "";
}

const CLAUDE_IMAGE_TYPES = new Set([
  "image/jpeg",
  "image/png",
  "image/gif",
  "image/webp",
]);
type ClaudeImageType = "image/jpeg" | "image/png" | "image/gif" | "image/webp";

function claudeImageBlock(image: AiImage): Anthropic.Beta.BetaImageBlockParam {
  const mediaType = image.mimeType.toLowerCase().replace("image/jpg", "image/jpeg");
  if (!CLAUDE_IMAGE_TYPES.has(mediaType)) {
    throw new AiProviderError(
      400,
      L(
        `Claude no admite imágenes ${image.mimeType}. Usa JPG, PNG, GIF o WebP.`,
        `Claude doesn't support ${image.mimeType} images. Use JPG, PNG, GIF or WebP.`
      )
    );
  }
  return {
    type: "image",
    source: {
      type: "base64",
      media_type: mediaType as ClaudeImageType,
      data: image.data,
    },
  };
}

/**
 * Claude structured outputs require `additionalProperties: false` on every
 * object and every property listed in `required`.
 */
function toClaudeSchema(schema: unknown): unknown {
  if (Array.isArray(schema)) return schema.map(toClaudeSchema);
  if (!schema || typeof schema !== "object") return schema;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(schema)) {
    if (key === "__proto__" || key === "constructor" || key === "prototype") continue;
    out[key] =
      key === "properties" && value && typeof value === "object"
        ? Object.fromEntries(
            Object.entries(value)
              .filter(([k]) => k !== "__proto__" && k !== "constructor" && k !== "prototype")
              .map(([k, v]) => [k, toClaudeSchema(v)])
          )
        : toClaudeSchema(value);
  }
  if (out.type === "object") {
    out.additionalProperties = false;
    const props = Object.keys((out.properties as object) ?? {});
    out.required = props;
  }
  return out;
}

function claudeText(message: Anthropic.Beta.BetaMessage): string {
  if (message.stop_reason === "refusal") {
    throw new AiProviderError(
      422,
      L(
        "Claude rechazó esta petición. Prueba con otra imagen o descripción, o cambia de proveedor.",
        "Claude declined this request. Try another image or description, or switch provider."
      )
    );
  }
  if (message.stop_reason === "max_tokens") {
    throw new AiProviderError(
      502,
      L(
        "La respuesta de Claude se cortó por longitud. Prueba con menos filas o un texto más corto.",
        "Claude's answer was cut off for length. Try fewer rows or a shorter text."
      )
    );
  }
  return message.content
    .filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === "text")
    .map((b) => b.text)
    .join("");
}

async function claudeGenerateJson({
  system,
  prompt,
  image,
  schema,
}: GenerateJsonParams): Promise<string> {
  const content: Anthropic.Beta.BetaContentBlockParam[] = [];
  if (image) content.push(claudeImageBlock(image));
  content.push({ type: "text", text: prompt });

  const stream = anthropic().beta.messages.stream({
    model: CLAUDE_MODEL,
    max_tokens: 8192,
    system,
    messages: [{ role: "user", content }],
    output_config: {
      format: {
        type: "json_schema",
        schema: toClaudeSchema(schema) as Record<string, unknown>,
      },
    },
    ...claudeFallbackParams(),
  });
  return claudeText(await stream.finalMessage());
}

// Local generation can take minutes (cold model load, long imports), so the
// default 5-minute headers/body timeouts of fetch don't apply to Ollama.
const ollamaAgent = new Agent({
  headersTimeout: 30 * 60_000,
  bodyTimeout: 30 * 60_000,
});

/**
 * Gemma 4 through Ollama's /api/chat. `format` constrains the output to the
 * JSON schema. The response is streamed so long local generations don't hit
 * the HTTP headers timeout.
 */
async function gemmaGenerateJson({
  system,
  prompt,
  image,
  schema,
}: GenerateJsonParams): Promise<string> {
  let res: Awaited<ReturnType<typeof undiciFetch>>;
  try {
    res = await undiciFetch(`${OLLAMA_BASE_URL}/api/chat`, {
      dispatcher: ollamaAgent,
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model: GEMMA_MODEL,
        stream: true,
        keep_alive: "30m",
        // Gemma 4 "thinks" by default (~600 hidden tokens per call, ~6x slower
        // on an M2). The JSON schema already guides the answer, so skip it.
        think: false,
        format: schema,
        // Cap the answer: with a JSON schema the model can otherwise loop forever.
        options: { temperature: 0, num_predict: 1500 },
        messages: [
          {
            role: "system",
            content: `${system}\n\nResponde únicamente con JSON que cumpla este esquema:\n${JSON.stringify(schema)}`,
          },
          {
            role: "user",
            content: prompt,
            ...(image ? { images: [image.data] } : {}),
          },
        ],
      }),
    });
  } catch (err) {
    const code = (err as { cause?: { code?: string } })?.cause?.code;
    if (code === "UND_ERR_HEADERS_TIMEOUT" || code === "UND_ERR_BODY_TIMEOUT") {
      throw new AiProviderError(
        504,
        L(
          "Gemma tardó demasiado en responder. Puede que tu Mac esté sin memoria libre: cierra aplicaciones y vuelve a intentarlo.",
          "Gemma took too long to answer. Your Mac may be out of free memory: close some apps and try again."
        )
      );
    }
    throw new AiProviderError(
      503,
      process.env.NODE_ENV === "production"
        ? L(
            "No se pudo conectar con el servicio de IA local (Ollama).",
            "Couldn't connect to the local AI service (Ollama)."
          )
        : L(
            `No se pudo conectar con Ollama en ${OLLAMA_BASE_URL}. Arráncalo con "brew services start ollama" (o abre la app de Ollama).`,
            `Couldn't connect to Ollama at ${OLLAMA_BASE_URL}. Start it with "brew services start ollama" (or open the Ollama app).`
          )
    );
  }

  if (!res.ok || !res.body) {
    const data = (await res.json().catch(() => ({}))) as { error?: string };
    if (res.status === 404) {
      throw new AiProviderError(
        503,
        L(
          `El modelo ${GEMMA_MODEL} no está descargado en Ollama. Ejecuta: ollama pull ${GEMMA_MODEL}`,
          `The ${GEMMA_MODEL} model isn't downloaded in Ollama. Run: ollama pull ${GEMMA_MODEL}`
        )
      );
    }
    throw new AiProviderError(
      res.status,
      data.error || L(`Ollama respondió ${res.status}.`, `Ollama responded ${res.status}.`)
    );
  }

  // NDJSON stream: one {"message":{"content":"..."},"done":bool} per line.
  const decoder = new TextDecoder();
  let buffer = "";
  let output = "";
  let totalBytes = 0;
  const handleLine = (line: string) => {
    if (!line.trim()) return;
    const chunk = JSON.parse(line) as {
      message?: { content?: string };
      error?: string;
    };
    if (chunk.error) throw new AiProviderError(502, `Ollama: ${chunk.error}`);
    output += chunk.message?.content ?? "";
  };
  for await (const part of res.body) {
    totalBytes += part.byteLength;
    if (totalBytes > MAX_LOCAL_AI_RESPONSE_BYTES) {
      await res.body.cancel().catch(() => {});
      throw new AiProviderError(
        502,
        L(
          "La respuesta de Ollama superó el tamaño máximo permitido.",
          "Ollama's response exceeded the maximum allowed size."
        )
      );
    }
    buffer += decoder.decode(part, { stream: true });
    const lines = buffer.split("\n");
    buffer = lines.pop() ?? "";
    lines.forEach(handleLine);
  }
  handleLine(buffer + decoder.decode());
  return output;
}

/**
 * Local model through llama.cpp's OpenAI-compatible /v1/chat/completions.
 * `response_format` with a JSON schema makes llama.cpp constrain the output.
 */
async function llamaCppGenerateJson({
  system,
  prompt,
  image,
  schema,
}: GenerateJsonParams): Promise<string> {
  const unreachable = () =>
    new AiProviderError(
      503,
      process.env.NODE_ENV === "production"
        ? L(
            "No se pudo conectar con el servicio de IA local.",
            "Couldn't connect to the local AI service."
          )
        : L(
            `No se pudo conectar con la IA local en ${LOCAL_AI_URL}. Abre Open WebUI para que arranque llama.cpp.`,
            `Couldn't connect to the local AI at ${LOCAL_AI_URL}. Open Open WebUI so llama.cpp starts.`
          )
    );
  let model = LOCAL_AI_MODEL;
  if (!model) {
    const models = await localAiModels();
    if (!models) throw unreachable();
    model = models[0] ?? "";
    if (!model) {
      throw new AiProviderError(
        503,
        process.env.NODE_ENV === "production"
          ? L(
              "La IA local no tiene ningún modelo cargado.",
              "The local AI has no models loaded."
            )
          : L(
              `La IA local (${LOCAL_AI_URL}) no tiene ningún modelo. Descarga uno en Open WebUI o pon LOCAL_AI_MODEL en el .env.`,
              `The local AI (${LOCAL_AI_URL}) has no models. Download one in Open WebUI or set LOCAL_AI_MODEL in .env.`
            )
      );
    }
  }

  let res: Awaited<ReturnType<typeof undiciFetch>>;
  try {
    res = await undiciFetch(`${LOCAL_AI_URL}/v1/chat/completions`, {
      dispatcher: ollamaAgent,
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model,
        stream: false,
        temperature: 0,
        max_tokens: 1500,
        response_format: {
          type: "json_schema",
          json_schema: { name: "answer", schema },
        },
        // Skip hidden "thinking" on models that support the switch.
        chat_template_kwargs: { enable_thinking: false },
        messages: [
          {
            role: "system",
            content: `${system}\n\nResponde únicamente con JSON que cumpla este esquema:\n${JSON.stringify(schema)}`,
          },
          {
            role: "user",
            content: image
              ? [
                  { type: "text", text: prompt },
                  {
                    type: "image_url",
                    image_url: { url: `data:${image.mimeType};base64,${image.data}` },
                  },
                ]
              : prompt,
          },
        ],
      }),
    });
  } catch (err) {
    const code = (err as { cause?: { code?: string } })?.cause?.code;
    if (code === "UND_ERR_HEADERS_TIMEOUT" || code === "UND_ERR_BODY_TIMEOUT") {
      throw new AiProviderError(
        504,
        L(
          "La IA local tardó demasiado en responder. Puede que tu Mac esté sin memoria libre: cierra aplicaciones y vuelve a intentarlo.",
          "The local AI took too long to answer. Your Mac may be out of free memory: close some apps and try again."
        )
      );
    }
    throw unreachable();
  }

  let data: {
    choices?: Array<{ message?: { content?: string } }>;
    error?: { message?: string } | string;
  } = {};
  try {
    const rawBuf = await readBodyWithLimit(res, MAX_LOCAL_AI_RESPONSE_BYTES);
    data = JSON.parse(rawBuf.toString("utf8")) as typeof data;
  } catch (err) {
    if (err instanceof Error && /exceeds size limit|exceeded/i.test(err.message)) {
      throw new AiProviderError(
        502,
        L(
          "La respuesta de la IA local superó el tamaño máximo permitido.",
          "The local AI response exceeded the maximum allowed size."
        )
      );
    }
  }
  if (!res.ok) {
    const msg = typeof data.error === "string" ? data.error : data.error?.message;
    throw new AiProviderError(
      res.status === 404 ? 503 : res.status,
      L(
        `IA local (${model}): ${msg || `respondió ${res.status}`}`,
        `Local AI (${model}): ${msg || `responded ${res.status}`}`
      )
    );
  }
  return data.choices?.[0]?.message?.content ?? "";
}

// ---------------------------------------------------------------------------
// searchWebUrls
// ---------------------------------------------------------------------------

export interface SearchWebParams {
  /** Natural-language instruction for model-driven search (Gemini, Claude). */
  prompt: string;
  /** Short keyword query for plain search engines (Ollama web search). */
  query: string;
  image?: AiImage;
}

/** Returns source page URLs found by the provider's web search (may be empty). */
export async function searchWebUrls(
  provider: AiProviderId,
  params: SearchWebParams
): Promise<string[]> {
  if (!isProviderConfigured(provider)) return [];
  if (!PROVIDER_INFO[provider].supportsWebSearch) return [];
  switch (provider) {
    case "google":
      return geminiSearchUrls(params);
    case "claude":
      return claudeSearchUrls(params);
    case "gemma":
      return []; // local models don't search the web
  }
}


async function geminiSearchUrls({
  prompt,
  image,
}: SearchWebParams): Promise<string[]> {
  const input = image
    ? [
        { type: "image" as const, mime_type: image.mimeType, data: image.data },
        { type: "text" as const, text: prompt },
      ]
    : prompt;
  const interaction = await gemini().interactions.create({
    model: GEMINI_MODEL,
    input,
    tools: [{ type: "google_search" }],
    store: false,
  });

  const urls: string[] = [];
  for (const step of interaction.steps ?? []) {
    if (step.type !== "model_output") continue;
    for (const block of step.content ?? []) {
      if (block.type !== "text") continue;
      for (const ann of block.annotations ?? []) {
        if (ann.type === "url_citation" && ann.url && !urls.includes(ann.url)) {
          urls.push(ann.url);
        }
      }
    }
  }
  return urls;
}

async function claudeSearchUrls({
  prompt,
  image,
}: SearchWebParams): Promise<string[]> {
  const content: Anthropic.Beta.BetaContentBlockParam[] = [];
  if (image) {
    try {
      content.push(claudeImageBlock(image));
    } catch {
      // Unsupported reference image format: search by text only.
    }
  }
  content.push({ type: "text", text: prompt });

  const messages: Anthropic.Beta.BetaMessageParam[] = [
    { role: "user", content },
  ];
  const urls: string[] = [];
  const addUrl = (url: string | undefined) => {
    if (url && !urls.includes(url)) urls.push(url);
  };

  // The server-side search loop may pause; resume it a couple of times.
  for (let attempt = 0; attempt < 3; attempt++) {
    const stream = anthropic().beta.messages.stream({
      model: CLAUDE_MODEL,
      max_tokens: 16000,
      messages,
      tools: [{ type: "web_search_20260209", name: "web_search", max_uses: 5 }],
      ...claudeFallbackParams(),
    });
    const message = await stream.finalMessage();

    for (const block of message.content) {
      if (block.type === "text") {
        for (const citation of block.citations ?? []) {
          if (citation.type === "web_search_result_location") {
            addUrl(citation.url);
          }
        }
      } else if (
        block.type === "web_search_tool_result" &&
        Array.isArray(block.content)
      ) {
        for (const result of block.content) addUrl(result.url);
      }
    }

    if (message.stop_reason !== "pause_turn") break;
    messages.push({ role: "assistant", content: message.content });
  }
  return urls;
}

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

export function formatAiError(
  error: unknown,
  fallbackMsg: string,
  provider: AiProviderId
): { status: number; message: string; logDetail: string } {
  const info = PROVIDER_INFO[provider];
  if (error instanceof AiProviderError) {
    return {
      status: error.status,
      message: error.message,
      logDetail: `[${provider}] ${error.status}: ${error.message}`,
    };
  }

  const errObj = error as {
    statusCode?: number;
    status?: number;
    message?: string;
    data$?: { error?: { message?: string; code?: string } };
    error?: { message?: string; code?: string; error?: { message?: string } };
  };
  const status = Number(errObj?.statusCode || errObj?.status) || 500;
  const apiMessage =
    errObj?.data$?.error?.message ||
    errObj?.error?.error?.message ||
    errObj?.error?.message ||
    errObj?.message ||
    fallbackMsg;
  const apiCode = errObj?.data$?.error?.code || errObj?.error?.code || "";
  const logDetail = `[${provider}] ${status}: ${apiMessage}`;

  if (
    status === 402 ||
    /prepayment credits|credits are depleted|payment required|credit balance|insufficient balance/i.test(
      apiMessage
    )
  ) {
    return {
      status: 402,
      message: L(
        `Se agotaron los créditos de ${info.label}. Recarga saldo en tu cuenta o cambia de proveedor de IA.`,
        `${info.label} credits are used up. Top up your account or switch AI provider.`
      ),
      logDetail,
    };
  }
  if (
    status === 429 ||
    apiCode === "too_many_requests" ||
    /rate limit|quota/i.test(apiMessage)
  ) {
    return {
      status: 429,
      message: L(
        `Se alcanzó el límite de peticiones de ${info.label}. Espera un momento o cambia de proveedor de IA.`,
        `${info.label} request limit reached. Wait a moment or switch AI provider.`
      ),
      logDetail,
    };
  }
  if (
    status === 401 ||
    status === 403 ||
    /PERMISSION_DENIED|API_KEY_INVALID|invalid x-api-key|authentication/i.test(
      apiMessage
    )
  ) {
    if (provider === "google" && !process.env.GEMINI_API_KEY?.trim() && currentGoogleAccount()) {
      return {
        status,
        message: L(
          "Tu cuenta de Google no tiene permiso para Gemini o la sesión ha caducado. Cierra sesión y vuelve a entrar.",
          "Your Google account has no Gemini permission or the session expired. Sign out and sign in again."
        ),
        logDetail,
      };
    }
    return {
      status,
      message:
        process.env.NODE_ENV === "production"
          ? L(
              `Clave de API inválida o sin permisos para ${info.label}.`,
              `Invalid API key or missing permissions for ${info.label}.`
            )
          : L(
              `Clave de API inválida o sin permisos para ${info.label}. Revisa ${info.envKey} en el .env.`,
              `Invalid API key or missing permissions for ${info.label}. Check ${info.envKey} in .env.`
            ),
      logDetail,
    };
  }
  return {
    status: status >= 400 && status < 600 ? status : 500,
    message: fallbackMsg,
    logDetail,
  };
}
