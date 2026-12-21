import { createHash } from "node:crypto";
import dns from "node:dns/promises";
import net from "node:net";
import type { NextFunction, Request, Response } from "express";
import { Agent, fetch as undiciFetch, type Response as UndiciResponse } from "undici";
import { L } from "./lang";
import { isLocalOnly } from "./providers";

// ---------------------------------------------------------------------------
// IP & URL validation (SSRF protection)
// ---------------------------------------------------------------------------

function parseIpv4Octets(ip: string): [number, number, number, number] | null {
  if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(ip)) return null;
  const parts = ip.split(".");
  if (parts.some((p) => p.length > 1 && p.startsWith("0"))) return null;
  const nums = parts.map(Number);
  if (nums.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null;
  return nums as [number, number, number, number];
}

function isPrivateOrReservedIpv4(octets: [number, number, number, number]): boolean {
  const [a, b, c] = octets;
  if (a === 0) return true; // 0.0.0.0/8 ("this" network)
  if (a === 10) return true; // 10.0.0.0/8 (RFC 1918)
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 (CGNAT)
  if (a === 127) return true; // 127.0.0.0/8 (Loopback)
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 (Link-local / Cloud metadata)
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 (RFC 1918 / Docker)
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return true; // 192.0.0.0/24, TEST-NET-1
  if (a === 192 && b === 88 && c === 99) return true; // 6to4 relay anycast
  if (a === 192 && b === 168) return true; // 192.168.0.0/16 (RFC 1918)
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15 (Benchmarking)
  if (a === 198 && b === 51 && c === 100) return true; // TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return true; // TEST-NET-3
  if (a >= 224) return true; // 224.0.0.0/4 Multicast + 240.0.0.0/4 Reserved/Broadcast
  return false;
}

function expandIpv6(raw: string): number[] | null {
  const zoneIdx = raw.indexOf("%");
  const clean = (zoneIdx >= 0 ? raw.slice(0, zoneIdx) : raw).toLowerCase();
  if (net.isIPv6(clean) === false) return null;

  let working = clean;
  // Convert trailing dotted-quad IPv4 (e.g. ::ffff:127.0.0.1) into two 16-bit hex groups.
  const lastColon = working.lastIndexOf(":");
  if (lastColon >= 0 && working.slice(lastColon + 1).includes(".")) {
    const v4 = parseIpv4Octets(working.slice(lastColon + 1));
    if (!v4) return null;
    const hi = ((v4[0] << 8) | v4[1]).toString(16);
    const lo = ((v4[2] << 8) | v4[3]).toString(16);
    working = `${working.slice(0, lastColon)}:${hi}:${lo}`;
  }

  const halves = working.split("::");
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(":") : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  const missing = 8 - (left.length + right.length);
  if (halves.length === 1 && missing !== 0) return null;
  if (halves.length === 2 && missing < 1) return null;

  const full = [...left, ...Array<string>(halves.length === 2 ? missing : 0).fill("0"), ...right];
  if (full.length !== 8) return null;
  const groups = full.map((g) => parseInt(g, 16));
  if (groups.some((n) => !Number.isInteger(n) || n < 0 || n > 0xffff)) return null;
  return groups;
}

