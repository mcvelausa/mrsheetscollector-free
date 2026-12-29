import fs from "node:fs";
import type { NextFunction, Request, Response as ExpressResponse } from "express";
import sharp from "sharp";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type LookupCallback = (err: Error | null, address: unknown, family: 4 | 6) => void;
type LookupFn = (hostname: string, options: { all?: boolean } | undefined, callback: LookupCallback) => void;

const {
  mockUndiciFetch,
  capturedAgentLookups,
  mockDnsLookup,
  mockPipeline,
  mockFromBlob,
  mockTfEnv,
} = vi.hoisted(() => ({
  mockUndiciFetch: vi.fn(),
  capturedAgentLookups: [] as LookupFn[],
  mockDnsLookup: vi.fn(),
  mockPipeline: vi.fn(),
  mockFromBlob: vi.fn(),
  mockTfEnv: {
    cacheDir: "",
    localModelPath: "",
    allowRemoteModels: false,
  },
}));

vi.mock("undici", () => {
  class MockAgent {
    constructor(opts?: { connect?: { lookup?: LookupFn } }) {
      if (opts?.connect?.lookup) {
        capturedAgentLookups.push(opts.connect.lookup);
      }
    }
  }
  return {
    Agent: MockAgent,
    fetch: mockUndiciFetch,
  };
});

vi.mock("node:dns/promises", () => ({
  default: {
    lookup: mockDnsLookup,
  },
  lookup: mockDnsLookup,
}));

vi.mock("@huggingface/transformers", () => ({
  env: mockTfEnv,
  pipeline: mockPipeline,
  RawImage: {
    fromBlob: mockFromBlob,
  },
}));

const ORIGINAL_ENV = { ...process.env };
const ORIGINAL_FETCH = globalThis.fetch;

function restoreEnv() {
  for (const key of Object.keys(process.env)) {
    if (!(key in ORIGINAL_ENV)) {
      delete process.env[key];
    }
  }
  Object.assign(process.env, ORIGINAL_ENV);
}

async function createBlueImage(): Promise<Buffer> {
  return sharp({
    create: {
      width: 24,
      height: 24,
      channels: 3,
      background: { r: 25, g: 60, b: 210 },
    },
  })
    .png()
    .toBuffer();
}

function createMockReqRes(opts: {
  method?: string;
  ip?: string;
  remoteAddress?: string;
  secure?: boolean;
  headers?: Record<string, string>;
}) {
  const headersMap = Object.fromEntries(
    Object.entries(opts.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v])
  );
  const resHeaders: Record<string, string> = {};
  let statusCode = 200;
  let jsonBody: unknown = undefined;

  const req = {
    method: opts.method ?? "GET",
    ip: opts.ip,
    secure: opts.secure ?? false,
    socket: { remoteAddress: opts.remoteAddress ?? opts.ip },
    header: (name: string) => headersMap[name.toLowerCase()],
  } as unknown as Request;

  const res = {
    setHeader(name: string, value: string) {
      resHeaders[name.toLowerCase()] = value;
      return this;
    },
    set(name: string, value: string) {
      resHeaders[name.toLowerCase()] = value;
      return this;
    },
    status(code: number) {
      statusCode = code;
      return this;
    },
    json(payload: unknown) {
      jsonBody = payload;
      return this;
    },
  } as unknown as ExpressResponse;

  return {
    req,
    res,
    getStatus: () => statusCode,
    getJson: () => jsonBody,
    getHeader: (name: string) => resHeaders[name.toLowerCase()],
  };
}

