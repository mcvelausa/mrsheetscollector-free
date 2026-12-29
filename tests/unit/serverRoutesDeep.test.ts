import http, { type Server } from "node:http";
import type { AddressInfo } from "node:net";
import net from "node:net";
import os from "node:os";
import { PassThrough } from "node:stream";
import fs from "node:fs";
import path from "node:path";
import type { Express } from "express";
import sharp from "sharp";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";

const hoisted = vi.hoisted(() => ({
  readPhotoTextMock: vi.fn(),
  warmUpOcrMock: vi.fn(),
  describePhotoMock: vi.fn(),
  warmUpVisionMock: vi.fn(),
  readPhotoBarcodesMock: vi.fn(),
  shouldLookupBarcodesOnlineMock: vi.fn(),
  generateJsonMock: vi.fn(),
  isProviderConfiguredMock: vi.fn(),
  listProvidersMock: vi.fn(),
  checkGoogleAccountGeminiMock: vi.fn(),
  searchWebUrlsMock: vi.fn(),
  ssrfSafeFetchMock: vi.fn(),
}));

vi.mock("../../ai/ocr", () => ({
  readPhotoText: hoisted.readPhotoTextMock,
  warmUpOcr: hoisted.warmUpOcrMock,
}));

vi.mock("../../ai/vision", () => ({
  describePhoto: hoisted.describePhotoMock,
  OBJECT_NAMES: ["Libro", "Cómic", "Figura", "Videojuego", "Taza"],
  warmUpVision: hoisted.warmUpVisionMock,
}));

vi.mock("../../ai/barcode", () => ({
  readPhotoBarcodes: hoisted.readPhotoBarcodesMock,
  shouldLookupBarcodesOnline: hoisted.shouldLookupBarcodesOnlineMock,
}));

vi.mock("../../ai/providers.ts", async () => {
  const actual = await vi.importActual<typeof import("../../ai/providers.ts")>(
    "../../ai/providers.ts"
  );
  const mutableProviderInfo = {
    google: { ...actual.PROVIDER_INFO.google },
    claude: { ...actual.PROVIDER_INFO.claude },
    gemma: {
      label: "Gemma 4 (local, Ollama)",
      envKey: "",
      supportsImages: true,
      supportsWebSearch: false,
    },
  };
  return {
    ...actual,
    PROVIDER_INFO: mutableProviderInfo,
    generateJson: hoisted.generateJsonMock,
    isProviderConfigured: hoisted.isProviderConfiguredMock,
    listProviders: hoisted.listProvidersMock,
    checkGoogleAccountGemini: hoisted.checkGoogleAccountGeminiMock,
    searchWebUrls: hoisted.searchWebUrlsMock,
  };
});

vi.mock("../../ai/security.ts", async () => {
  const actual = await vi.importActual<typeof import("../../ai/security.ts")>(
    "../../ai/security.ts"
  );
  return {
    ...actual,
    ssrfSafeFetch: hoisted.ssrfSafeFetchMock,
  };
});

import { AiProviderError, PROVIDER_INFO } from "../../ai/providers.ts";
import { createApp, startServer } from "../../server.ts";

interface RunningServer {
  app: Express;
  server: Server;
  port: number;
  baseUrl: string;
  close: () => Promise<void>;
}

const activeServers: Server[] = [];
let tcpLoopbackConnectAllowed: boolean | null = null;

async function launchTestServer(
  options: { skipVite?: boolean } = { skipVite: true }
): Promise<RunningServer> {
  const { app } = await createApp(options);
  const server = await new Promise<Server>((resolve, reject) => {
    const srv = app.listen(0, "127.0.0.1", () => resolve(srv));
    srv.on("error", reject);
  });
  activeServers.push(server);
  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;
  return {
    app,
    server,
    port,
    baseUrl,
    close: () => {
      const idx = activeServers.indexOf(server);
      if (idx >= 0) activeServers.splice(idx, 1);
      return closeServer(server);
    },
  };
}

/** Closes without waiting for keep-alive sockets or responses whose body was never read. */
function closeServer(server: Server): Promise<void> {
  return new Promise<void>((resolve) => {
    server.close(() => resolve());
    server.closeAllConnections();
  });
}

/** Resolves once a request of the burst gets 429; a fixed delay is flaky on slow CI runners. */
async function waitForOverflow(burst: Promise<Response>[]): Promise<void> {
  await Promise.any(
    burst.map(async (pending) => {
      if ((await pending).status !== 429) throw new Error("not rejected");
    })
  );
}

async function closeAllActiveServers(): Promise<void> {
  while (activeServers.length > 0) {
    const srv = activeServers.pop()!;
    await closeServer(srv);
  }
}

async function dispatchToExpressApp(
  listener: (req: http.IncomingMessage, res: http.ServerResponse) => void,
  port: number,
  fullUrl: string,
  init: RequestInit = {}
): Promise<Response> {
  const parsed = new URL(fullUrl);
  const socket = new PassThrough() as unknown as net.Socket;
  Object.defineProperty(socket, "remoteAddress", { value: "127.0.0.1", configurable: true });
  Object.defineProperty(socket, "localPort", { value: port, configurable: true });
  Object.assign(socket, { encrypted: false });

  const req = new http.IncomingMessage(socket);
  req.method = (init.method || "GET").toUpperCase();
  req.url = `${parsed.pathname}${parsed.search}`;
  req.httpVersion = "1.1";
  req.httpVersionMajor = 1;
  req.httpVersionMinor = 1;
  req.headers = { host: parsed.host };

  if (init.headers) {
    const hdrs = new Headers(init.headers);
    hdrs.forEach((value, key) => {
      req.headers[key.toLowerCase()] = value;
    });
  }

  const bodyBuf =
    init.body === undefined || init.body === null
      ? Buffer.alloc(0)
      : typeof init.body === "string"
      ? Buffer.from(init.body, "utf8")
      : init.body instanceof Uint8Array
      ? Buffer.from(init.body)
      : Buffer.from(String(init.body), "utf8");

  if (bodyBuf.byteLength > 0 && req.headers["content-length"] === undefined) {
    req.headers["content-length"] = String(bodyBuf.byteLength);
  }

  const res = new http.ServerResponse(req);
  res.assignSocket(socket);
  const chunks: Buffer[] = [];

  return new Promise<Response>((resolve, reject) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      const outHeaders = new Headers();
      for (const [k, v] of Object.entries(res.getHeaders())) {
        if (Array.isArray(v)) {
          for (const item of v) outHeaders.append(k, String(item));
        } else if (v !== undefined) {
          outHeaders.set(k, String(v));
        }
      }
      const fullBody = Buffer.concat(chunks);
      const nullStatus = res.statusCode === 204 || res.statusCode === 304;
      resolve(
        new Response(nullStatus ? null : new Uint8Array(fullBody), {
          status: res.statusCode,
          headers: outHeaders,
        })
      );
    };

    res.writeHead = ((statusCode: number, statusMessage?: unknown, headers?: unknown) => {
      res.statusCode = statusCode;
      const hdrObj = (
        typeof statusMessage === "object" && statusMessage !== null ? statusMessage : headers
      ) as Record<string, string | string[] | number> | undefined;
      if (hdrObj) {
        for (const [k, v] of Object.entries(hdrObj)) {
          if (v !== undefined) res.setHeader(k, v);
        }
      }
      return res;
    }) as typeof res.writeHead;

    res.write = ((chunk: unknown, encoding?: unknown, cb?: unknown) => {
      if (chunk !== undefined && chunk !== null) {
        const enc = typeof encoding === "string" ? (encoding as BufferEncoding) : "utf8";
        chunks.push(
          Buffer.isBuffer(chunk)
            ? chunk
            : chunk instanceof Uint8Array
            ? Buffer.from(chunk)
            : Buffer.from(String(chunk), enc)
        );
      }
      const callback =
        typeof encoding === "function" ? encoding : typeof cb === "function" ? cb : undefined;
      if (callback) (callback as () => void)();
      return true;
    }) as typeof res.write;

    res.end = ((chunk?: unknown, encoding?: unknown, cb?: unknown) => {
      if (chunk !== undefined && chunk !== null && typeof chunk !== "function") {
        const enc = typeof encoding === "string" ? (encoding as BufferEncoding) : "utf8";
        chunks.push(
          Buffer.isBuffer(chunk)
            ? chunk
            : chunk instanceof Uint8Array
            ? Buffer.from(chunk)
            : Buffer.from(String(chunk), enc)
        );
      }
      const callback =
        typeof chunk === "function"
          ? chunk
          : typeof encoding === "function"
          ? encoding
          : typeof cb === "function"
          ? cb
          : undefined;
      Object.defineProperty(res, "writableEnded", { value: true, configurable: true });
      Object.defineProperty(res, "finished", { value: true, configurable: true });
      if (callback) (callback as () => void)();
      queueMicrotask(() => {
        res.emit("finish");
        res.emit("close");
        finish();
      });
      return res;
    }) as typeof res.end;

    try {
      listener(req, res);
      queueMicrotask(() => {
        if (bodyBuf.byteLength > 0) {
          req.push(bodyBuf);
        }
        req.push(null);
      });
    } catch (err) {
      reject(err);
    }
  });
}