/** True when an IPv4 or IPv6 literal is loopback, private, link-local, multicast or reserved. */
export function isPrivateOrReservedIp(ip: string): boolean {
  const trimmed = ip.trim().replace(/^\[|\]$/g, "");
  const version = net.isIP(trimmed);
  if (version === 4) {
    const octets = parseIpv4Octets(trimmed);
    return !octets || isPrivateOrReservedIpv4(octets);
  }
  if (version === 6) {
    const g = expandIpv6(trimmed);
    if (!g) return true;
    const allZeroPrefix = g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0;
    // ::/128 unspecified or ::1/128 loopback
    if (allZeroPrefix && g[5] === 0 && g[6] === 0 && (g[7] === 0 || g[7] === 1)) return true;
    // IPv4-mapped (::ffff:0:0/96) or IPv4-compatible (::/96)
    if (allZeroPrefix && (g[5] === 0xffff || g[5] === 0)) {
      const v4: [number, number, number, number] = [
        (g[6] >> 8) & 0xff,
        g[6] & 0xff,
        (g[7] >> 8) & 0xff,
        g[7] & 0xff,
      ];
      return isPrivateOrReservedIpv4(v4);
    }
    // Well-Known NAT64 (64:ff9b::/96) and local NAT64 (64:ff9b:1::/48)
    if (g[0] === 0x0064 && g[1] === 0xff9b && (g[2] === 0 || g[2] === 1)) {
      const v4: [number, number, number, number] = [
        (g[6] >> 8) & 0xff,
        g[6] & 0xff,
        (g[7] >> 8) & 0xff,
        g[7] & 0xff,
      ];
      return isPrivateOrReservedIpv4(v4);
    }
    if (g[0] === 0x0100 && g[1] === 0 && g[2] === 0 && g[3] === 0) return true; // 100::/64 Discard
    if (g[0] === 0x2001 && g[1] === 0x0db8) return true; // 2001:db8::/32 Documentation
    if (g[0] === 0x2001 && g[1] === 0x0000) return true; // Teredo
    if (g[0] === 0x2002) {
      // 6to4 embeds IPv4 in groups 1..2
      const v4: [number, number, number, number] = [
        (g[1] >> 8) & 0xff,
        g[1] & 0xff,
        (g[2] >> 8) & 0xff,
        g[2] & 0xff,
      ];
      if (isPrivateOrReservedIpv4(v4)) return true;
    }
    if ((g[0] & 0xfe00) === 0xfc00) return true; // fc00::/7 Unique Local (ULA)
    if ((g[0] & 0xffc0) === 0xfe80) return true; // fe80::/10 Link-local
    if ((g[0] & 0xff00) === 0xff00) return true; // ff00::/8 Multicast
    return false;
  }
  return true;
}

const BLOCKED_HOST_SUFFIXES = [
  ".localhost",
  ".local",
  ".internal",
  ".home.arpa",
  ".lan",
  ".intranet",
  ".corp",
  ".svc",
  ".cluster.local",
];

/** Synchronous URL syntax and hostname check before any network or DNS work. */
export function isSafeHttpUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return false;
    if (parsed.username || parsed.password) return false;

    const rawHost = parsed.hostname.toLowerCase().replace(/\.$/, "");
    if (!rawHost) return false;
    if (
      rawHost === "localhost" ||
      rawHost === "metadata" ||
      BLOCKED_HOST_SUFFIXES.some((suffix) => rawHost.endsWith(suffix))
    ) {
      return false;
    }

    const bareHost = rawHost.replace(/^\[|\]$/g, "");
    if (net.isIP(bareHost)) {
      return !isPrivateOrReservedIp(bareHost);
    }

    // Reject single-integer, hex or octal IPv4 representations (e.g. 2130706433, 0x7f000001, 0177.0.0.1).
    if (/^(0x[0-9a-f]+|\d+)(\.(0x[0-9a-f]+|\d+)){0,3}$/i.test(bareHost)) {
      return false;
    }

    return bareHost.includes(".");
  } catch {
    return false;
  }
}

// Custom Undici dispatcher that validates every DNS-resolved IP right at connect time
// so DNS rebinding cannot pivot to loopback, RFC1918, Docker host or cloud metadata.
const ssrfSafeDispatcher = new Agent({
  connect: {
    lookup(hostname, options, callback) {
      const wantAll = Boolean((options as { all?: boolean } | undefined)?.all);
      const replySuccess = (records: Array<{ address: string; family: number }>) => {
        const first = records[0];
        if (wantAll) {
          callback(null, records as never, first.family as 4 | 6);
        } else {
          callback(null, first.address as never, first.family as 4 | 6);
        }
      };
      const replyError = (err: Error) => {
        if (wantAll) callback(err, [] as never, 4);
        else callback(err, "" as never, 4);
      };

      const clean = hostname.replace(/^\[|\]$/g, "");
      if (net.isIP(clean)) {
        if (isPrivateOrReservedIp(clean)) {
          replyError(new Error(`Blocked private or reserved IP: ${clean}`));
          return;
        }
        const family = net.isIP(clean) as 4 | 6;
        replySuccess([{ address: clean, family }]);
        return;
      }
      dns
        .lookup(hostname, { all: true, verbatim: true })
        .then((records) => {
          if (!records || records.length === 0) {
            replyError(new Error(`DNS lookup returned no records for ${hostname}`));
            return;
          }
          for (const rec of records) {
            if (isPrivateOrReservedIp(rec.address)) {
              replyError(new Error(`Blocked DNS resolution to non-public IP for ${hostname}`));
              return;
            }
          }
          replySuccess(records);
        })
        .catch((err: unknown) => {
          replyError(err instanceof Error ? err : new Error(String(err)));
        });
    },
  },
});