describe("ai/vision and ai/security deep unit tests", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    restoreEnv();
    process.env.NODE_ENV = "test";
    delete process.env.VISION_MODEL;
    delete process.env.VISION_MODEL_REVISION;
    delete process.env.AI_LOCAL_ONLY;
    delete process.env.API_REQUIRE_AUTH;
    delete process.env.ALLOWED_EMAILS;
    delete process.env.GOOGLE_OAUTH_CLIENT_ID;
    delete process.env.VITE_PUBLIC_APP_URL;
  });

  afterEach(() => {
    globalThis.fetch = ORIGINAL_FETCH;
    restoreEnv();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  describe("ai/vision (pickModel, warmUpVision, CLIP zero-shot describePhoto)", () => {
    it("handles VISION_MODEL=off and invalid VISION_MODEL values", async () => {
      process.env.VISION_MODEL = "off";
      vi.resetModules();
      const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
      const visionOff = await import("../../ai/vision");

      expect(visionOff.MODEL_ID).toBe("");
      visionOff.warmUpVision();
      expect(logSpy).toHaveBeenCalledWith(expect.stringContaining("off"));

      const img = await createBlueImage();
      await expect(visionOff.describePhoto(img)).rejects.toThrow(/photo model off/);

      // Invalid model name (path traversal) -> off
      process.env.VISION_MODEL = "../evil/model";
      vi.resetModules();
      const visionBad = await import("../../ai/vision");
      expect(visionBad.MODEL_ID).toBe("");
    });

    it("picks model based on cgroup memory limits (<1GB, 1-3GB, unlimited)", async () => {
      const origRead = fs.readFileSync.bind(fs);
      const readSpy = vi.spyOn(fs, "readFileSync");

      // 2 GB limit -> Xenova/clip-vit-base-patch32
      readSpy.mockImplementation(((p: fs.PathOrFileDescriptor, ...rest: unknown[]) => {
        if (p === "/sys/fs/cgroup/memory.max") return String(2 * 1024 ** 3);
        return (origRead as (...args: unknown[]) => unknown)(p, ...rest);
      }) as typeof fs.readFileSync);

      vi.resetModules();
      const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
      const mockClassify = vi.fn().mockResolvedValue([]);
      mockPipeline.mockResolvedValueOnce(mockClassify);

      const vision2Gb = await import("../../ai/vision");
      expect(vision2Gb.MODEL_ID).toBe("Xenova/clip-vit-base-patch32");
      vision2Gb.warmUpVision();
      expect(logSpy).toHaveBeenCalledWith(expect.stringContaining("memory limit 2.0 GB"));

      // 512 MB limit -> "" (disabled)
      readSpy.mockImplementation(((p: fs.PathOrFileDescriptor, ...rest: unknown[]) => {
        if (p === "/sys/fs/cgroup/memory.max") return String(512 * 1024 ** 2);
        return (origRead as (...args: unknown[]) => unknown)(p, ...rest);
      }) as typeof fs.readFileSync);

      vi.resetModules();
      const visionSmall = await import("../../ai/vision");
      expect(visionSmall.MODEL_ID).toBe("");

      // "max" in cgroup v2 + 4 GB in cgroup v1 -> Xenova/clip-vit-large-patch14
      readSpy.mockImplementation(((p: fs.PathOrFileDescriptor, ...rest: unknown[]) => {
        if (p === "/sys/fs/cgroup/memory.max") return "max\n";
        if (p === "/sys/fs/cgroup/memory/memory.limit_in_bytes") return String(4 * 1024 ** 3);
        return (origRead as (...args: unknown[]) => unknown)(p, ...rest);
      }) as typeof fs.readFileSync);

      vi.resetModules();
      const visionLarge = await import("../../ai/vision");
      expect(visionLarge.MODEL_ID).toBe("Xenova/clip-vit-large-patch14");
    });

    it("warms up CLIP, handles missing model in production, pipeline failures, and high/low score classification", async () => {
      process.env.VISION_MODEL = "Xenova/clip-vit-base-patch32";
      process.env.VISION_MODEL_REVISION = "a1b2c3d4";
      const origExists = fs.existsSync.bind(fs);
      const existsSpy = vi.spyOn(fs, "existsSync").mockImplementation((p) => {
        if (String(p).endsWith("onnx")) return false;
        return origExists(p);
      });

      // 1. Production without on-disk model -> rejects and resets classifierPromise
      process.env.NODE_ENV = "production";
      vi.resetModules();
      const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
      vi.spyOn(console, "log").mockImplementation(() => {});

      const vision = await import("../../ai/vision");
      vision.warmUpVision();
      await vi.waitFor(() => {
        expect(warnSpy).toHaveBeenCalledWith(
          "[vision] model not available (run `npm run models`):",
          expect.stringContaining("missing from models/ in production")
        );
      });

      // 2. Non-production downloads model with revision and classifies above & below MIN_OBJECT_SCORE (0.35)
      process.env.NODE_ENV = "test";
      const mockClassify = vi.fn();
      mockFromBlob.mockResolvedValue({ pixels: true });
      mockPipeline.mockResolvedValueOnce(mockClassify);

      const img = await createBlueImage();

      // High score >= 0.35
      mockClassify.mockResolvedValueOnce([
        { label: "a vinyl record", score: 0.84 },
        { label: "a book", score: 0.05 },
      ]);
      const high = await vision.describePhoto(img, "random unhinted text", []);
      expect(mockPipeline).toHaveBeenCalledWith(
        "zero-shot-image-classification",
        "Xenova/clip-vit-base-patch32",
        { dtype: "q8", revision: "a1b2c3d4" }
      );
      expect(high).toEqual({
        objeto: "Disco de vinilo",
        color: "Azul",
        objetoScore: 0.84,
        colorScore: 1,
        objetoFrom: "image",
      });

      // Low score < 0.35 -> objeto "" and objetoFrom ""
      mockClassify.mockResolvedValueOnce([{ label: "a vinyl record", score: 0.18 }]);
      const low = await vision.describePhoto(img, "", []);
      expect(low).toEqual({
        objeto: "",
        color: "Azul",
        objetoScore: 0.18,
        colorScore: 1,
        objetoFrom: "",
      });

      // Empty classification array -> score 0
      mockClassify.mockResolvedValueOnce([]);
      const empty = await vision.describePhoto(img, "", []);
      expect(empty).toMatchObject({ objeto: "", objetoScore: 0, objetoFrom: "" });

      existsSpy.mockRestore();
    });
  });

  describe("ai/security SSRF IP/DNS validation and ssrfSafeFetch", () => {
    it("covers remaining IPv4/IPv6 special ranges, decodeBase64Image, readBodyWithLimit, and safeJsonParse edge cases", async () => {
      const sec = await import("../../ai/security");

      // IPv4 reserved ranges & invalid octets
      expect(sec.isPrivateOrReservedIp("01.2.3.4")).toBe(true);
      expect(sec.isPrivateOrReservedIp("192.0.0.1")).toBe(true);
      expect(sec.isPrivateOrReservedIp("192.0.2.1")).toBe(true);
      expect(sec.isPrivateOrReservedIp("192.88.99.1")).toBe(true);
      expect(sec.isPrivateOrReservedIp("198.18.0.1")).toBe(true);
      expect(sec.isPrivateOrReservedIp("198.51.100.1")).toBe(true);
      expect(sec.isPrivateOrReservedIp("203.0.113.1")).toBe(true);
      expect(sec.isPrivateOrReservedIp("not-an-ip")).toBe(true);

      // IPv6 ranges (zone index, mapped public, NAT64, discard, doc, Teredo, 6to4)
      expect(sec.isPrivateOrReservedIp("fe80::1%lo0")).toBe(true);
      expect(sec.isPrivateOrReservedIp("::ffff:8.8.8.8")).toBe(false);
      expect(sec.isPrivateOrReservedIp("64:ff9b::8.8.8.8")).toBe(false);
      expect(sec.isPrivateOrReservedIp("64:ff9b:1::10.0.0.1")).toBe(true);
      expect(sec.isPrivateOrReservedIp("100::1")).toBe(true);
      expect(sec.isPrivateOrReservedIp("2001:db8::1")).toBe(true);
      expect(sec.isPrivateOrReservedIp("2001:0::1")).toBe(true);
      expect(sec.isPrivateOrReservedIp("2002:7f00:0001::1")).toBe(true);
      expect(sec.isPrivateOrReservedIp("2002:0808:0808::1")).toBe(false);

      // isSafeHttpUrl edge cases
      expect(sec.isSafeHttpUrl("not a url")).toBe(false);
      expect(sec.isSafeHttpUrl("https://8.8.8.8/file.jpg")).toBe(true);
      expect(sec.isSafeHttpUrl("https://intranet-host/file.jpg")).toBe(false);

      // decodeBase64Image data URL prefix & empty decoded bytes
      const b64 = `data:image/png;base64,${Buffer.from("abc").toString("base64")}`;
      expect(sec.decodeBase64Image(b64, 10).toString()).toBe("abc");
      expect(() => sec.decodeBase64Image("====", 10)).toThrow(sec.PayloadTooLargeError);

      // readBodyWithLimit content-length check and null body
      await expect(
        sec.readBodyWithLimit(
          new Response("hello", { headers: { "content-length": "100" } }),
          10
        )
      ).rejects.toThrow(/exceeds size limit/);
      const emptyBuf = await sec.readBodyWithLimit(
        { headers: new Headers(), body: null },
        10
      );
      expect(emptyBuf.byteLength).toBe(0);

      // safeJsonParse array and fallback branches
      expect(sec.safeJsonParse("", { def: 1 })).toEqual({ def: 1 });
      expect(sec.safeJsonParse("```json\nbroken\n```\nprefix [1, 2] suffix", [])).toEqual([1, 2]);
      expect(sec.safeJsonParse("plain text without json", "fb")).toBe("fb");
    });

    it("validates DNS resolution in ssrfSafeDispatcher lookup (public vs private IPs, IP literals, errors)", async () => {
      capturedAgentLookups.length = 0;
      vi.resetModules();
      await import("../../ai/security");
      expect(capturedAgentLookups.length).toBeGreaterThan(0);
      const lookup = capturedAgentLookups[0];

      const runLookup = (host: string, all?: boolean) =>
        new Promise<{ err: Error | null; address: unknown; family: 4 | 6 }>((resolve) => {
          lookup(host, all !== undefined ? { all } : undefined, (err, address, family) => {
            resolve({ err, address, family });
          });
        });

      // 1. Private IP literal blocked (all: false & all: true)
      expect((await runLookup("127.0.0.1", false)).err?.message).toMatch(/Blocked private/);
      expect((await runLookup("10.0.0.1", true)).err?.message).toMatch(/Blocked private/);

      // 2. Public IP literal allowed
      const pubLiteral = await runLookup("8.8.8.8", false);
      expect(pubLiteral).toEqual({ err: null, address: "8.8.8.8", family: 4 });
      const pubLiteralAll = await runLookup("[2606:4700:4700::1111]", true);
      expect(pubLiteralAll).toEqual({
        err: null,
        address: [{ address: "2606:4700:4700::1111", family: 6 }],
        family: 6,
      });

      // 3. DNS returns empty records
      mockDnsLookup.mockResolvedValueOnce([]);
      expect((await runLookup("empty.example.com", false)).err?.message).toMatch(/no records/);

      // 4. DNS resolves to private IP (rebinding attempt) -> blocked
      mockDnsLookup.mockResolvedValueOnce([
        { address: "93.184.216.34", family: 4 },
        { address: "169.254.169.254", family: 4 },
      ]);
      expect((await runLookup("rebind.example.com", true)).err?.message).toMatch(
        /Blocked DNS resolution/
      );

      // 5. DNS resolves to public IP -> allowed
      mockDnsLookup.mockResolvedValueOnce([{ address: "93.184.216.34", family: 4 }]);
      const okDns = await runLookup("example.com", false);
      expect(okDns).toEqual({ err: null, address: "93.184.216.34", family: 4 });

      // 6. DNS throws error
      mockDnsLookup.mockRejectedValueOnce("ENOTFOUND");
      expect((await runLookup("missing.example.com", false)).err?.message).toBe("ENOTFOUND");
    });

    it("enforces redirect safety, maxRedirects, missing Location, and unsafe URLs in ssrfSafeFetch", async () => {
      const { ssrfSafeFetch } = await import("../../ai/security");

      // Invalid / private initial URLs
      await expect(ssrfSafeFetch("not-a-url")).rejects.toThrow("Blocked unsafe URL");
      await expect(ssrfSafeFetch("http://127.0.0.1:8080/secret")).rejects.toThrow(
        "Blocked unsafe URL"
      );

      // Valid redirect followed to 200 OK
      mockUndiciFetch
        .mockResolvedValueOnce(
          new Response("", {
            status: 302,
            headers: { location: "/images/cover.jpg" },
          })
        )
        .mockResolvedValueOnce(new Response("img-bytes", { status: 200 }));

      const ok = await ssrfSafeFetch("https://cdn.example.com/start");
      expect(ok.finalUrl).toBe("https://cdn.example.com/images/cover.jpg");
      expect(ok.response.status).toBe(200);

      // Redirect to non-http / internal target blocked on next hop
      mockUndiciFetch.mockResolvedValueOnce(
        new Response("", {
          status: 301,
          headers: { location: "ftp://evil.example.com/file" },
        })
      );
      await expect(ssrfSafeFetch("https://cdn.example.com/a")).rejects.toThrow(
        "Blocked unsafe URL"
      );

      mockUndiciFetch.mockResolvedValueOnce(
        new Response("", {
          status: 302,
          headers: { location: "http://169.254.169.254/latest/meta-data/" },
        })
      );
      await expect(ssrfSafeFetch("https://cdn.example.com/b")).rejects.toThrow(
        "Blocked unsafe URL"
      );

      // Missing Location header on 302
      mockUndiciFetch.mockResolvedValueOnce(new Response("", { status: 302 }));
      await expect(ssrfSafeFetch("https://cdn.example.com/c")).rejects.toThrow(
        "Too many or invalid redirects"
      );

      // Exceeding maxRedirects
      mockUndiciFetch
        .mockResolvedValueOnce(
          new Response("", { status: 302, headers: { location: "https://cdn.example.com/hop1" } })
        )
        .mockResolvedValueOnce(
          new Response("", { status: 302, headers: { location: "https://cdn.example.com/hop2" } })
        );
      await expect(
        ssrfSafeFetch("https://cdn.example.com/hop0", { maxRedirects: 1 })
      ).rejects.toThrow("Too many or invalid redirects");

      // Negative maxRedirects hits post-loop guard
      await expect(
        ssrfSafeFetch("https://cdn.example.com/hop0", { maxRedirects: -1 })
      ).rejects.toThrow("Redirect limit exceeded");
    });
  });

  describe("createRateLimiter, securityHeadersMiddleware, and sameOriginApiGuard", () => {
    it("rate limits exceeding requests with 429 + Retry-After, expires windows, and evicts at capacity", async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
      const { createRateLimiter } = await import("../../ai/security");

      const limiter = createRateLimiter({ windowMs: 10_000, max: 2 });
      const runIp = (ip?: string) => {
        const ctx = createMockReqRes({ ip });
        let calledNext = false;
        limiter(ctx.req, ctx.res, (() => {
          calledNext = true;
        }) as NextFunction);
        return { ...ctx, calledNext };
      };

      expect(runIp("203.0.114.1").calledNext).toBe(true);
      expect(runIp("203.0.114.1").calledNext).toBe(true);
      const blocked = runIp("203.0.114.1");
      expect(blocked.calledNext).toBe(false);
      expect(blocked.getStatus()).toBe(429);
      expect(blocked.getHeader("retry-after")).toBe("10");

      // Advance past windowMs -> allowed again
      vi.advanceTimersByTime(11_000);
      expect(runIp("203.0.114.1").calledNext).toBe(true);

      // Fill map past MAX_RATE_LIMIT_KEYS (5000) to exercise expired + oldest eviction
      for (let i = 0; i < 5002; i++) {
        expect(runIp(`198.51.100.${i}`).calledNext).toBe(true);
      }
      // Also exercise "unknown" clientIp fallback
      expect(runIp(undefined).calledNext).toBe(true);
    });

    it("sets CSP, Permissions-Policy, X-Content-Type-Options, and conditional HSTS in securityHeadersMiddleware", async () => {
      const { securityHeadersMiddleware } = await import("../../ai/security");

      // 1. Development over HTTP -> no HSTS, dev CSP allows unsafe-inline & ws:
      process.env.NODE_ENV = "development";
      const devHttp = createMockReqRes({ secure: false });
      let nextCalled = false;
      securityHeadersMiddleware(devHttp.req, devHttp.res, () => {
        nextCalled = true;
      });
      expect(nextCalled).toBe(true);
      expect(devHttp.getHeader("x-content-type-options")).toBe("nosniff");
      expect(devHttp.getHeader("x-frame-options")).toBe("DENY");
      expect(devHttp.getHeader("permissions-policy")).toContain("camera=(self)");
      expect(devHttp.getHeader("content-security-policy")).toContain("ws:");
      expect(devHttp.getHeader("strict-transport-security")).toBeUndefined();

      // 2. Production over HTTP -> no HSTS
      process.env.NODE_ENV = "production";
      const prodHttp = createMockReqRes({ secure: false });
      securityHeadersMiddleware(prodHttp.req, prodHttp.res, () => {});
      expect(prodHttp.getHeader("strict-transport-security")).toBeUndefined();

      // 3. Production over HTTPS / Render x-forwarded-proto -> sets HSTS
      const prodHttps = createMockReqRes({
        secure: false,
        headers: { "x-forwarded-proto": "https" },
      });
      securityHeadersMiddleware(prodHttps.req, prodHttps.res, () => {});
      expect(prodHttps.getHeader("strict-transport-security")).toBe(
        "max-age=31536000; includeSubDomains"
      );
    });

    it("covers VITE_PUBLIC_APP_URL, disallowed Origin, and malformed Origin in sameOriginApiGuard", async () => {
      const { sameOriginApiGuard } = await import("../../ai/security");

      process.env.VITE_PUBLIC_APP_URL = "https://app.mrsheets.example";
      const okPublic = createMockReqRes({
        method: "POST",
        headers: {
          host: "internal:3000",
          origin: "https://app.mrsheets.example",
          "content-type": "application/json",
        },
      });
      let passed = false;
      sameOriginApiGuard(okPublic.req, okPublic.res, () => {
        passed = true;
      });
      expect(passed).toBe(true);

      // Invalid VITE_PUBLIC_APP_URL + disallowed origin -> 403
      process.env.VITE_PUBLIC_APP_URL = ":::not-a-url";
      const badOrigin = createMockReqRes({
        method: "GET",
        headers: { host: "localhost:3000", origin: "https://evil.example" },
      });
      sameOriginApiGuard(badOrigin.req, badOrigin.res, () => {});
      expect(badOrigin.getStatus()).toBe(403);

      // Malformed Origin header -> 403
      const malformed = createMockReqRes({
        method: "GET",
        headers: { host: "localhost:3000", origin: "http://[bad" },
      });
      sameOriginApiGuard(malformed.req, malformed.res, () => {});
      expect(malformed.getStatus()).toBe(403);
    });
  });

  describe("apiAuthMiddleware and shouldRequireApiAuth", () => {
    const makeToken = (suffix: string) => `ya29.a0AfH6SMBx_valid_token_${suffix}`;

    it("bypasses auth on local loopback (with or without token) and enforces explicit/production/LAN rules", async () => {
      const { apiAuthMiddleware, shouldRequireApiAuth } = await import("../../ai/security");

      // Explicit API_REQUIRE_AUTH flags
      process.env.API_REQUIRE_AUTH = "false";
      expect(shouldRequireApiAuth(createMockReqRes({ ip: "8.8.8.8" }).req)).toBe(false);
      process.env.API_REQUIRE_AUTH = "true";
      expect(shouldRequireApiAuth(createMockReqRes({ ip: "127.0.0.1" }).req)).toBe(true);
      delete process.env.API_REQUIRE_AUTH;

      // Production non-local-only requires auth even on loopback
      process.env.NODE_ENV = "production";
      expect(shouldRequireApiAuth(createMockReqRes({ ip: "127.0.0.1" }).req)).toBe(true);

      // LAN non-loopback in dev requires auth when AI_LOCAL_ONLY is false
      process.env.NODE_ENV = "development";
      expect(shouldRequireApiAuth(createMockReqRes({ ip: "192.168.1.50" }).req)).toBe(true);

      // Local loopback in dev bypasses without token
      const loopNoTok = createMockReqRes({ ip: "127.0.0.1" });
      let next1 = false;
      await apiAuthMiddleware(loopNoTok.req, loopNoTok.res, () => {
        next1 = true;
      });
      expect(next1).toBe(true);

      // Local loopback in dev with token & no allowlist skips online verification
      const fetchSpy = vi.fn();
      globalThis.fetch = fetchSpy as unknown as typeof fetch;
      const loopWithTok = createMockReqRes({
        ip: "::1",
        headers: { authorization: `Bearer ${makeToken("localbypass")}` },
      });
      let next2 = false;
      await apiAuthMiddleware(loopWithTok.req, loopWithTok.res, () => {
        next2 = true;
      });
      expect(next2).toBe(true);
      expect(fetchSpy).not.toHaveBeenCalled();
    });

    it("returns 503 when auth is required without client ID/allowlist, and 401 when token is missing", async () => {
      const { apiAuthMiddleware } = await import("../../ai/security");
      process.env.API_REQUIRE_AUTH = "true";

      const unconfigured = createMockReqRes({ ip: "203.0.114.5" });
      await apiAuthMiddleware(unconfigured.req, unconfigured.res, () => {});
      expect(unconfigured.getStatus()).toBe(503);

      process.env.GOOGLE_OAUTH_CLIENT_ID = "123456-abc.apps.googleusercontent.com";
      const missingTok = createMockReqRes({ ip: "203.0.114.5" });
      await apiAuthMiddleware(missingTok.req, missingTok.res, () => {});
      expect(missingTok.getStatus()).toBe(401);
    });

    it("verifies tokens via Google tokeninfo: caches valid tokens, rejects expired/wrong-aud/missing-scope/unverified/disallowed-email, and handles fetch failure", async () => {
      const { apiAuthMiddleware } = await import("../../ai/security");
      const clientId = "123456-webapp.apps.googleusercontent.com";
      process.env.API_REQUIRE_AUTH = "true";
      process.env.GOOGLE_OAUTH_CLIENT_ID = clientId;

      const callWithToken = async (token: string) => {
        const ctx = createMockReqRes({
          ip: "203.0.114.9",
          headers: { authorization: `Bearer ${token}` },
        });
        let passed = false;
        await apiAuthMiddleware(ctx.req, ctx.res, () => {
          passed = true;
        });
        return { status: ctx.getStatus(), passed };
      };

      // 1. tokeninfo HTTP 400 -> 401
      globalThis.fetch = vi.fn().mockResolvedValueOnce(
        new Response("invalid_token", { status: 400 })
      ) as unknown as typeof fetch;
      expect(await callWithToken(makeToken("http400"))).toEqual({ status: 401, passed: false });

      // 2. expires_in <= 0 -> 401
      globalThis.fetch = vi.fn().mockResolvedValueOnce(
        new Response(JSON.stringify({ expires_in: "0" }), { status: 200 })
      ) as unknown as typeof fetch;
      expect(await callWithToken(makeToken("expired0"))).toEqual({ status: 401, passed: false });

      // 3. Wrong OAuth audience -> 401
      globalThis.fetch = vi.fn().mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            expires_in: "3600",
            aud: "999999-other.apps.googleusercontent.com",
            scope: "https://www.googleapis.com/auth/spreadsheets",
          }),
          { status: 200 }
        )
      ) as unknown as typeof fetch;
      expect(await callWithToken(makeToken("wrongaud"))).toEqual({ status: 401, passed: false });

      // 4. Missing required scope -> 403
      globalThis.fetch = vi.fn().mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            expires_in: "3600",
            aud: clientId,
            scope: "openid email",
          }),
          { status: 200 }
        )
      ) as unknown as typeof fetch;
      expect(await callWithToken(makeToken("badscope"))).toEqual({ status: 403, passed: false });

      // 5. Unverified email -> 403
      globalThis.fetch = vi.fn().mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            expires_in: "3600",
            aud: clientId,
            scope: "https://www.googleapis.com/auth/spreadsheets",
            email: "alice@example.com",
            email_verified: "false",
          }),
          { status: 200 }
        )
      ) as unknown as typeof fetch;
      expect(await callWithToken(makeToken("unverified"))).toEqual({ status: 403, passed: false });

      // 6. Valid token + ALLOWED_EMAILS check (403 for non-listed, 200 + cache hit for listed)
      const cachedTok = makeToken("cached_alice_ok");
      const fetchMock = vi.fn().mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            expires_in: "3600",
            aud: clientId,
            scope: "https://www.googleapis.com/auth/drive.file",
            email: "Alice@Example.com",
            email_verified: "true",
          }),
          { status: 200 }
        )
      );
      globalThis.fetch = fetchMock as unknown as typeof fetch;

      process.env.ALLOWED_EMAILS = "bob@example.com";
      expect(await callWithToken(cachedTok)).toEqual({ status: 403, passed: false });
      expect(fetchMock).toHaveBeenCalledTimes(1);

      // Second call uses cached verification and passes when alice is added to ALLOWED_EMAILS
      process.env.ALLOWED_EMAILS = "alice@example.com, bob@example.com";
      expect(await callWithToken(cachedTok)).toEqual({ status: 200, passed: true });
      expect(fetchMock).toHaveBeenCalledTimes(1);

      // 7. Token without email when ALLOWED_EMAILS is set -> 403
      globalThis.fetch = vi.fn().mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            expires_in: "3600",
            aud: clientId,
            scope: "https://www.googleapis.com/auth/spreadsheets",
          }),
          { status: 200 }
        )
      ) as unknown as typeof fetch;
      expect(await callWithToken(makeToken("noemail"))).toEqual({ status: 403, passed: false });

      // 8. Network throw during tokeninfo -> 503
      globalThis.fetch = vi.fn().mockRejectedValueOnce(new Error("DNS failure")) as unknown as typeof fetch;
      expect(await callWithToken(makeToken("netfail"))).toEqual({ status: 503, passed: false });
    });
  });
});