async function requestServer(
  srv: Pick<RunningServer, "app" | "port" | "baseUrl">,
  route: string,
  init: RequestInit = {}
): Promise<Response> {
  const fullUrl = route.startsWith("http") ? route : `${srv.baseUrl}${route}`;
  if (tcpLoopbackConnectAllowed !== false) {
    try {
      const response = await fetch(fullUrl, init);
      tcpLoopbackConnectAllowed = true;
      return response;
    } catch (err) {
      const causeCode = (err as { cause?: { code?: string } })?.cause?.code;
      if (causeCode === "EPERM" || causeCode === "EACCES") {
        tcpLoopbackConnectAllowed = false;
      } else {
        throw err;
      }
    }
  }
  return dispatchToExpressApp(srv.app, srv.port, fullUrl, init);
}

async function postJson(
  srv: RunningServer,
  route: string,
  body: unknown,
  extraHeaders: Record<string, string> = {}
): Promise<Response> {
  return requestServer(srv, route, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Origin: srv.baseUrl,
      ...extraHeaders,
    },
    body: JSON.stringify(body),
  });
}

function makeMockFetchResponse(
  body: Buffer | string | null,
  init: {
    status?: number;
    contentType?: string;
    finalUrl?: string;
    headers?: Record<string, string>;
  } = {},
  defaultUrl = "https://cdn.example.com/resource"
) {
  const headers = new Headers(init.headers);
  if (init.contentType) {
    headers.set("content-type", init.contentType);
  }
  const bytes =
    body === null
      ? null
      : typeof body === "string"
      ? new Uint8Array(Buffer.from(body, "utf8"))
      : new Uint8Array(body);
  const response = new Response(bytes, {
    status: init.status ?? 200,
    headers,
  });
  return {
    response: response as never,
    finalUrl: init.finalUrl ?? defaultUrl,
  };
}

let tinyPngBuffer: Buffer;
let tinyPngBase64: string;
let tinyJpegBuffer: Buffer;

const ENV_SNAPSHOT = { ...process.env };

function restoreEnv() {
  for (const key of Object.keys(process.env)) {
    if (!(key in ENV_SNAPSHOT)) {
      delete process.env[key];
    }
  }
  for (const [key, val] of Object.entries(ENV_SNAPSHOT)) {
    if (val === undefined) delete process.env[key];
    else process.env[key] = val;
  }
}

const COMICS_CATEGORY = {
  nombre: "Cómics",
  descripcion: "Colección de cómics y novelas gráficas",
  campos: [
    { key: "titulo", label: "Título", description: "Nombre de la obra", tipo: "text" as const },
    { key: "numero", label: "Número", description: "Número de ejemplar", tipo: "number" as const },
    { key: "editorial", label: "Editorial", description: "Editorial publicada", tipo: "text" as const },
    { key: "precio", label: "Precio", description: "Precio de portada", tipo: "number" as const },
    { key: "moneda", label: "Moneda", description: "Divisa del precio", tipo: "text" as const },
    { key: "cantidad", label: "Cantidad", description: "Ejemplares en stock", tipo: "number" as const },
  ],
};

const FIGURES_CATEGORY = {
  nombre: "Figuras",
  descripcion: "Figuras coleccionables y estatuas",
  campos: [
    { key: "nombre", label: "Nombre", description: "", tipo: "text" as const },
    { key: "precio", label: "Precio", description: "", tipo: "number" as const },
    { key: "edicion_num", label: "Edición", description: "", tipo: "number" as const },
  ],
};

beforeAll(async () => {
  tinyPngBuffer = await sharp({
    create: {
      width: 10,
      height: 10,
      channels: 3,
      background: { r: 220, g: 40, b: 40 },
    },
  })
    .png()
    .toBuffer();
  tinyPngBase64 = tinyPngBuffer.toString("base64");

  tinyJpegBuffer = await sharp({
    create: {
      width: 12,
      height: 12,
      channels: 3,
      background: { r: 30, g: 100, b: 210 },
    },
  })
    .jpeg()
    .toBuffer();
});

beforeEach(() => {
  restoreEnv();
  delete process.env.ALLOW_LAN;
  delete process.env.AI_LOCAL_ONLY;
  delete process.env.GEMINI_API_KEY;
  delete process.env.FIREBASE_PROJECT_ID;
  delete process.env.FIREBASE_APP_ID;
  delete process.env.FIREBASE_API_KEY;
  delete process.env.FIREBASE_AUTH_DOMAIN;
  delete process.env.FIREBASE_STORAGE_BUCKET;
  delete process.env.FIREBASE_MESSAGING_SENDER_ID;
  delete process.env.FIREBASE_MEASUREMENT_ID;
  delete process.env.GOOGLE_OAUTH_CLIENT_ID;
  delete process.env.ALLOWED_EMAILS;
  delete process.env.API_REQUIRE_AUTH;
  delete process.env.TRUST_PROXY_HOPS;
  delete process.env.RENDER;
  process.env.NODE_ENV = "test";

  vi.clearAllMocks();

  PROVIDER_INFO.google.supportsImages = true;
  PROVIDER_INFO.google.supportsWebSearch = true;
  PROVIDER_INFO.claude.supportsImages = true;
  PROVIDER_INFO.claude.supportsWebSearch = true;
  PROVIDER_INFO.gemma.supportsImages = true;
  PROVIDER_INFO.gemma.supportsWebSearch = false;

  hoisted.isProviderConfiguredMock.mockReturnValue(true);
  hoisted.listProvidersMock.mockResolvedValue([
    {
      id: "google",
      label: "Google Gemini",
      supportsImages: true,
      supportsWebSearch: true,
      configured: true,
    },
  ]);
  hoisted.checkGoogleAccountGeminiMock.mockResolvedValue({ ok: true });
  hoisted.shouldLookupBarcodesOnlineMock.mockReturnValue(true);
  hoisted.searchWebUrlsMock.mockResolvedValue([]);
  hoisted.readPhotoTextMock.mockResolvedValue([
    { text: "BATMAN AÑO UNO", confidence: 0.98, height: 42 },
  ]);
  hoisted.readPhotoBarcodesMock.mockResolvedValue([
    { format: "EAN13", code: "9788418382017", kind: "isbn" },
  ]);
  hoisted.describePhotoMock.mockResolvedValue({
    objeto: "Cómic",
    color: "Negro",
    objetoScore: 0.95,
    colorScore: 1,
    objetoFrom: "image",
  });
});

afterEach(async () => {
  await closeAllActiveServers();
});

afterAll(async () => {
  restoreEnv();
  await closeAllActiveServers();
});