export interface SafeFetchOptions {
  headers?: Record<string, string>;
  timeoutMs?: number;
  maxRedirects?: number;
}

/**
 * Fetches an external HTTP(S) URL while blocking private/reserved IPs,
 * DNS rebinding, and unsafe redirects.
 */
export async function ssrfSafeFetch(
  initialUrl: string,
  options: SafeFetchOptions = {}
): Promise<{ response: UndiciResponse; finalUrl: string }> {
  const maxRedirects = options.maxRedirects ?? 3;
  const timeoutMs = options.timeoutMs ?? 7000;
  let currentUrl = initialUrl;

  for (let hop = 0; hop <= maxRedirects; hop++) {
    if (!isSafeHttpUrl(currentUrl)) {
      throw new Error("Blocked unsafe URL");
    }
    const res = await undiciFetch(currentUrl, {
      dispatcher: ssrfSafeDispatcher,
      method: "GET",
      redirect: "manual",
      headers: options.headers,
      signal: AbortSignal.timeout(timeoutMs),
    });

    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get("location");
      // Drain redirect body if any
      await res.body?.cancel().catch(() => {});
      if (!location || hop === maxRedirects) {
        throw new Error("Too many or invalid redirects");
      }
      currentUrl = new URL(location, currentUrl).toString();
      continue;
    }

    return { response: res, finalUrl: currentUrl };
  }

  throw new Error("Redirect limit exceeded");
}

/** Reads a response body up to maxBytes, aborting immediately if exceeded. */
export async function readBodyWithLimit(
  res: {
    headers: { get(name: string): string | null };
    body: {
      cancel(): Promise<void>;
      getReader(): {
        read(): Promise<{ done: boolean; value?: Uint8Array }>;
        cancel(): Promise<void>;
        releaseLock(): void;
      };
    } | null;
  },
  maxBytes: number
): Promise<Buffer> {
  const contentLength = Number(res.headers.get("content-length"));
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    await res.body?.cancel().catch(() => {});
    throw new Error(`Response exceeds size limit (${maxBytes} bytes)`);
  }
  if (!res.body) return Buffer.alloc(0);

  const chunks: Buffer[] = [];
  let total = 0;
  const reader = res.body.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel().catch(() => {});
          throw new Error(`Response stream exceeded ${maxBytes} bytes`);
        }
        chunks.push(Buffer.from(value));
      }
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks, total);
}

/** Decodes a base64 image payload while enforcing a maximum byte size. */
export function decodeBase64Image(imageBase64: string, maxBytes = 10 * 1024 * 1024): Buffer {
  const stripped = imageBase64.replace(/^data:[^;]+;base64,/i, "").trim();
  // 4 base64 chars encode 3 bytes; reject oversized strings before allocating Buffer.
  if (!stripped || Math.floor((stripped.length * 3) / 4) > maxBytes) {
    throw new PayloadTooLargeError(
      L(
        "La imagen es demasiado grande (máximo 10 MB).",
        "The image is too large (10 MB maximum)."
      )
    );
  }
  const buf = Buffer.from(stripped, "base64");
  if (buf.byteLength === 0 || buf.byteLength > maxBytes) {
    throw new PayloadTooLargeError(
      L(
        "La imagen no es válida o supera el tamaño permitido.",
        "The image is invalid or exceeds the allowed size."
      )
    );
  }
  return buf;
}

export class PayloadTooLargeError extends Error {
  status = 413;
}

const FORBIDDEN_OBJECT_KEYS = new Set(["__proto__", "constructor", "prototype"]);

/** True for property names that could collide with or mutate Object.prototype. */
export function isForbiddenObjectKey(key: string): boolean {
  return FORBIDDEN_OBJECT_KEYS.has(String(key ?? "").trim());
}

/**
 * Linear-time extraction of og:image and twitter:image URLs from HTML <head>
 * (immune to quadratic regex backtracking on unclosed or malformed <meta> tags).
 */
export function extractOgImageFromHtml(html: string, baseUrl: string): string[] {
  const headEnd = html.search(/<\/head\b/i);
  const slice = html.slice(0, headEnd >= 0 ? Math.min(headEnd, 131_072) : 131_072);
  const candidates: string[] = [];
  const metaTagRe = /<meta\b[^>]{1,1024}>/gi;
  const attrRe = /\b(property|name|content)\s*=\s*(?:"([^"]{0,1000})"|'([^']{0,1000})')/gi;

  let tagMatch: RegExpExecArray | null;
  while ((tagMatch = metaTagRe.exec(slice)) !== null) {
    const tag = tagMatch[0];
    let key = "";
    let content = "";
    attrRe.lastIndex = 0;
    let attrMatch: RegExpExecArray | null;
    while ((attrMatch = attrRe.exec(tag)) !== null) {
      const attrName = attrMatch[1].toLowerCase();
      const attrVal = (attrMatch[2] ?? attrMatch[3] ?? "").trim();
      if (attrName === "property" || attrName === "name") {
        key = attrVal.toLowerCase();
      } else if (attrName === "content") {
        content = attrVal;
      }
    }
    if ((key === "og:image" || key === "twitter:image") && content) {
      try {
        const resolved = new URL(content, baseUrl).toString();
        if (!candidates.includes(resolved)) {
          candidates.push(resolved);
        }
      } catch {
        // Ignore invalid URL
      }
    }
  }
  return candidates;
}

/** Linear-time JSON parser fallback without catastrophic regex backtracking. */
export function safeJsonParse<T>(raw: string | undefined, fallback: T): T {
  const trimmed = (raw || "").trim();
  if (!trimmed) return fallback;
  try {
    return JSON.parse(trimmed) as T;
  } catch {
    const fenceOpen = trimmed.indexOf("```");
    if (fenceOpen >= 0) {
      const lineEnd = trimmed.indexOf("\n", fenceOpen + 3);
      const fenceClose = lineEnd >= 0 ? trimmed.indexOf("```", lineEnd + 1) : -1;
      if (fenceClose > lineEnd) {
        try {
          return JSON.parse(trimmed.slice(lineEnd + 1, fenceClose).trim()) as T;
        } catch {
          // try bracket bounds below
        }
      }
    }
    const objStart = trimmed.indexOf("{");
    const objEnd = trimmed.lastIndexOf("}");
    const arrStart = trimmed.indexOf("[");
    const arrEnd = trimmed.lastIndexOf("]");
    const useObj =
      objStart >= 0 && objEnd > objStart && (arrStart < 0 || objStart < arrStart);
    const slice = useObj
      ? trimmed.slice(objStart, objEnd + 1)
      : arrStart >= 0 && arrEnd > arrStart
      ? trimmed.slice(arrStart, arrEnd + 1)
      : "";
    if (slice) {
      try {
        return JSON.parse(slice) as T;
      } catch {
        return fallback;
      }
    }
    return fallback;
  }
}

// ---------------------------------------------------------------------------
// Concurrency & Rate limiting
// ---------------------------------------------------------------------------

export function createConcurrencyLimiter(maxConcurrent: number, maxQueue: number) {
  let active = 0;
  const queue: Array<{ resolve: () => void; reject: (err: Error) => void }> = [];

  return async function runLimited<T>(fn: () => Promise<T>): Promise<T> {
    if (active >= maxConcurrent) {
      if (queue.length >= maxQueue) {
        const err = new Error(
          L(
            "El servidor está procesando demasiadas fotos a la vez. Inténtalo en unos segundos.",
            "The server is processing too many photos at once. Try again in a few seconds."
          )
        ) as Error & { status?: number };
        err.status = 429;
        throw err;
      }
      await new Promise<void>((resolve, reject) => queue.push({ resolve, reject }));
    }
    active++;
    try {
      return await fn();
    } finally {
      active--;
      const next = queue.shift();
      next?.resolve();
    }
  };
}

export function clientIp(req: Request): string {
  // Relies on Express's `req.ip`, which only parses X-Forwarded-For from the right
  // when `app.set("trust proxy", hops)` is explicitly configured on the server.
  return req.ip || req.socket.remoteAddress || "unknown";
}

export function isLoopbackRequest(req: Request): boolean {
  if (req.header("x-forwarded-for") || req.header("x-real-ip")) return false;
  const addr = (req.socket.remoteAddress || "").trim();
  return addr === "127.0.0.1" || addr === "::1" || addr === "::ffff:127.0.0.1";
}

const MAX_RATE_LIMIT_KEYS = 5000;