describe("1. Health, AI providers, client config, LAN addresses, Gemini account & proxy settings", () => {
  it("handles /api/health, /api/ai-providers, /api/client-config (unset & set), and /api/lan-addresses when ALLOW_LAN is unset", async () => {
    const srv = await launchTestServer();

    const healthRes = await requestServer(srv, "/api/health");
    expect(healthRes.status).toBe(200);
    expect(await healthRes.json()).toEqual({ ok: true });
    expect(healthRes.headers.get("x-content-type-options")).toBe("nosniff");

    const providersRes = await requestServer(srv, "/api/ai-providers");
    expect(providersRes.status).toBe(200);
    const providersBody = await providersRes.json();
    expect(providersBody.default).toBe("google");
    expect(providersBody.ask).toBe(true);
    expect(providersBody.providers).toHaveLength(1);

    // Unset FIREBASE_PROJECT_ID
    const cfgEmptyRes = await requestServer(srv, "/api/client-config");
    expect(cfgEmptyRes.status).toBe(200);
    expect(cfgEmptyRes.headers.get("cache-control")).toBe("no-store");
    const cfgEmpty = await cfgEmptyRes.json();
    expect(cfgEmpty.firebase).toEqual({
      projectId: "",
      appId: "",
      apiKey: "",
      authDomain: "",
      storageBucket: "",
      messagingSenderId: "",
      measurementId: "",
    });
    expect(cfgEmpty.oAuthClientId).toBe("");

    // Set FIREBASE_PROJECT_ID with derived authDomain and storageBucket
    process.env.FIREBASE_PROJECT_ID = "demo-collector";
    process.env.FIREBASE_APP_ID = "1:123:web:abc";
    process.env.FIREBASE_API_KEY = "AIzaDemo";
    process.env.GOOGLE_OAUTH_CLIENT_ID = "123-client.apps.googleusercontent.com";

    const cfgDerivedRes = await requestServer(srv, "/api/client-config");
    const cfgDerived = await cfgDerivedRes.json();
    expect(cfgDerived.firebase.projectId).toBe("demo-collector");
    expect(cfgDerived.firebase.authDomain).toBe("demo-collector.firebaseapp.com");
    expect(cfgDerived.firebase.storageBucket).toBe("demo-collector.firebasestorage.app");
    expect(cfgDerived.oAuthClientId).toBe("123-client.apps.googleusercontent.com");

    // Explicit authDomain and storageBucket override derived defaults
    process.env.FIREBASE_AUTH_DOMAIN = "auth.custom.example.com";
    process.env.FIREBASE_STORAGE_BUCKET = "custom-bucket.appspot.com";
    const cfgCustomRes = await requestServer(srv, "/api/client-config");
    const cfgCustom = await cfgCustomRes.json();
    expect(cfgCustom.firebase.authDomain).toBe("auth.custom.example.com");
    expect(cfgCustom.firebase.storageBucket).toBe("custom-bucket.appspot.com");

    // /api/lan-addresses returns 404 when ALLOW_LAN is not enabled (es and en)
    const lanEs = await requestServer(srv, "/api/lan-addresses");
    expect(lanEs.status).toBe(404);
    expect(await lanEs.json()).toEqual({ error: "Deshabilitado." });

    const lanEn = await requestServer(srv, "/api/lan-addresses", {
      headers: { "x-lang": "en" },
    });
    expect(lanEn.status).toBe(404);
    expect(await lanEn.json()).toEqual({ error: "Disabled." });
  });

  it("supports ALLOW_LAN=true, TRUST_PROXY_HOPS, RENDER=true, and POST /api/gemini-account branches", async () => {
    process.env.ALLOW_LAN = "true";
    process.env.TRUST_PROXY_HOPS = "2";
    const { app: proxyApp, allowLan } = await createApp({ skipVite: true });
    expect(allowLan).toBe(true);
    expect(proxyApp.get("trust proxy")).toBe(2);

    delete process.env.TRUST_PROXY_HOPS;
    process.env.RENDER = "true";
    const { app: renderApp } = await createApp({ skipVite: true });
    expect(renderApp.get("trust proxy")).toBe(1);

    process.env.TRUST_PROXY_HOPS = "0";
    const { app: zeroProxyApp } = await createApp({ skipVite: true });
    expect(zeroProxyApp.get("trust proxy")).toBe(false);

    const srv = await launchTestServer();
    const netSpy = vi.spyOn(os, "networkInterfaces").mockReturnValueOnce({
      lo0: [
        {
          address: "127.0.0.1",
          netmask: "255.0.0.0",
          family: "IPv4",
          mac: "00:00:00:00:00:00",
          internal: true,
          cidr: "127.0.0.1/8",
        },
      ],
      en0: [
        {
          address: "192.168.1.42",
          netmask: "255.255.255.0",
          family: "IPv4",
          mac: "aa:bb:cc:dd:ee:ff",
          internal: false,
          cidr: "192.168.1.42/24",
        },
        {
          address: "fe80::1",
          netmask: "ffff:ffff:ffff:ffff::",
          family: "IPv6",
          mac: "aa:bb:cc:dd:ee:ff",
          internal: false,
          cidr: "fe80::1/64",
          scopeid: 0,
        },
      ],
    });
    const lanRes = await requestServer(srv, "/api/lan-addresses");
    expect(lanRes.status).toBe(200);
    const lanJson = await lanRes.json();
    expect(lanJson.urls).toEqual([`http://192.168.1.42:${srv.port}`]);
    netSpy.mockRestore();

    // 1) AI_LOCAL_ONLY=true -> local-only
    process.env.AI_LOCAL_ONLY = "true";
    const localRes = await postJson(srv, "/api/gemini-account", {});
    expect(localRes.status).toBe(200);
    expect(await localRes.json()).toEqual({ ok: false, reason: "local-only" });

    // 2) GEMINI_API_KEY set -> viaKey: true
    delete process.env.AI_LOCAL_ONLY;
    process.env.GEMINI_API_KEY = "AIzaSyFakeKey";
    const keyRes = await postJson(srv, "/api/gemini-account", {});
    expect(keyRes.status).toBe(200);
    expect(await keyRes.json()).toEqual({ ok: true, viaKey: true });

    // 3) Delegates to checkGoogleAccountGemini()
    delete process.env.GEMINI_API_KEY;
    hoisted.checkGoogleAccountGeminiMock.mockResolvedValueOnce({
      ok: true,
      noProject: true,
    });
    const delegatedRes = await postJson(
      srv,
      "/api/gemini-account",
      {},
      {
        "x-google-token": "ya29.valid_token_with_20_plus_chars",
        "x-google-project": "my-gcp-proj",
      }
    );
    expect(delegatedRes.status).toBe(200);
    expect(await delegatedRes.json()).toEqual({ ok: true, noProject: true });
    expect(hoisted.checkGoogleAccountGeminiMock).toHaveBeenCalledTimes(1);
  });
});

describe("2. POST /api/analyze & POST /api/analyze-text", () => {
  it("validates inputs, provider configuration, PayloadTooLargeError, and AI error formatting on /api/analyze", async () => {
    const srv = await launchTestServer();

    // 400 missing image (es + en)
    const noImgEs = await postJson(srv, "/api/analyze", {
      categories: [COMICS_CATEGORY],
    });
    expect(noImgEs.status).toBe(400);
    expect((await noImgEs.json()).error).toContain("Falta la imagen");

    const noImgEn = await postJson(
      srv,
      "/api/analyze",
      { categories: [COMICS_CATEGORY] },
      { "x-lang": "en" }
    );
    expect(noImgEn.status).toBe(400);
    expect((await noImgEn.json()).error).toContain("image to analyze is missing");

    // 413 PayloadTooLargeError (invalid base64 decoding to 0 bytes)
    const invalidB64 = await postJson(srv, "/api/analyze", {
      imageBase64: "===",
      categories: [COMICS_CATEGORY],
    });
    expect(invalidB64.status).toBe(413);

    // 400 empty categories (after sanitizing invalid entries)
    const emptyCats = await postJson(srv, "/api/analyze", {
      imageBase64: tinyPngBase64,
      categories: [null, { nombre: "   " }],
    });
    expect(emptyCats.status).toBe(400);
    expect((await emptyCats.json()).error).toContain("al menos una colección");

    // 500 provider not configured
    hoisted.isProviderConfiguredMock.mockReturnValueOnce(false);
    const unconfRes = await postJson(srv, "/api/analyze", {
      imageBase64: tinyPngBase64,
      categories: [COMICS_CATEGORY],
    });
    expect(unconfRes.status).toBe(500);
    expect((await unconfRes.json()).error).toContain("GEMINI_API_KEY");

    // AI error formatting (e.g. 429 rate limit from provider)
    hoisted.generateJsonMock.mockRejectedValueOnce(
      Object.assign(new Error("Resource exhausted: quota exceeded"), { status: 429 })
    );
    const errRes = await postJson(srv, "/api/analyze", {
      imageBase64: tinyPngBase64,
      categories: [COMICS_CATEGORY],
    });
    expect(errRes.status).toBe(429);
    expect((await errRes.json()).error).toContain("límite de peticiones");
  });

  it("handles single category, forcedCategory, multi-category classification + fallback, schema fallback, and localized numbers/currencies", async () => {
    const srv = await launchTestServer();

    // Single category auto-selection + localized EU price ("1.234,56 €") -> detects Euros from price field, quantity defaults to 1
    // Also exercises sanitizeCategories forbidden key filtering, missing label/description, & duplicate field key skipping
    const catWithExtras = {
      nombre: "Cómics",
      campos: [
        ...COMICS_CATEGORY.campos,
        { key: "notas" },
        {},
        { key: "__proto__", label: "Bad", description: "", tipo: "text" as const },
        { key: "titulo", label: "Duplicate", description: "", tipo: "text" as const },
        null as unknown as (typeof COMICS_CATEGORY.campos)[0],
      ],
    };
    hoisted.generateJsonMock.mockResolvedValueOnce(
      JSON.stringify({
        titulo: "Spider-Man",
        numero: "12",
        editorial: null,
        notas: "Primera edición",
        precio: "1.234,56 €",
        moneda: "",
        cantidad: "",
      })
    );
    const singleRes = await postJson(srv, "/api/analyze", {
      imageBase64: `data:image/jpg;base64,${tinyPngBase64}`,
      mimeType: "image/jpg; charset=utf-8",
      categories: [catWithExtras, {}],
    });
    expect(singleRes.status).toBe(200);
    expect(await singleRes.json()).toEqual({
      categoria: "Cómics",
      campos: {
        titulo: "Spider-Man",
        numero: 12,
        editorial: "",
        notas: "Primera edición",
        precio: 1234.56,
        moneda: "Euros",
        cantidad: 1,
      },
    });

    // Multi-category with forcedCategory + empty campos fallback (`nombre` schema property)
    const emptyFieldsCategory = {
      nombre: "Varios",
      descripcion: "Sin campos",
      campos: [],
    };
    hoisted.generateJsonMock.mockResolvedValueOnce(JSON.stringify({ nombre: "Objeto raro" }));
    const forcedRes = await postJson(srv, "/api/analyze", {
      imageBase64: tinyPngBase64,
      mimeType: "image/svg+xml", // normalized to image/jpeg
      forcedCategory: "Varios",
      categories: [COMICS_CATEGORY, emptyFieldsCategory],
    });
    expect(forcedRes.status).toBe(200);
    expect(await forcedRes.json()).toEqual({
      categoria: "Varios",
      campos: {},
    });

    // Multi-category AI classification selecting second category + US number "1,234.56" + empty non-quantity number
    hoisted.generateJsonMock
      .mockResolvedValueOnce(JSON.stringify({ categoria: "Figuras" }))
      .mockResolvedValueOnce(
        JSON.stringify({
          nombre: "Batman Statue",
          precio: "$1,234.56",
          edicion_num: "",
        })
      );
    const multiRes = await postJson(srv, "/api/analyze", {
      imageBase64: tinyPngBase64,
      categories: [COMICS_CATEGORY, FIGURES_CATEGORY],
    });
    expect(multiRes.status).toBe(200);
    expect(await multiRes.json()).toEqual({
      categoria: "Figuras",
      campos: {
        nombre: "Batman Statue",
        precio: 1234.56,
        edicion_num: "",
      },
    });

    // Multi-category classification fallback when AI returns an unknown category -> falls back to categories[0]
    // Tests Pesetas currency field + thousands grouping "1,000" and multi-dot "1.234.567"
    hoisted.generateJsonMock
      .mockResolvedValueOnce(JSON.stringify({ categoria: "Inexistente" }))
      .mockResolvedValueOnce(
        JSON.stringify({
          titulo: "Mortadelo",
          numero: "1,000",
          editorial: "Bruguera",
          precio: "1.234.567",
          moneda: "Pesetas",
          cantidad: "3",
        })
      );
    const fallbackRes = await postJson(srv, "/api/analyze", {
      imageBase64: tinyPngBase64,
      forcedCategory: "NoExiste",
      categories: [COMICS_CATEGORY, FIGURES_CATEGORY],
    });
    expect(fallbackRes.status).toBe(200);
    expect(await fallbackRes.json()).toEqual({
      categoria: "Cómics",
      campos: {
        titulo: "Mortadelo",
        numero: 1000,
        editorial: "Bruguera",
        precio: 1234567,
        moneda: "Pesetas",
        cantidad: 3,
      },
    });
  });

  it("covers POST /api/analyze-text validations, classification, fallback, Dolares currency, and errors", async () => {
    const srv = await launchTestServer();

    // 400 missing productQuery
    const missingQuery = await postJson(
      srv,
      "/api/analyze-text",
      { productQuery: "   ", categories: [COMICS_CATEGORY] },
      { "x-lang": "en" }
    );
    expect(missingQuery.status).toBe(400);
    expect((await missingQuery.json()).error).toBe("Type the product name.");

    // 400 empty categories
    const emptyCats = await postJson(srv, "/api/analyze-text", {
      productQuery: "Watchmen",
      categories: "not-an-array",
    });
    expect(emptyCats.status).toBe(400);

    // 500 unconfigured provider
    hoisted.isProviderConfiguredMock.mockReturnValueOnce(false);
    const unconf = await postJson(srv, "/api/analyze-text", {
      productQuery: "Watchmen",
      categories: [COMICS_CATEGORY],
    });
    expect(unconf.status).toBe(500);

    // Single category auto-selection with decimal comma "19,95" and USD currency
    hoisted.generateJsonMock.mockResolvedValueOnce(
      JSON.stringify({
        titulo: "Watchmen",
        numero: 1,
        editorial: "DC",
        precio: "19,95",
        moneda: "USD",
        cantidad: 2,
      })
    );
    const singleOk = await postJson(srv, "/api/analyze-text", {
      productQuery: "Watchmen #1 DC",
      categories: [COMICS_CATEGORY],
    });
    expect(singleOk.status).toBe(200);
    expect(await singleOk.json()).toEqual({
      categoria: "Cómics",
      campos: {
        titulo: "Watchmen",
        numero: 1,
        editorial: "DC",
        precio: 19.95,
        moneda: "Dolares",
        cantidad: 2,
      },
    });

    // Multi-category classification + unknown category fallback + non-numeric price ("gratis")
    hoisted.generateJsonMock
      .mockResolvedValueOnce("```json\n{\"categoria\":\"Unknown\"}\n```")
      .mockResolvedValueOnce(
        JSON.stringify({
          titulo: "Promo Issue",
          numero: "7",
          editorial: "Marvel",
          precio: "gratis",
          moneda: "JPY",
          cantidad: "1",
        })
      );
    const multiFallback = await postJson(srv, "/api/analyze-text", {
      productQuery: "Promo Issue",
      categories: [COMICS_CATEGORY, FIGURES_CATEGORY],
    });
    expect(multiFallback.status).toBe(200);
    expect(await multiFallback.json()).toEqual({
      categoria: "Cómics",
      campos: {
        titulo: "Promo Issue",
        numero: 7,
        editorial: "Marvel",
        precio: "",
        moneda: "",
        cantidad: 1,
      },
    });

    // Forced category on /api/analyze-text
    hoisted.generateJsonMock.mockResolvedValueOnce(
      JSON.stringify({ nombre: "Goku Figure", precio: "45.50", edicion_num: "1" })
    );
    const forcedOk = await postJson(srv, "/api/analyze-text", {
      productQuery: "Goku Figure",
      forcedCategory: "Figuras",
      categories: [COMICS_CATEGORY, FIGURES_CATEGORY],
    });
    expect(forcedOk.status).toBe(200);
    expect((await forcedOk.json()).categoria).toBe("Figuras");

    // AI error handling
    hoisted.generateJsonMock.mockRejectedValueOnce(new AiProviderError(503, "Servicio ocupado"));
    const aiErr = await postJson(srv, "/api/analyze-text", {
      productQuery: "Akira",
      categories: [COMICS_CATEGORY],
    });
    expect(aiErr.status).toBe(503);
    expect(await aiErr.json()).toEqual({ error: "Servicio ocupado" });
  });
});