export function createRateLimiter(options: { windowMs: number; max: number }) {
  const hits = new Map<string, { count: number; resetAt: number }>();

  return (req: Request, res: Response, next: NextFunction): void => {
    const now = Date.now();
    const key = clientIp(req);
    const existing = hits.get(key);
    if (!existing || existing.resetAt <= now) {
      if (!existing && hits.size >= MAX_RATE_LIMIT_KEYS) {
        for (const [k, v] of hits) {
          if (v.resetAt <= now) hits.delete(k);
        }
        if (hits.size >= MAX_RATE_LIMIT_KEYS) {
          const oldestKey = hits.keys().next().value;
          if (oldestKey !== undefined) hits.delete(oldestKey);
        }
      }
      hits.set(key, { count: 1, resetAt: now + options.windowMs });
      next();
      return;
    }
    existing.count += 1;
    if (existing.count > options.max) {
      const retrySec = Math.max(1, Math.ceil((existing.resetAt - now) / 1000));
      res.set("Retry-After", String(retrySec));
      res.status(429).json({
        error: L(
          "Demasiadas peticiones seguidas. Espera unos segundos e inténtalo de nuevo.",
          "Too many requests in a row. Wait a few seconds and try again."
        ),
      });
      return;
    }
    next();
  };
}

// ---------------------------------------------------------------------------
// HTTP Security Headers & Cross-Origin API protection
// ---------------------------------------------------------------------------

export function buildCspHeader(isProd: boolean): string {
  const scriptSrc = isProd
    ? "script-src 'self' 'wasm-unsafe-eval' https://accounts.google.com https://apis.google.com"
    : "script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval' https://accounts.google.com https://apis.google.com";
  const connectSrc = [
    "connect-src 'self'",
    "https://*.googleapis.com",
    "https://accounts.google.com",
    "https://*.firebaseio.com",
    "https://*.firebaseapp.com",
    "https://huggingface.co",
    "https://*.hf.co",
    "https://*.huggingface.co",
    ...(isProd ? [] : ["ws:", "wss:"]),
  ].join(" ");

  return [
    "default-src 'self'",
    scriptSrc,
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com https://accounts.google.com",
    "font-src 'self' https://fonts.gstatic.com data:",
    "img-src 'self' data: blob: https:",
    connectSrc,
    "worker-src 'self' blob:",
    "frame-src https://accounts.google.com https://*.firebaseapp.com",
    "frame-ancestors 'none'",
    "base-uri 'self'",
    "object-src 'none'",
    "form-action 'self'",
  ].join("; ");
}

export function securityHeadersMiddleware(
  req: Request,
  res: Response,
  next: NextFunction
): void {
  const isProd = process.env.NODE_ENV === "production";
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  res.setHeader(
    "Permissions-Policy",
    "camera=(self), microphone=(), geolocation=(), payment=(), usb=()"
  );
  // Allow Google Sign-In / Firebase Auth popup windows to communicate back.
  res.setHeader("Cross-Origin-Opener-Policy", "same-origin-allow-popups");
  res.setHeader("Content-Security-Policy", buildCspHeader(isProd));

  const isHttps = req.secure || req.header("x-forwarded-proto") === "https";
  if (isProd && isHttps) {
    res.setHeader("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
  }
  next();
}

/** Blocks cross-origin browser requests to /api/* (protects localhost and authenticated sessions). */
export function sameOriginApiGuard(req: Request, res: Response, next: NextFunction): void {
  const secFetchSite = (req.header("sec-fetch-site") || "").trim().toLowerCase();
  if (secFetchSite === "cross-site") {
    res.status(403).json({
      error: L(
        "Petición entre sitios (cross-site) no permitida.",
        "Cross-site request is not allowed."
      ),
    });
    return;
  }

  if (["POST", "PUT", "PATCH", "DELETE"].includes(req.method.toUpperCase())) {
    const ctype = (req.header("content-type") || "").toLowerCase();
    if (!ctype.startsWith("application/json")) {
      res.status(415).json({
        error: L(
          "El contenido de la petición debe ser application/json.",
          "Request content-type must be application/json."
        ),
      });
      return;
    }
  }

  const origin = req.header("origin");
  if (!origin) {
    next();
    return;
  }
  try {
    const originHost = new URL(origin).host.toLowerCase();
    const reqHost = (req.header("host") || "").toLowerCase();
    const configuredPublic = process.env.VITE_PUBLIC_APP_URL?.trim();
    const allowedHosts = new Set<string>();
    if (reqHost) allowedHosts.add(reqHost);
    if (configuredPublic) {
      try {
        allowedHosts.add(new URL(configuredPublic).host.toLowerCase());
      } catch {
        // ignore invalid VITE_PUBLIC_APP_URL
      }
    }
    if (!allowedHosts.has(originHost)) {
      res.status(403).json({
        error: L(
          "Origen de petición no permitido.",
          "Request origin is not allowed."
        ),
      });
      return;
    }
    next();
  } catch {
    res.status(403).json({
      error: L("Origen de petición inválido.", "Invalid request origin."),
    });
  }
}

// ---------------------------------------------------------------------------
// API Authentication (Google OAuth access token + optional ALLOWED_EMAILS)
// ---------------------------------------------------------------------------

interface VerifiedSession {
  email: string;
  expiresAt: number;
}

const tokenCache = new Map<string, VerifiedSession>();
const TOKEN_CACHE_TTL_MS = 5 * 60_000;

function expectedOAuthClientId(): string | null {
  return process.env.GOOGLE_OAUTH_CLIENT_ID?.trim() || null;
}

export function parseAllowedEmails(raw = process.env.ALLOWED_EMAILS): Set<string> {
  return new Set(
    String(raw ?? "")
      .split(",")
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean)
  );
}

export function shouldRequireApiAuth(req: Request): boolean {
  const explicit = process.env.API_REQUIRE_AUTH?.trim().toLowerCase();
  if (explicit && ["true", "1", "yes", "on"].includes(explicit)) return true;
  if (explicit && ["false", "0", "no", "off"].includes(explicit)) return false;

  if (parseAllowedEmails().size > 0) return true;

  // Requests arriving from a public IP or through a reverse proxy always require auth,
  // even if AI_LOCAL_ONLY=true is enabled on a remote server.
  const ip = clientIp(req).trim().replace(/^\[|\]$/g, "");
  const fromProxy = Boolean(req.header("x-forwarded-for") || req.header("x-real-ip"));
  const isPrivateClient = Boolean(net.isIP(ip)) && isPrivateOrReservedIp(ip);
  if (fromProxy || !isPrivateClient) return true;

  // Hosted / cloud deployments with server keys require authentication.
  if (process.env.NODE_ENV === "production" && !isLocalOnly()) return true;
  // Non-loopback LAN requests require authentication unless running local-only Docker on host.
  if (!isLoopbackRequest(req) && !isLocalOnly()) return true;
  return false;
}

export function extractRequestToken(req: Request): string {
  const auth = req.header("authorization") || "";
  const m = auth.match(/^Bearer\s+([\w.\-~+/=]{20,4096})$/i);
  if (m) return m[1];
  const xToken = (req.header("x-google-token") || "").trim();
  if (/^[\w.\-~+/=]{20,4096}$/.test(xToken)) return xToken;
  return "";
}

export function verifyOAuthAudience(
  expectedClientId: string,
  info: { aud?: string; azp?: string }
): boolean {
  const cleanExpected = expectedClientId.trim();
  const candidates = [info.aud?.trim(), info.azp?.trim()].filter((v): v is string => Boolean(v));
  if (candidates.length === 0) return false;

  const projectMatch = cleanExpected.match(/^(\d+)-[a-z0-9_-]+\.apps\.googleusercontent\.com$/i);
  const sameProjectPattern = projectMatch
    ? new RegExp(`^${projectMatch[1]}-[a-z0-9_-]+\\.apps\\.googleusercontent\\.com$`, "i")
    : null;

  return candidates.every(
    (id) =>
      id.toLowerCase() === cleanExpected.toLowerCase() ||
      (sameProjectPattern !== null && sameProjectPattern.test(id))
  );
}

const MAX_TOKEN_CACHE_ENTRIES = 500;
const MAX_TOKENINFO_BYTES = 64 * 1024;

export function hasRequiredGoogleScope(scope: string | undefined): boolean {
  return (
    typeof scope === "string" &&
    /googleapis\.com\/auth\/(spreadsheets|drive|generative-language)/.test(scope)
  );
}