describe("3. POST /api/categorize-rows (validations, noAi deterministic mode, and AI chunked mode)", () => {
  it("validates empty rows, maxRows limits (AI vs noAi), empty categories, and unconfigured provider", async () => {
    const srv = await launchTestServer();

    // Empty rows
    const emptyRes = await postJson(srv, "/api/categorize-rows", {
      rows: [],
      categories: [COMICS_CATEGORY],
    });
    expect(emptyRes.status).toBe(400);

    // >200 rows rejected in AI mode
    const rows201 = Array.from({ length: 201 }, (_, i) => [`Item ${i}`]);
    const tooManyAi = await postJson(srv, "/api/categorize-rows", {
      rows: rows201,
      categories: [COMICS_CATEGORY],
    });
    expect(tooManyAi.status).toBe(400);
    expect((await tooManyAi.json()).error).toContain("200");

    // >2000 rows rejected in noAi mode
    const rows2001 = Array.from({ length: 2001 }, (_, i) => [`Item ${i}`]);
    const tooManyNoAi = await postJson(
      srv,
      "/api/categorize-rows",
      {
        rows: rows2001,
        noAi: true,
        categories: [COMICS_CATEGORY],
      },
      { "x-lang": "en" }
    );
    expect(tooManyNoAi.status).toBe(400);
    expect((await tooManyNoAi.json()).error).toContain("2000 maximum");

    // Empty categories
    const noCats = await postJson(srv, "/api/categorize-rows", {
      rows: [["Batman"]],
      categories: [],
    });
    expect(noCats.status).toBe(400);

    // Unconfigured provider in AI mode
    hoisted.isProviderConfiguredMock.mockReturnValueOnce(false);
    const unconf = await postJson(srv, "/api/categorize-rows", {
      rows: [["Batman"]],
      categories: [COMICS_CATEGORY],
    });
    expect(unconf.status).toBe(500);
  });

  it("maps rows deterministically in noAi mode (aliases, substrings, totals, invalid titles, titleless category, and currency detection)", async () => {
    const srv = await launchTestServer();

    // Alias matching: title->titulo, no->numero, Editorial Principal (substring)->editorial, PVP->precio, qty->cantidad
    // Plus https image extraction, Total/Subtotal/Suma skipping, meaningless title skipping, and currency detection from source cells
    const headers = ["Title", "No", "Editorial Principal", "PVP", "Qty", "Extra"];
    const rows = [
      ["Akira", "1", "Norma", "500 ptas", "2", "https://images.example.com/akira1.jpg"],
      ["Batman", "2", "ECC", "$19.95", "", "http://insecure.example.com/pic.jpg"],
      ["Watchmen", "3", "Planeta", "15 euros", "1", "https://localhost/blocked.jpg"],
      ["Total general", "", "", "999", "", ""],
      ["Subtotal mes", "", "", "100", "", ""],
      ["Suma parcial", "", "", "50", "", ""],
      ["-", "4", "Marvel", "10", "1", ""],
      ["N/A", "5", "DC", "10", "1", ""],
      ["sin título", "6", "DC", "10", "1", ""],
      ["", "", "", "", "", ""],
      null as unknown as string[],
    ];

    const res = await postJson(srv, "/api/categorize-rows", {
      headers,
      rows,
      forcedCategory: "Cómics",
      noAi: true,
      categories: [COMICS_CATEGORY],
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.skippedCount).toBe(8);
    expect(body.items).toEqual([
      {
        rowIndex: 0,
        categoria: "Cómics",
        campos: {
          titulo: "Akira",
          numero: 1,
          editorial: "Norma",
          precio: 500,
          moneda: "Pesetas",
          cantidad: 2,
        },
        imageUrl: "https://images.example.com/akira1.jpg",
      },
      {
        rowIndex: 1,
        categoria: "Cómics",
        campos: {
          titulo: "Batman",
          numero: 2,
          editorial: "ECC",
          precio: 19.95,
          moneda: "Dolares",
          cantidad: 1,
        },
        imageUrl: "",
      },
      {
        rowIndex: 2,
        categoria: "Cómics",
        campos: {
          titulo: "Watchmen",
          numero: 3,
          editorial: "Planeta",
          precio: 15,
          moneda: "Euros",
          cantidad: 1,
        },
        imageUrl: "",
      },
    ]);

    // Category WITHOUT title-like fields -> exercises fallback in isValidImportedProduct
    // Also tests generic header currency detection via looksLikePriceCell ("$29.99")
    const stampsCategory = {
      nombre: "Sellos",
      descripcion: "Sellos postales",
      campos: [
        { key: "pais", label: "País", description: "País emisor", tipo: "text" as const },
        { key: "precio", label: "Precio", description: "Valor", tipo: "number" as const },
        { key: "moneda", label: "Moneda", description: "Divisa", tipo: "text" as const },
        { key: "cantidad", label: "Cantidad", description: "Unidades", tipo: "number" as const },
      ],
    };
    const stampRes = await postJson(srv, "/api/categorize-rows", {
      headers: ["País", "ColExtra"],
      rows: [
        ["España", "$29.99"],
        ["-", "$10.00"],
      ],
      noAi: true,
      categories: [stampsCategory],
    });
    expect(stampRes.status).toBe(200);
    const stampBody = await stampRes.json();
    expect(stampBody.skippedCount).toBe(1);
    expect(stampBody.items).toEqual([
      {
        rowIndex: 0,
        categoria: "Sellos",
        campos: {
          pais: "España",
          precio: "",
          moneda: "Dolares",
          cantidad: 1,
        },
        imageUrl: "",
      },
    ]);
  });

  it("chunks >25 rows in AI mode, handles forcedCategory vs auto, skips invalid rows, sanitizes imageUrl, and formats AI errors", async () => {
    const srv = await launchTestServer();

    // 27 rows -> 2 chunks (25 + 2)
    const rows = Array.from({ length: 27 }, (_, idx) => [`Comic ${idx}`, `${idx + 1} €`]);

    hoisted.generateJsonMock
      .mockResolvedValueOnce(
        JSON.stringify({
          items: [
            {
              rowIndex: 0,
              categoria: "Cómics",
              imageUrl: "https://cdn.example.com/cover0.png",
              campos: [
                { key: "titulo", value: "Comic 0" },
                { key: "numero", value: "1" },
                { key: "", value: "ignored" },
              ],
            },
            {
              rowIndex: 1,
              categoria: "UnknownCat",
              imageUrl: "https://cdn.example.com/bad\"quote.png",
              campos: [{ key: "titulo", value: "" }],
            },
          ],
        })
      )
      .mockResolvedValueOnce(
        JSON.stringify({
          items: [
            {
              rowIndex: 25,
              categoria: "Figuras",
              imageUrl: "http://not-https.example.com/a.jpg",
              campos: [
                { key: "nombre", value: "Spawn Figure" },
                { key: "precio", value: "26" },
              ],
            },
          ],
        })
      );

    const aiRes = await postJson(srv, "/api/categorize-rows", {
      headers: ["Nombre", ""],
      rows,
      forcedCategory: "auto",
      categories: [COMICS_CATEGORY, FIGURES_CATEGORY],
    });
    expect(aiRes.status).toBe(200);
    expect(hoisted.generateJsonMock).toHaveBeenCalledTimes(2);
    const aiBody = await aiRes.json();
    expect(aiBody.skippedCount).toBe(1);
    expect(aiBody.items).toHaveLength(2);
    expect(aiBody.items[0]).toEqual({
      rowIndex: 0,
      categoria: "Cómics",
      campos: {
        titulo: "Comic 0",
        numero: 1,
        editorial: "",
        precio: "",
        moneda: "Euros",
        cantidad: 1,
      },
      imageUrl: "https://cdn.example.com/cover0.png",
    });
    expect(aiBody.items[1]).toEqual({
      rowIndex: 25,
      categoria: "Figuras",
      campos: {
        nombre: "Spawn Figure",
        precio: 26,
        edicion_num: "",
      },
      imageUrl: "",
    });

    // Forced category note branch + AI error branch
    hoisted.generateJsonMock.mockRejectedValueOnce(new Error("AI timeout"));
    const errRes = await postJson(srv, "/api/categorize-rows", {
      headers: ["Título"],
      rows: [["X-Men"]],
      forcedCategory: "Cómics",
      categories: [COMICS_CATEGORY],
    });
    expect(errRes.status).toBe(500);
    expect((await errRes.json()).error).toContain("Error clasificando filas");
  });
});

describe("4. POST /api/find-product-image & POST /api/fetch-image-url", () => {
  it("handles validation, OpenLibrary cover hit, and Wikipedia image hit on /api/find-product-image", async () => {
    const srv = await launchTestServer();

    // 400 missing query
    const noQuery = await postJson(srv, "/api/find-product-image", { query: "  " });
    expect(noQuery.status).toBe(400);

    // 413 invalid referenceImageBase64
    const badRef = await postJson(srv, "/api/find-product-image", {
      query: "Batman",
      referenceImageBase64: "===",
    });
    expect(badRef.status).toBe(413);

    // Book-like query hitting OpenLibrary cover
    hoisted.ssrfSafeFetchMock
      .mockResolvedValueOnce(
        makeMockFetchResponse(JSON.stringify({ docs: [{ cover_i: 98765 }] }), {
          contentType: "application/json",
          finalUrl: "https://openlibrary.org/search.json",
        })
      )
      .mockResolvedValueOnce(
        makeMockFetchResponse(tinyJpegBuffer, {
          contentType: "image/jpg",
          finalUrl: "https://covers.openlibrary.org/b/id/98765-L.jpg",
        })
      );

    const olRes = await postJson(srv, "/api/find-product-image", {
      query: "Batman cómic Año Uno",
    });
    expect(olRes.status).toBe(200);
    expect(await olRes.json()).toEqual({
      imageBase64: tinyJpegBuffer.toString("base64"),
      mimeType: "image/jpeg",
      sourceUrl: "https://covers.openlibrary.org/b/id/98765-L.jpg",
    });

    // Non-book query hitting Wikipedia thumbnail (first page has no thumb, second page succeeds)
    hoisted.ssrfSafeFetchMock
      .mockResolvedValueOnce(
        makeMockFetchResponse(
          JSON.stringify({
            query: {
              pages: {
                "1": { title: "No Thumb" },
                "2": {
                  thumbnail: {
                    source: "https://upload.wikimedia.org/wikipedia/commons/thumb/switch.png",
                  },
                },
              },
            },
          }),
          { contentType: "application/json" }
        )
      )
      .mockResolvedValueOnce(
        makeMockFetchResponse(tinyPngBuffer, {
          contentType: "image/png",
          finalUrl: "https://upload.wikimedia.org/wikipedia/commons/thumb/switch.png",
        })
      );

    const wikiRes = await postJson(srv, "/api/find-product-image", {
      query: "Nintendo Switch Consola",
    });
    expect(wikiRes.status).toBe(200);
    expect(await wikiRes.json()).toEqual({
      imageBase64: tinyPngBuffer.toString("base64"),
      mimeType: "image/png",
      sourceUrl: "https://upload.wikimedia.org/wikipedia/commons/thumb/switch.png",
    });
  });

  it("handles grounded searchWebUrls (host sorting, direct image, HTML og:image, SVG rejection), hasReference fallback, and all-miss", async () => {
    const srv = await launchTestServer();

    // 1) Grounded search with referenceImageUrl (auto-fetches ref image) + host sorting + 404 page skip + HTML og:image (rejecting SVG first, accepting PNG second)
    hoisted.searchWebUrlsMock.mockResolvedValueOnce([
      "http://localhost/unsafe",
      "https://other-store.example.com/item",
      "https://shop.reference-site.com/missing-page",
      "https://shop.reference-site.com/product/123",
    ]);

    hoisted.ssrfSafeFetchMock.mockImplementation(async (url: string) => {
      if (url === "https://www.reference-site.com/sample.png") {
        return makeMockFetchResponse(tinyPngBuffer, {
          contentType: "image/png",
          finalUrl: url,
        });
      }
      if (url === "https://shop.reference-site.com/product/123") {
        return makeMockFetchResponse(
          `<html><head>
            <meta property="og:image" content="https://cdn.reference-site.com/logo.svg">
            <meta name="twitter:image" content="/images/cover.png">
          </head><body></body></html>`,
          {
            contentType: "text/html; charset=utf-8",
            finalUrl: url,
          }
        );
      }
      if (url === "https://cdn.reference-site.com/logo.svg") {
        return makeMockFetchResponse("<svg></svg>", {
          contentType: "image/svg+xml",
          finalUrl: url,
        });
      }
      if (url === "https://shop.reference-site.com/images/cover.png") {
        return makeMockFetchResponse(tinyPngBuffer, {
          contentType: "image/png",
          finalUrl: url,
        });
      }
      return makeMockFetchResponse("Not Found", { status: 404 });
    });

    const groundedRes = await postJson(srv, "/api/find-product-image", {
      query: "Perfume Chanel",
      collectionName: "Perfumes",
      referenceImageUrl: "https://www.reference-site.com/sample.png",
    });
    expect(groundedRes.status).toBe(200);
    expect(await groundedRes.json()).toEqual({
      imageBase64: tinyPngBuffer.toString("base64"),
      mimeType: "image/png",
      sourceUrl: "https://shop.reference-site.com/images/cover.png",
    });

    // 2) Direct image URL hit in grounded searchWebUrls with referenceImageBase64
    hoisted.searchWebUrlsMock.mockResolvedValueOnce(["https://img.example.com/direct.jpg"]);
    hoisted.ssrfSafeFetchMock.mockResolvedValueOnce(
      makeMockFetchResponse(tinyJpegBuffer, {
        contentType: "image/jpeg",
        finalUrl: "https://img.example.com/direct.jpg",
      })
    );
    const directGroundedRes = await postJson(srv, "/api/find-product-image", {
      query: "Figura Deku",
      referenceImageBase64: tinyPngBase64,
    });
    expect(directGroundedRes.status).toBe(200);
    expect((await directGroundedRes.json()).sourceUrl).toBe("https://img.example.com/direct.jpg");

    // 3) hasReference last-resort fallback to OpenLibrary & Wikipedia
    hoisted.searchWebUrlsMock.mockResolvedValueOnce([]);
    hoisted.ssrfSafeFetchMock
      .mockResolvedValueOnce(
        makeMockFetchResponse(JSON.stringify({ docs: [{}] }), {
          contentType: "application/json",
        })
      )
      .mockResolvedValueOnce(
        makeMockFetchResponse(
          JSON.stringify({
            query: {
              pages: { "10": { thumbnail: { source: "https://img.example.com/wiki-fallback.png" } } },
            },
          }),
          { contentType: "application/json" }
        )
      )
      .mockResolvedValueOnce(
        makeMockFetchResponse(tinyPngBuffer, {
          contentType: "image/png",
          finalUrl: "https://img.example.com/wiki-fallback.png",
        })
      );

    const lastResortRes = await postJson(srv, "/api/find-product-image", {
      query: "Spider-Man cómic",
      referenceImageBase64: tinyPngBase64,
    });
    expect(lastResortRes.status).toBe(200);
    expect((await lastResortRes.json()).sourceUrl).toBe(
      "https://img.example.com/wiki-fallback.png"
    );

    // Also cover OpenLibrary direct hit inside hasReference last-resort fallback
    hoisted.searchWebUrlsMock.mockResolvedValueOnce([]);
    hoisted.ssrfSafeFetchMock
      .mockResolvedValueOnce(
        makeMockFetchResponse(JSON.stringify({ docs: [{ cover_i: 444 }] }), {
          contentType: "application/json",
        })
      )
      .mockResolvedValueOnce(
        makeMockFetchResponse(tinyJpegBuffer, {
          contentType: "image/jpeg",
          finalUrl: "https://covers.openlibrary.org/b/id/444-L.jpg",
        })
      );
    const lastResortOl = await postJson(srv, "/api/find-product-image", {
      query: "Marvel X-Men",
      referenceImageBase64: tinyPngBase64,
    });
    expect(lastResortOl.status).toBe(200);
    expect((await lastResortOl.json()).sourceUrl).toBe(
      "https://covers.openlibrary.org/b/id/444-L.jpg"
    );

    // 4) All-miss returns null fields (including non-ok 500 in fetchJsonSafe and network error resilience)
    hoisted.searchWebUrlsMock.mockResolvedValueOnce([]);
    hoisted.ssrfSafeFetchMock
      .mockResolvedValueOnce(makeMockFetchResponse("Error", { status: 500 }))
      .mockRejectedValueOnce(new Error("network unreachable"));
    const missRes = await postJson(srv, "/api/find-product-image", {
      query: "Batman Unknown XYZ",
    });
    expect(missRes.status).toBe(200);
    expect(await missRes.json()).toEqual({
      imageBase64: null,
      mimeType: null,
      sourceUrl: null,
    });

    // 5) AI error in searchWebUrls
    hoisted.shouldLookupBarcodesOnlineMock.mockReturnValueOnce(false);
    hoisted.searchWebUrlsMock.mockRejectedValueOnce(new Error("Search API failed"));
    const searchErrRes = await postJson(srv, "/api/find-product-image", {
      query: "Watchmen",
    });
    expect(searchErrRes.status).toBe(500);
  });

  it("handles POST /api/fetch-image-url validation, direct image, HTML og:image, miss, and 500 error", async () => {
    const srv = await launchTestServer();

    // 400 invalid/unsafe URL
    const unsafeRes = await postJson(srv, "/api/fetch-image-url", {
      url: "http://127.0.0.1:8080/secret.png",
    });
    expect(unsafeRes.status).toBe(400);

    // Direct image hit
    hoisted.ssrfSafeFetchMock.mockResolvedValueOnce(
      makeMockFetchResponse(tinyPngBuffer, {
        contentType: "image/png",
        finalUrl: "https://cdn.example.com/photo.png",
      })
    );
    const directRes = await postJson(srv, "/api/fetch-image-url", {
      url: "https://cdn.example.com/photo.png",
    });
    expect(directRes.status).toBe(200);
    expect(await directRes.json()).toEqual({
      imageBase64: tinyPngBuffer.toString("base64"),
      mimeType: "image/png",
      sourceUrl: "https://cdn.example.com/photo.png",
    });

    // HTML og:image hit
    hoisted.ssrfSafeFetchMock
      .mockResolvedValueOnce(
        makeMockFetchResponse("<html></html>", {
          contentType: "text/html",
          finalUrl: "https://shop.example.com/p/1",
        })
      )
      .mockResolvedValueOnce(
        makeMockFetchResponse(
          '<html><head><meta property="og:image" content="https://cdn.example.com/og.jpg"></head></html>',
          {
            contentType: "text/html",
            finalUrl: "https://shop.example.com/p/1",
          }
        )
      )
      .mockResolvedValueOnce(
        makeMockFetchResponse(tinyJpegBuffer, {
          contentType: "image/jpeg",
          finalUrl: "https://cdn.example.com/og.jpg",
        })
      );
    const ogRes = await postJson(srv, "/api/fetch-image-url", {
      url: "https://shop.example.com/p/1",
    });
    expect(ogRes.status).toBe(200);
    expect((await ogRes.json()).sourceUrl).toBe("https://cdn.example.com/og.jpg");

    // Miss (non-html, non-image response + empty 0-byte image response)
    hoisted.ssrfSafeFetchMock
      .mockResolvedValueOnce(
        makeMockFetchResponse(Buffer.alloc(0), {
          contentType: "image/png",
          finalUrl: "https://docs.example.com/empty.png",
        })
      )
      .mockResolvedValueOnce(
        makeMockFetchResponse("%PDF-1.4", {
          contentType: "application/pdf",
          finalUrl: "https://docs.example.com/empty.png",
        })
      );
    const missRes = await postJson(srv, "/api/fetch-image-url", {
      url: "https://docs.example.com/empty.png",
    });
    expect(missRes.status).toBe(200);
    expect(await missRes.json()).toEqual({
      imageBase64: null,
      mimeType: null,
      sourceUrl: "https://docs.example.com/empty.png",
    });

    // Unexpected non-string url triggers 500 catch block
    const err500 = await postJson(srv, "/api/fetch-image-url", {
      url: 12345,
    });
    expect(err500.status).toBe(500);
  });
});

describe("5. GET /api/photo-thumb, POST /api/ocr-photo, POST /api/describe-photo, POST /api/read-photo-text", () => {
  it("serves resized JPEG thumbnails for Drive URL formats and handles 400/502/415/429 on /api/photo-thumb", async () => {
    const srv = await launchTestServer();

    // 400 missing and unsafe URL
    const missing = await requestServer(srv, "/api/photo-thumb");
    expect(missing.status).toBe(400);

    const unsafe = await requestServer(
      srv,
      `/api/photo-thumb?url=${encodeURIComponent("http://localhost/img.png")}`
    );
    expect(unsafe.status).toBe(400);

    // 3 Drive URL patterns -> resized JPEG 200
    const driveUrls = [
      "https://drive.google.com/file/d/FILE_ID_1/view?usp=sharing",
      "https://drive.google.com/uc?export=view&id=FILE_ID_2",
      "https://lh3.googleusercontent.com/d/FILE_ID_3=w1000",
    ];
    const seenTargets: string[] = [];
    hoisted.ssrfSafeFetchMock.mockImplementation(async (target: string) => {
      seenTargets.push(target);
      return makeMockFetchResponse(tinyPngBuffer, {
        contentType: "image/png",
        finalUrl: target,
      });
    });

    for (const u of driveUrls) {
      const res = await requestServer(srv, `/api/photo-thumb?url=${encodeURIComponent(u)}`);
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toContain("image/jpeg");
      expect(res.headers.get("cache-control")).toBe("private, max-age=86400");
      const outBuf = Buffer.from(await res.arrayBuffer());
      const meta = await sharp(outBuf).metadata();
      expect(meta.format).toBe("jpeg");
    }
    expect(seenTargets).toEqual([
      "https://lh3.googleusercontent.com/d/FILE_ID_1=w320",
      "https://lh3.googleusercontent.com/d/FILE_ID_2=w320",
      "https://lh3.googleusercontent.com/d/FILE_ID_3=w320",
    ]);

    // 502 when upstream fails
    hoisted.ssrfSafeFetchMock.mockResolvedValueOnce(
      makeMockFetchResponse("Bad Gateway", { status: 502 })
    );
    const upFail = await requestServer(
      srv,
      `/api/photo-thumb?url=${encodeURIComponent("https://cdn.example.com/missing.png")}`
    );
    expect(upFail.status).toBe(502);

    // 415 when upstream returns corrupt image bytes
    hoisted.ssrfSafeFetchMock.mockResolvedValueOnce(
      makeMockFetchResponse(Buffer.from("not-a-valid-raster-image"), {
        contentType: "image/png",
      })
    );
    const corrupt = await requestServer(
      srv,
      `/api/photo-thumb?url=${encodeURIComponent("https://cdn.example.com/corrupt.png")}`
    );
    expect(corrupt.status).toBe(415);

    // 429 concurrency queue overflow (4 active + 32 queued = 36; 37th gets 429)
    let releaseGate!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseGate = resolve;
    });
    hoisted.ssrfSafeFetchMock.mockImplementation(async (target: string) => {
      await gate;
      return makeMockFetchResponse(tinyPngBuffer, {
        contentType: "image/png",
        finalUrl: target,
      });
    });
    const burst = Array.from({ length: 37 }, (_, i) =>
      requestServer(
        srv,
        `/api/photo-thumb?url=${encodeURIComponent(`https://cdn.example.com/p${i}.png`)}`
      )
    );
    await waitForOverflow(burst);
    releaseGate();
    const burstResponses = await Promise.all(burst);
    expect(burstResponses.some((r) => r.status === 429)).toBe(true);
  });

  it("handles POST /api/ocr-photo and POST /api/describe-photo (400, 413, 415, happy paths, fallbacks, 500)", async () => {
    const srv = await launchTestServer();
    const corruptBase64 = Buffer.from("corrupt-binary-image-data").toString("base64");

    // /api/ocr-photo: 400, 413, 415
    expect((await postJson(srv, "/api/ocr-photo", {})).status).toBe(400);
    expect((await postJson(srv, "/api/ocr-photo", { imageBase64: "===" })).status).toBe(413);
    expect((await postJson(srv, "/api/ocr-photo", { imageBase64: corruptBase64 })).status).toBe(
      415
    );

    // /api/ocr-photo: 200 happy path
    const ocrOk = await postJson(srv, "/api/ocr-photo", {
      imageBase64: tinyPngBase64,
    });
    expect(ocrOk.status).toBe(200);
    expect(await ocrOk.json()).toEqual({
      lines: [{ text: "BATMAN AÑO UNO", confidence: 0.98, height: 42 }],
      barcodes: [{ format: "EAN13", code: "9788418382017", kind: "isbn" }],
      objeto: "Cómic",
      color: "Negro",
    });

    // /api/ocr-photo: 200 when barcode and vision reject (graceful fallbacks)
    hoisted.readPhotoBarcodesMock.mockRejectedValueOnce(new Error("zxing error"));
    hoisted.describePhotoMock.mockRejectedValueOnce("non-error-reason");
    const ocrFallback = await postJson(srv, "/api/ocr-photo", {
      imageBase64: tinyPngBase64,
    });
    expect(ocrFallback.status).toBe(200);
    expect(await ocrFallback.json()).toEqual({
      lines: [{ text: "BATMAN AÑO UNO", confidence: 0.98, height: 42 }],
      barcodes: [],
      objeto: "",
      color: "",
    });

    // /api/ocr-photo: 500 when OCR engine fails
    hoisted.readPhotoTextMock.mockRejectedValueOnce(new Error("paddle crash"));
    const ocr500 = await postJson(srv, "/api/ocr-photo", {
      imageBase64: tinyPngBase64,
    });
    expect(ocr500.status).toBe(500);

    // /api/describe-photo: 400, 413, 415, 200, 500
    expect((await postJson(srv, "/api/describe-photo", {})).status).toBe(400);
    expect((await postJson(srv, "/api/describe-photo", { imageBase64: "===" })).status).toBe(413);
    expect(
      (await postJson(srv, "/api/describe-photo", { imageBase64: corruptBase64 })).status
    ).toBe(415);

    const descOk = await postJson(srv, "/api/describe-photo", {
      imageBase64: tinyPngBase64,
      text: "Marvel Comics",
    });
    expect(descOk.status).toBe(200);
    expect(await descOk.json()).toEqual({ objeto: "Cómic", color: "Negro" });

    hoisted.describePhotoMock.mockRejectedValueOnce(new Error("vision crash"));
    const desc500 = await postJson(srv, "/api/describe-photo", {
      imageBase64: tinyPngBase64,
    });
    expect(desc500.status).toBe(500);

    // 429 concurrency queue overflow on localVisionLimiter (2 active + 8 queued = 10; 11th gets 429)
    let releaseVision!: () => void;
    const visionGate = new Promise<void>((resolve) => {
      releaseVision = resolve;
    });
    hoisted.describePhotoMock.mockImplementation(async () => {
      await visionGate;
      return {
        objeto: "Libro",
        color: "Azul",
        objetoScore: 0.9,
        colorScore: 1,
        objetoFrom: "image" as const,
      };
    });
    const visionBurst = Array.from({ length: 12 }, () =>
      postJson(srv, "/api/describe-photo", { imageBase64: tinyPngBase64 })
    );
    await waitForOverflow(visionBurst);
    releaseVision();
    const visionResponses = await Promise.all(visionBurst);
    expect(visionResponses.some((r) => r.status === 429)).toBe(true);
  });

  it("handles POST /api/read-photo-text (400 missing, 413, 500 unconfigured, 400 supportsImages=false, 200 with hint, AI error)", async () => {
    const srv = await launchTestServer();

    expect((await postJson(srv, "/api/read-photo-text", {})).status).toBe(400);
    expect((await postJson(srv, "/api/read-photo-text", { imageBase64: "===" })).status).toBe(413);

    hoisted.isProviderConfiguredMock.mockReturnValueOnce(false);
    expect(
      (await postJson(srv, "/api/read-photo-text", { imageBase64: tinyPngBase64 })).status
    ).toBe(500);

    // supportsImages = false -> 400
    PROVIDER_INFO.gemma.supportsImages = false;
    const noVisionRes = await postJson(
      srv,
      "/api/read-photo-text",
      { imageBase64: tinyPngBase64 },
      { "x-ai-provider": "gemma", "x-lang": "en" }
    );
    expect(noVisionRes.status).toBe(400);
    expect((await noVisionRes.json()).error).toContain("can't analyze photos");
    PROVIDER_INFO.gemma.supportsImages = true;

    // 200 happy path with hint (and searchQuery fallback to detectedName when searchQuery is blank)
    hoisted.generateJsonMock.mockResolvedValueOnce(
      JSON.stringify({
        detectedName: "  Spider-Man #1  ",
        detectedDetails: " Marvel 1990 ",
        searchQuery: "   ",
        altSearchQuery: " Spiderman 1 ",
      })
    );
    const okRes = await postJson(srv, "/api/read-photo-text", {
      imageBase64: tinyPngBase64,
      mimeType: "image/png",
      hint: "Portada de McFarlane",
    });
    expect(okRes.status).toBe(200);
    expect(await okRes.json()).toEqual({
      detectedName: "Spider-Man #1",
      detectedDetails: "Marvel 1990",
      searchQuery: "Spider-Man #1",
      altSearchQuery: "Spiderman 1",
    });

    // AI error
    hoisted.generateJsonMock.mockRejectedValueOnce(new Error("AI failed"));
    const errRes = await postJson(srv, "/api/read-photo-text", {
      imageBase64: tinyPngBase64,
    });
    expect(errRes.status).toBe(500);
  });
});