async function verifyGoogleAccessToken(
  token: string,
  expectedClient: string | null
): Promise<{ ok: true; email: string } | { ok: false; status: number; message: string }> {
  const key = createHash("sha256").update(`${expectedClient || ""}:${token}`).digest("hex");
  const now = Date.now();
  const cached = tokenCache.get(key);
  if (cached && cached.expiresAt > now) {
    return { ok: true, email: cached.email };
  }

  try {
    const res = await fetch("https://www.googleapis.com/oauth2/v3/tokeninfo", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ access_token: token }).toString(),
      signal: AbortSignal.timeout(6000),
    });
    if (!res.ok) {
      await res.body?.cancel().catch(() => {});
      return {
        ok: false,
        status: 401,
        message: L(
          "Tu sesión de Google no es válida o ha caducado. Vuelve a iniciar sesión.",
          "Your Google session is invalid or has expired. Sign in again."
        ),
      };
    }
    const rawBuf = await readBodyWithLimit(res, MAX_TOKENINFO_BYTES);
    const info = JSON.parse(rawBuf.toString("utf8")) as {
      aud?: string;
      azp?: string;
      scope?: string;
      email?: string;
      email_verified?: string | boolean;
      expires_in?: string | number;
    };

    const expiresIn = Number(info.expires_in);
    if (!Number.isFinite(expiresIn) || expiresIn <= 0) {
      return {
        ok: false,
        status: 401,
        message: L(
          "Tu sesión de Google ha caducado. Vuelve a iniciar sesión.",
          "Your Google session has expired. Sign in again."
        ),
      };
    }

    if (expectedClient && !verifyOAuthAudience(expectedClient, info)) {
      return {
        ok: false,
        status: 401,
        message: L(
          "El token de acceso no pertenece a esta aplicación.",
          "The access token does not belong to this application."
        ),
      };
    }

    if (!hasRequiredGoogleScope(info.scope)) {
      return {
        ok: false,
        status: 403,
        message: L(
          "El token de Google no incluye los permisos de esta aplicación.",
          "The Google token does not include this application's permissions."
        ),
      };
    }

    const email = (info.email || "").trim().toLowerCase();
    const verified = info.email_verified === true || info.email_verified === "true";
    if (email && !verified) {
      return {
        ok: false,
        status: 403,
        message: L(
          "La cuenta de Google debe tener un correo verificado.",
          "The Google account must have a verified email address."
        ),
      };
    }

    if (tokenCache.size >= MAX_TOKEN_CACHE_ENTRIES) {
      for (const [k, v] of tokenCache) {
        if (v.expiresAt <= now) tokenCache.delete(k);
      }
      if (tokenCache.size >= MAX_TOKEN_CACHE_ENTRIES) {
        const oldestKey = tokenCache.keys().next().value;
        if (oldestKey !== undefined) tokenCache.delete(oldestKey);
      }
    }

    const ttlSec = Math.min(300, expiresIn);
    tokenCache.set(key, {
      email,
      expiresAt: now + Math.min(TOKEN_CACHE_TTL_MS, ttlSec * 1000),
    });
    return { ok: true, email };
  } catch {
    return {
      ok: false,
      status: 503,
      message: L(
        "No se pudo verificar la sesión con Google en este momento.",
        "Couldn't verify the Google session right now."
      ),
    };
  }
}

export async function apiAuthMiddleware(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  const token = extractRequestToken(req);
  const requireAuth = shouldRequireApiAuth(req);
  const allowed = parseAllowedEmails();
  const expectedClient = expectedOAuthClientId();

  if (requireAuth && !expectedClient && allowed.size === 0) {
    res.status(503).json({
      error: L(
        "El servidor requiere configurar GOOGLE_OAUTH_CLIENT_ID o ALLOWED_EMAILS en el entorno.",
        "The server requires GOOGLE_OAUTH_CLIENT_ID or ALLOWED_EMAILS to be set in the environment."
      ),
    });
    return;
  }

  if (!token) {
    if (!requireAuth) {
      next();
      return;
    }
    res.status(401).json({
      error: L(
        "Inicia sesión con tu cuenta de Google para usar esta función.",
        "Sign in with your Google account to use this feature."
      ),
    });
    return;
  }

  // Only verify online when required or when an allowlist is configured.
  if (!requireAuth && allowed.size === 0) {
    next();
    return;
  }

  const verified = await verifyGoogleAccessToken(token, expectedClient);
  if (!verified.ok) {
    res.status(verified.status).json({ error: verified.message });
    return;
  }

  if (allowed.size > 0 && (!verified.email || !allowed.has(verified.email))) {
    res.status(403).json({
      error: L(
        "Tu cuenta de Google no está autorizada en este servidor.",
        "Your Google account is not authorized on this server."
      ),
    });
    return;
  }

  next();
}