describe("6. POST /api/suggest-name, POST /api/check-ownership, fallbacks, error handler, production static & startServer()", () => {
  it("handles all POST /api/suggest-name targets, image sources, validations, quote stripping, and 502 empty AI output", async () => {
    const srv = await launchTestServer();

    // 500 unconfigured provider
    hoisted.isProviderConfiguredMock.mockReturnValueOnce(false);
    expect(
      (await postJson(srv, "/api/suggest-name", { fields: { Marca: "Lego" } })).status
    ).toBe(500);

    // 400 barcode without photo (supportsImages=true and supportsImages=false)
    const barcodeNoPhoto = await postJson(srv, "/api/suggest-name", {
      target: "ean13",
      fields: { Marca: "Lego" },
    });
    expect(barcodeNoPhoto.status).toBe(400);
    expect((await barcodeNoPhoto.json()).error).toContain("Hace falta la foto");

    PROVIDER_INFO.gemma.supportsImages = false;
    const barcodeNoImgSupport = await postJson(
      srv,
      "/api/suggest-name",
      { target: "code128", imageBase64: tinyPngBase64 },
      { "x-ai-provider": "gemma", "x-lang": "en" }
    );
    expect(barcodeNoImgSupport.status).toBe(400);
    expect((await barcodeNoImgSupport.json()).error).toContain("can't analyse photos");
    PROVIDER_INFO.gemma.supportsImages = true;

    // 400 no fields & no photo (name vs description, including unsafe imageUrl fallback to undefined)
    const emptyName = await postJson(srv, "/api/suggest-name", {
      fields: { Foto: '=IMAGE("https://x.com/a.jpg")', Link: "https://x.com/p" },
      imageUrl: "http://localhost/blocked.jpg",
    });
    expect(emptyName.status).toBe(400);
    expect((await emptyName.json()).error).toContain("proponer un nombre");

    const emptyDesc = await postJson(srv, "/api/suggest-name", {
      target: "description",
      fields: {},
    });
    expect(emptyDesc.status).toBe(400);
    expect((await emptyDesc.json()).error).toContain("proponer una descripción");

    // target: "name" with fields (including >600-char value truncation) + quote stripping
    hoisted.generateJsonMock.mockResolvedValueOnce(
      JSON.stringify({ name: "«Lego Star Wars Halcón Milenario»" })
    );
    const nameRes = await postJson(srv, "/api/suggest-name", {
      currentName: "Halcón",
      fields: {
        Marca: "Lego",
        Notas: "A".repeat(650),
      },
    });
    expect(nameRes.status).toBe(200);
    expect(await nameRes.json()).toEqual({
      name: "Lego Star Wars Halcón Milenario",
      usedPhoto: false,
    });

    // target: "description" with imageUrl fetched via ssrfSafeFetch
    hoisted.ssrfSafeFetchMock.mockResolvedValueOnce(
      makeMockFetchResponse(tinyJpegBuffer, {
        contentType: "image/jpeg",
        finalUrl: "https://cdn.example.com/item.jpg",
      })
    );
    hoisted.generateJsonMock.mockResolvedValueOnce(
      JSON.stringify({ description: '"Figura articulada de colección en escala 1/12."' })
    );
    const descRes = await postJson(srv, "/api/suggest-name", {
      target: "description",
      currentName: "Descripción corta",
      imageUrl: "https://cdn.example.com/item.jpg",
    });
    expect(descRes.status).toBe(200);
    expect(await descRes.json()).toEqual({
      name: "Figura articulada de colección en escala 1/12.",
      usedPhoto: true,
    });

    // target: "objeto", "color", "ean13", "code128"
    hoisted.generateJsonMock.mockResolvedValueOnce(JSON.stringify({ objeto: "Cómic" }));
    const objRes = await postJson(srv, "/api/suggest-name", {
      target: "objeto",
      currentName: "Libro",
      imageBase64: tinyPngBase64,
    });
    expect(objRes.status).toBe(200);
    expect(await objRes.json()).toEqual({ name: "Cómic", usedPhoto: true });

    hoisted.generateJsonMock.mockResolvedValueOnce(JSON.stringify({ color: "Rojo" }));
    const colorRes = await postJson(srv, "/api/suggest-name", {
      target: "color",
      currentName: "Azul",
      fields: { Producto: "Camiseta" },
    });
    expect(colorRes.status).toBe(200);
    expect(await colorRes.json()).toEqual({ name: "Rojo", usedPhoto: false });

    hoisted.generateJsonMock.mockResolvedValueOnce(JSON.stringify({ code: "9788418382017" }));
    const eanRes = await postJson(srv, "/api/suggest-name", {
      target: "ean13",
      imageBase64: tinyPngBase64,
    });
    expect(eanRes.status).toBe(200);
    expect(await eanRes.json()).toEqual({ name: "9788418382017", usedPhoto: true });

    hoisted.generateJsonMock.mockResolvedValueOnce(JSON.stringify({ code: "ABC-12345" }));
    const c128Res = await postJson(srv, "/api/suggest-name", {
      target: "code128",
      imageBase64: tinyPngBase64,
    });
    expect(c128Res.status).toBe(200);
    expect(await c128Res.json()).toEqual({ name: "ABC-12345", usedPhoto: true });

    // 502 when AI returns empty text
    hoisted.generateJsonMock.mockResolvedValueOnce(JSON.stringify({ name: '""' }));
    const emptyAiRes = await postJson(srv, "/api/suggest-name", {
      fields: { Marca: "Funko" },
    });
    expect(emptyAiRes.status).toBe(502);

    // 413 PayloadTooLargeError & AI error
    const bigErr = await postJson(srv, "/api/suggest-name", {
      imageBase64: "===",
      fields: { Marca: "Funko" },
    });
    expect(bigErr.status).toBe(413);

    hoisted.generateJsonMock.mockRejectedValueOnce(new Error("AI down"));
    const err500 = await postJson(srv, "/api/suggest-name", {
      fields: { Marca: "Funko" },
    });
    expect(err500.status).toBe(500);
  });

  it("handles POST /api/check-ownership, /api/* 404 fallback, sameOriginApiGuard, and global error handler (400 SyntaxError, 413 too large, generic error)", async () => {
    const srv = await launchTestServer();

    // /api/check-ownership: 400 EmptyQueryError
    const emptyOwn = await postJson(srv, "/api/check-ownership", {
      queryText: "   ",
      catalog: [],
    });
    expect(emptyOwn.status).toBe(400);

    // /api/check-ownership: 200 valid search
    const validOwn = await postJson(srv, "/api/check-ownership", {
      queryText: "Batman Año Uno",
      catalog: [
        {
          id: "c-1",
          coleccion: "Cómics",
          fila: 2,
          resumen: "Batman Año Uno - Frank Miller",
          campos: { titulo: "Batman Año Uno", autor: "Frank Miller" },
          fotoUrl: "",
        },
      ],
    });
    expect(validOwn.status).toBe(200);
    const ownJson = await validOwn.json();
    expect(ownJson.status).toBe("owned");
    expect(ownJson.matches).toHaveLength(1);

    // sameOriginApiGuard: 403 on mismatched Origin and 415 on non-JSON POST
    const wrongOriginRes = await requestServer(srv, "/api/check-ownership", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: "https://evil.example.com",
      },
      body: "{}",
    });
    expect(wrongOriginRes.status).toBe(403);

    const nonJsonPost = await requestServer(srv, "/api/check-ownership", {
      method: "POST",
      headers: {
        "Content-Type": "text/plain",
        Origin: srv.baseUrl,
      },
      body: "plain",
    });
    expect(nonJsonPost.status).toBe(415);

    // Unknown /api/* -> 404 JSON
    const notFoundGet = await requestServer(srv, "/api/does-not-exist");
    expect(notFoundGet.status).toBe(404);
    expect(await notFoundGet.json()).toEqual({ error: "Ruta de API no encontrada." });

    // Malformed JSON -> 400 from global error handler
    const badJsonRes = await requestServer(srv, "/api/analyze-text", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: srv.baseUrl,
      },
      body: '{"productQuery": "unclosed',
    });
    expect(badJsonRes.status).toBe(400);
    expect(await badJsonRes.json()).toEqual({
      error: "El formato JSON enviado no es válido.",
    });

    // Oversized JSON (>1mb on jsonSmall route) -> 413 from global error handler
    const hugeBody = JSON.stringify({ productQuery: "x".repeat(1_150_000) });
    const tooLargeRes = await requestServer(srv, "/api/analyze-text", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: srv.baseUrl,
      },
      body: hugeBody,
    });
    expect(tooLargeRes.status).toBe(413);
    expect((await tooLargeRes.json()).error).toContain("tamaño máximo permitido");

    // Unsupported Content-Encoding triggers generic error branch in global error handler
    const badEncodingRes = await requestServer(srv, "/api/analyze-text", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Content-Encoding": "br-invalid-encoding",
        Origin: srv.baseUrl,
      },
      body: "{}",
    });
    expect(badEncodingRes.status).toBe(415);
    expect(await badEncodingRes.json()).toEqual({
      error: "Error interno del servidor.",
    });
  });

  it("serves static files & SPA fallback with Cache-Control headers in NODE_ENV=production and starts/closes startServer()", async () => {
    process.env.NODE_ENV = "production";
    process.env.API_REQUIRE_AUTH = "false";

    // Serve a fixture build so the test does not depend on a previous `npm run build`.
    const fixtureDist = fs.mkdtempSync(path.join(os.tmpdir(), "msc-dist-"));
    onTestFinished(() => fs.rmSync(fixtureDist, { recursive: true, force: true }));
    const assetFile = "index-abc123.js";
    fs.mkdirSync(path.join(fixtureDist, "assets"));
    fs.writeFileSync(path.join(fixtureDist, "index.html"), "<!doctype html><title>Fixture</title>");
    fs.writeFileSync(path.join(fixtureDist, "manifest.webmanifest"), "{}");
    fs.writeFileSync(path.join(fixtureDist, "sw.js"), "");
    fs.writeFileSync(path.join(fixtureDist, "assets", assetFile), "");
    const realResolve = path.resolve;
    const resolveSpy = vi
      .spyOn(path, "resolve")
      .mockImplementation((...parts: string[]) =>
        parts.length === 2 && parts[1] === "dist" ? fixtureDist : realResolve(...parts)
      );
    onTestFinished(() => resolveSpy.mockRestore());

    const prodSrv = await launchTestServer({ skipVite: true });

    // Static index.html, manifest.webmanifest, and sw.js -> Cache-Control: no-cache
    const indexRes = await requestServer(prodSrv, "/index.html");
    expect(indexRes.status).toBe(200);
    expect(indexRes.headers.get("cache-control")).toBe("no-cache");

    const manifestRes = await requestServer(prodSrv, "/manifest.webmanifest");
    expect(manifestRes.status).toBe(200);
    expect(manifestRes.headers.get("cache-control")).toBe("no-cache");

    const swRes = await requestServer(prodSrv, "/sw.js");
    expect(swRes.status).toBe(200);
    expect(swRes.headers.get("cache-control")).toBe("no-cache");

    // Static hashed asset under /assets/ -> immutable long cache
    const assetRes = await requestServer(prodSrv, `/assets/${assetFile}`);
    expect(assetRes.status).toBe(200);
    expect(assetRes.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");

    // SPA fallback for deep client route -> index.html + Cache-Control: no-cache
    const spaRes = await requestServer(prodSrv, "/collections/comics/view");
    expect(spaRes.status).toBe(200);
    expect(spaRes.headers.get("cache-control")).toBe("no-cache");
    const spaHtml = await spaRes.text();
    expect(spaHtml.toLowerCase()).toContain("<!doctype html>");

    await prodSrv.close();

    // Find an available ephemeral port so startServer() (which uses Number(PORT) || 3000) binds cleanly
    const freePort = await new Promise<number>((resolve, reject) => {
      const probe = net.createServer();
      probe.listen(0, "127.0.0.1", () => {
        const p = (probe.address() as AddressInfo).port;
        probe.close((err) => (err ? reject(err) : resolve(p)));
      });
      probe.on("error", reject);
    });

    process.env.PORT = String(freePort);
    process.env.HOST = "127.0.0.1";
    const started = await startServer();
    activeServers.push(started);

    await new Promise<void>((resolve) => {
      if (started.listening) resolve();
      else started.once("listening", () => resolve());
    });

    expect(hoisted.warmUpOcrMock).toHaveBeenCalledTimes(1);
    expect(hoisted.warmUpVisionMock).toHaveBeenCalledTimes(1);
    expect(started.headersTimeout).toBe(20_000);
    expect(started.requestTimeout).toBe(120_000);
    expect(started.keepAliveTimeout).toBe(5_000);

    const startedListener = started.listeners("request")[0] as Express;
    const checkHealth = await requestServer(
      {
        app: startedListener,
        port: freePort,
        baseUrl: `http://127.0.0.1:${freePort}`,
      },
      "/api/health"
    );
    expect(checkHealth.status).toBe(200);
    expect(await checkHealth.json()).toEqual({ ok: true });

    const idx = activeServers.indexOf(started);
    if (idx >= 0) activeServers.splice(idx, 1);
    await closeServer(started);
  });
});
