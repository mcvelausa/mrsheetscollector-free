import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const {
  mockGeminiCreate,
  mockGeminiCtor,
  mockAnthropicStream,
  mockAnthropicCtor,
  mockSetCredentials,
  mockUndiciFetch,
} = vi.hoisted(() => ({
  mockGeminiCreate: vi.fn(),
  mockGeminiCtor: vi.fn(),
  mockAnthropicStream: vi.fn(),
  mockAnthropicCtor: vi.fn(),
  mockSetCredentials: vi.fn(),
  mockUndiciFetch: vi.fn(),
}));

vi.mock("@google/genai", () => {
  class MockGoogleGenAI {
    interactions = { create: mockGeminiCreate };
    constructor(opts: unknown) {
      mockGeminiCtor(opts);
    }
  }
  return { GoogleGenAI: MockGoogleGenAI };
});

vi.mock("@anthropic-ai/sdk", () => {
  class MockAnthropic {
    beta = {
      messages: {
        stream: mockAnthropicStream,
      },
    };
    constructor(opts?: unknown) {
      mockAnthropicCtor(opts);
    }
  }
  return { default: MockAnthropic };
});

vi.mock("google-auth-library", () => {
  class MockOAuth2Client {
    setCredentials(creds: unknown) {
      mockSetCredentials(creds);
    }
  }
  return { OAuth2Client: MockOAuth2Client };
});

vi.mock("undici", () => {
  class MockAgent {
    opts: unknown;
    constructor(opts?: unknown) {
      this.opts = opts;
    }
  }
  return {
    Agent: MockAgent,
    fetch: mockUndiciFetch,
  };
});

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

async function loadProviders() {
  return import("../../ai/providers");
}

describe("ai/providers deep unit tests", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    restoreEnv();
    delete process.env.AI_LOCAL_ONLY;
    delete process.env.AI_PROVIDER;
    delete process.env.AI_PROVIDER_ASK;
    delete process.env.GEMINI_API_KEY;
    delete process.env.ANTHROPIC_API_KEY;
    delete process.env.GEMINI_MODEL;
    delete process.env.CLAUDE_MODEL;
    delete process.env.GEMMA_MODEL;
    delete process.env.OLLAMA_BASE_URL;
    delete process.env.LOCAL_AI_URL;
    delete process.env.LOCAL_AI_MODEL;
    process.env.NODE_ENV = "test";
  });

  afterEach(() => {
    globalThis.fetch = ORIGINAL_FETCH;
    restoreEnv();
    vi.restoreAllMocks();
  });

  describe("provider resolution, flags, and configuration helpers", () => {
    it("validates provider IDs, AI_LOCAL_ONLY, defaultProvider, shouldAskProvider, and resolveProvider", async () => {
      const p = await loadProviders();

      expect(p.isAiProviderId("google")).toBe(true);
      expect(p.isAiProviderId("claude")).toBe(true);
      expect(p.isAiProviderId("gemma")).toBe(true);
      expect(p.isAiProviderId("openai")).toBe(false);
      expect(p.isAiProviderId(null)).toBe(false);

      expect(p.isLocalOnly()).toBe(false);
      for (const truthy of ["true", "1", "yes", "on", "si", "sí", " YES "]) {
        process.env.AI_LOCAL_ONLY = truthy;
        expect(p.isLocalOnly()).toBe(true);
      }
      process.env.AI_LOCAL_ONLY = "false";
      expect(p.isLocalOnly()).toBe(false);

      expect(p.defaultProvider()).toBe("google");
      process.env.AI_PROVIDER = " CLAUDE ";
      expect(p.defaultProvider()).toBe("claude");
      process.env.AI_PROVIDER = "unknown";
      expect(p.defaultProvider()).toBe("google");

      expect(p.shouldAskProvider()).toBe(true);
      for (const falsy of ["false", "0", "no", "off"]) {
        process.env.AI_PROVIDER_ASK = falsy;
        expect(p.shouldAskProvider()).toBe(false);
      }
      process.env.AI_PROVIDER_ASK = "yes";
      expect(p.shouldAskProvider()).toBe(true);

      expect(p.resolveProvider(" claude ")).toBe("claude");
      expect(p.resolveProvider("invalid")).toBe("google");
      expect(p.resolveProvider(undefined)).toBe("google");

      process.env.AI_LOCAL_ONLY = "true";
      expect(p.defaultProvider()).toBe("gemma");
      expect(p.shouldAskProvider()).toBe(false);
      expect(p.resolveProvider("claude")).toBe("gemma");
    });

    it("evaluates isProviderConfigured with env keys vs runWithGoogleAccount", async () => {
      const p = await loadProviders();

      expect(p.isProviderConfigured("gemma")).toBe(true);
      expect(p.isProviderConfigured("claude")).toBe(false);
      expect(p.isProviderConfigured("google")).toBe(false);

      process.env.ANTHROPIC_API_KEY = "sk-ant-test";
      expect(p.isProviderConfigured("claude")).toBe(true);

      const validToken = "ya29.a0AfH6SMBx_valid_token_123456";
      p.runWithGoogleAccount(validToken, "my-gcp-project-1", () => {
        expect(p.isProviderConfigured("google")).toBe(true);
      });

      // Invalid token does not configure google
      p.runWithGoogleAccount("short", "my-gcp-project-1", () => {
        expect(p.isProviderConfigured("google")).toBe(false);
      });
      p.runWithGoogleAccount(12345, null, () => {
        expect(p.isProviderConfigured("google")).toBe(false);
      });

      process.env.GEMINI_API_KEY = "AIzaTestKey";
      expect(p.isProviderConfigured("google")).toBe(true);
    });

    it("formats missingKeyMessage differently in development vs production", async () => {
      const p = await loadProviders();

      process.env.NODE_ENV = "development";
      expect(p.missingKeyMessage("claude")).toContain("ANTHROPIC_API_KEY");
      expect(p.missingKeyMessage("claude")).toContain(".env");

      process.env.NODE_ENV = "production";
      expect(p.missingKeyMessage("claude")).not.toContain("ANTHROPIC_API_KEY");
      expect(p.missingKeyMessage("claude")).toContain("Claude (Anthropic)");
    });
  });

  describe("checkGoogleAccountGemini", () => {
    const validToken = "ya29.a0AfH6SMBx_valid_oauth_token_999";

    it("returns not ok when no Google account is in AsyncLocalStorage", async () => {
      const p = await loadProviders();
      const res = await p.checkGoogleAccountGemini();
      expect(res.ok).toBe(false);
      expect(res.reason).toMatch(/Google/i);
    });

    it("returns ok on 200 and passes x-goog-user-project only when project is valid", async () => {
      const fetchMock = vi.fn().mockResolvedValue(new Response("{}", { status: 200 }));
      globalThis.fetch = fetchMock as unknown as typeof fetch;
      const p = await loadProviders();

      const res = await p.runWithGoogleAccount(validToken, "valid-project-123", () =>
        p.checkGoogleAccountGemini()
      );
      expect(res).toEqual({ ok: true });
      const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
      expect((init.headers as Record<string, string>)["x-goog-user-project"]).toBe("valid-project-123");

      // Invalid project ID is ignored
      fetchMock.mockClear();
      fetchMock.mockResolvedValueOnce(new Response("{}", { status: 200 }));
      await p.runWithGoogleAccount(validToken, "BAD_UPPERCASE_PROJ", () =>
        p.checkGoogleAccountGemini()
      );
      const [, init2] = fetchMock.mock.calls[0] as [string, RequestInit];
      expect((init2.headers as Record<string, string>)["x-goog-user-project"]).toBeUndefined();
    });

    it("retries without project on 403 non-scope error and returns noProject: true", async () => {
      const fetchMock = vi
        .fn()
        .mockResolvedValueOnce(
          new Response(
            JSON.stringify({
              error: { status: "PERMISSION_DENIED", message: "Caller lacks project permission" },
            }),
            { status: 403 }
          )
        )
        .mockResolvedValueOnce(new Response("{}", { status: 200 }));
      globalThis.fetch = fetchMock as unknown as typeof fetch;
      const p = await loadProviders();

      const res = await p.runWithGoogleAccount(validToken, "locked-project-1", () =>
        p.checkGoogleAccountGemini()
      );
      expect(res).toEqual({ ok: true, noProject: true });
      expect(fetchMock).toHaveBeenCalledTimes(2);

      // Retry without project when BOTH attempts return 403 falls through to explainGeminiAccountError
      const bothFailFetch = vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            error: { status: "PERMISSION_DENIED", message: "Denied everywhere" },
          }),
          { status: 403 }
        )
      );
      globalThis.fetch = bothFailFetch as unknown as typeof fetch;
      const bothFail = await p.runWithGoogleAccount(validToken, "locked-project-1", () =>
        p.checkGoogleAccountGemini()
      );
      expect(bothFail.ok).toBe(false);
      expect(bothFailFetch).toHaveBeenCalledTimes(2);
    });

    it("explains SERVICE_DISABLED, SCOPE_INSUFFICIENT, 401, 429, FAILED_PRECONDITION, generic, and thrown errors", async () => {
      const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
      const p = await loadProviders();

      // 1. SERVICE_DISABLED with console URL in message
      globalThis.fetch = vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            error: {
              status: "PERMISSION_DENIED",
              message:
                "Generative Language API has not been used in project 123: https://console.developers.google.com/apis/api/generativelanguage.googleapis.com/overview?project=123",
              details: [{ reason: "SERVICE_DISABLED" }],
            },
          }),
          { status: 403 }
        )
      ) as unknown as typeof fetch;
      const rDisabled = await p.runWithGoogleAccount(validToken, "", () =>
        p.checkGoogleAccountGemini()
      );
      expect(rDisabled.ok).toBe(false);
      expect(rDisabled.reason).toContain("console.developers.google.com");

      // 2. SERVICE_DISABLED without URL in message (synthesizes URL with project)
      globalThis.fetch = vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            error: { status: "PERMISSION_DENIED", message: "API is disabled" },
          }),
          { status: 403 }
        )
      ) as unknown as typeof fetch;
      const rDisabledProj = await p.runWithGoogleAccount(validToken, "my-proj-123", () =>
        p.checkGoogleAccountGemini()
      );
      expect(rDisabledProj.ok).toBe(false);
      expect(rDisabledProj.reason).toContain("?project=my-proj-123");

      // 3. SCOPE_INSUFFICIENT (does not retry even with project)
      const scopeFetch = vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            error: {
              status: "PERMISSION_DENIED",
              message: "Request had insufficient authentication scopes.",
              details: [{ reason: "ACCESS_TOKEN_SCOPE_INSUFFICIENT" }],
            },
          }),
          { status: 403 }
        )
      );
      globalThis.fetch = scopeFetch as unknown as typeof fetch;
      const rScope = await p.runWithGoogleAccount(validToken, "my-proj-123", () =>
        p.checkGoogleAccountGemini()
      );
      expect(scopeFetch).toHaveBeenCalledTimes(1);
      expect(rScope.ok).toBe(false);
      expect(rScope.reason).toMatch(/Gemini/);

      // 4. 401 unauthorized
      globalThis.fetch = vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ error: { message: "Invalid Credentials" } }), { status: 401 })
      ) as unknown as typeof fetch;
      const r401 = await p.runWithGoogleAccount(validToken, "", () => p.checkGoogleAccountGemini());
      expect(r401.ok).toBe(false);
      expect(r401.reason).toMatch(/caducado|expired/i);

      // 5. 429 RESOURCE_EXHAUSTED
      globalThis.fetch = vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({ error: { status: "RESOURCE_EXHAUSTED", message: "Quota exceeded" } }),
          { status: 429 }
        )
      ) as unknown as typeof fetch;
      const r429 = await p.runWithGoogleAccount(validToken, "", () => p.checkGoogleAccountGemini());
      expect(r429.ok).toBe(false);
      expect(r429.reason).toMatch(/cuota|quota/i);

      // 6. FAILED_PRECONDITION / country restriction
      globalThis.fetch = vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            error: { status: "FAILED_PRECONDITION", message: "User location is not supported" },
          }),
          { status: 400 }
        )
      ) as unknown as typeof fetch;
      const rGeo = await p.runWithGoogleAccount(validToken, "", () => p.checkGoogleAccountGemini());
      expect(rGeo.ok).toBe(false);
      expect(rGeo.reason).toContain("User location is not supported");

      // 7. Generic 500 with non-JSON body
      globalThis.fetch = vi.fn().mockResolvedValue(
        new Response("not json", { status: 500 })
      ) as unknown as typeof fetch;
      const r500 = await p.runWithGoogleAccount(validToken, "", () => p.checkGoogleAccountGemini());
      expect(r500.ok).toBe(false);
      expect(r500.reason).toContain("500");

      // 8. Thrown Error and non-Error
      globalThis.fetch = vi.fn().mockRejectedValue(new Error("network down")) as unknown as typeof fetch;
      const rThrow = await p.runWithGoogleAccount(validToken, "", () => p.checkGoogleAccountGemini());
      expect(rThrow).toEqual({ ok: false, reason: "network down" });

      globalThis.fetch = vi.fn().mockRejectedValue("plain string error") as unknown as typeof fetch;
      const rThrowStr = await p.runWithGoogleAccount(validToken, "", () =>
        p.checkGoogleAccountGemini()
      );
      expect(rThrowStr).toEqual({ ok: false, reason: "plain string error" });

      expect(warnSpy).toHaveBeenCalled();
    });
  });

  describe("listProviders (Ollama vs LOCAL_AI_URL)", () => {
    it("checks Ollama /api/tags hit, miss, non-ok, error, and AI_LOCAL_ONLY filtering", async () => {
      process.env.GEMMA_MODEL = "gemma4"; // without colon -> expects gemma4:latest
      process.env.GEMINI_API_KEY = "gem-key";
      vi.resetModules();
      const p = await loadProviders();

      expect(p.PROVIDER_INFO.gemma.label).toBe("Gemma 4 (local, Ollama)");

      // Hit
      globalThis.fetch = vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ models: [{ name: "gemma4:latest" }] }), { status: 200 })
      ) as unknown as typeof fetch;
      const listHit = await p.listProviders();
      expect(listHit).toHaveLength(3);
      expect(listHit.find((x) => x.id === "google")?.configured).toBe(true);
      expect(listHit.find((x) => x.id === "claude")?.configured).toBe(false);
      expect(listHit.find((x) => x.id === "gemma")?.configured).toBe(true);

      // Miss
      globalThis.fetch = vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ models: [{ name: "other:latest" }] }), { status: 200 })
      ) as unknown as typeof fetch;
      const listMiss = await p.listProviders();
      expect(listMiss.find((x) => x.id === "gemma")?.configured).toBe(false);

      // HTTP 500
      globalThis.fetch = vi.fn().mockResolvedValue(
        new Response("err", { status: 500 })
      ) as unknown as typeof fetch;
      expect((await p.listProviders()).find((x) => x.id === "gemma")?.configured).toBe(false);

      // Thrown error + AI_LOCAL_ONLY
      process.env.AI_LOCAL_ONLY = "true";
      globalThis.fetch = vi.fn().mockRejectedValue(new Error("ECONNREFUSED")) as unknown as typeof fetch;
      const localList = await p.listProviders();
      expect(localList).toHaveLength(1);
      expect(localList[0]).toMatchObject({ id: "gemma", configured: false });
    });

    it("checks LOCAL_AI_URL /v1/models with and without LOCAL_AI_MODEL", async () => {
      process.env.LOCAL_AI_URL = "http://localhost:8081/v1/";
      vi.resetModules();
      const p = await loadProviders();

      expect(p.PROVIDER_INFO.gemma.label).toBe("IA local (llama.cpp)");

      globalThis.fetch = vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            data: [{ id: "qwen2.5-vl" }],
            models: [{ model: "llama3" }, { name: "gemma-gguf" }, {}],
          }),
          { status: 200 }
        )
      ) as unknown as typeof fetch;
      const list = await p.listProviders();
      expect(list.find((x) => x.id === "gemma")?.configured).toBe(true);

      // Non-OK & network error
      globalThis.fetch = vi.fn().mockResolvedValue(new Response("", { status: 502 })) as unknown as typeof fetch;
      expect((await p.listProviders()).find((x) => x.id === "gemma")?.configured).toBe(false);

      globalThis.fetch = vi.fn().mockRejectedValue(new Error("down")) as unknown as typeof fetch;
      expect((await p.listProviders()).find((x) => x.id === "gemma")?.configured).toBe(false);

      // Specific LOCAL_AI_MODEL matching vs missing
      process.env.LOCAL_AI_MODEL = "gemma-gguf";
      vi.resetModules();
      const pSpecific = await loadProviders();
      globalThis.fetch = vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ data: [{ id: "other-model" }] }), { status: 200 })
      ) as unknown as typeof fetch;
      expect((await pSpecific.listProviders()).find((x) => x.id === "gemma")?.configured).toBe(false);

      globalThis.fetch = vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ data: [{ id: "gemma-gguf" }] }), { status: 200 })
      ) as unknown as typeof fetch;
      expect((await pSpecific.listProviders()).find((x) => x.id === "gemma")?.configured).toBe(true);
    });
  });

  describe("generateJson across google, claude, and gemma", () => {
    const sampleSchema = {
      type: "object",
      properties: {
        titulo: { type: "string" },
        tags: { type: "array", items: { type: "string" } },
      },
    };

    it("rejects unconfigured provider and providers that do not support images", async () => {
      const p = await loadProviders();
      await expect(
        p.generateJson("google", { system: "sys", prompt: "hi", schema: sampleSchema })
      ).rejects.toMatchObject({ name: "AiProviderError", status: 500 });

      const origSupports = p.PROVIDER_INFO.gemma.supportsImages;
      p.PROVIDER_INFO.gemma.supportsImages = false;
      try {
        await expect(
          p.generateJson("gemma", {
            system: "sys",
            prompt: "hi",
            image: { data: "AAAA", mimeType: "image/png" },
            schema: sampleSchema,
          })
        ).rejects.toMatchObject({ name: "AiProviderError", status: 400 });
      } finally {
        p.PROVIDER_INFO.gemma.supportsImages = origSupports;
      }
    });

    it("runs google generateJson with API key and with Google account (with/without image & empty text)", async () => {
      process.env.GEMINI_MODEL = "gemini-custom-test";
      vi.resetModules();
      const p = await loadProviders();

      // 1. With Google account + project, with image
      mockGeminiCreate.mockResolvedValueOnce({ output_text: '{"titulo":"Dune"}' });
      const validToken = "ya29.a0AfH6SMBx_account_token_123456";
      const out1 = await p.runWithGoogleAccount(validToken, "proj-abc-123", () =>
        p.generateJson("google", {
          system: "sys",
          prompt: "describe",
          image: { data: "base64img", mimeType: "image/png" },
          schema: sampleSchema,
        })
      );
      expect(out1).toBe('{"titulo":"Dune"}');
      expect(mockSetCredentials).toHaveBeenCalledWith({ access_token: validToken });
      expect(mockGeminiCtor).toHaveBeenLastCalledWith(
        expect.objectContaining({
          httpOptions: { headers: { "x-goog-user-project": "proj-abc-123" } },
        })
      );
      expect(mockGeminiCreate).toHaveBeenLastCalledWith(
        expect.objectContaining({
          model: "gemini-custom-test",
          input: [
            { type: "image", mime_type: "image/png", data: "base64img" },
            { type: "text", text: "describe" },
          ],
        })
      );

      // 2. With Google account without project, no image, undefined output_text -> ""
      mockGeminiCreate.mockResolvedValueOnce({});
      const out2 = await p.runWithGoogleAccount(validToken, "", () =>
        p.generateJson("google", { system: "sys", prompt: "plain", schema: sampleSchema })
      );
      expect(out2).toBe("");
      expect(mockGeminiCtor).toHaveBeenLastCalledWith(
        expect.objectContaining({ httpOptions: { headers: {} } })
      );

      // 3. With GEMINI_API_KEY (cached client)
      process.env.GEMINI_API_KEY = "AIzaServerKey";
      mockGeminiCreate.mockResolvedValueOnce({ output_text: '{"titulo":"Foundation"}' });
      const out3 = await p.generateJson("google", {
        system: "sys",
        prompt: "book",
        schema: sampleSchema,
      });
      expect(out3).toBe('{"titulo":"Foundation"}');
      expect(mockGeminiCreate).toHaveBeenLastCalledWith(
        expect.objectContaining({ input: "book" })
      );
    });

    it("runs claude generateJson with schema sanitization, image normalization, refusal, max_tokens, and custom model", async () => {
      process.env.ANTHROPIC_API_KEY = "sk-ant-key";
      const p = await loadProviders();

      // Schema containing dangerous keys and nested objects
      const dirtySchema = JSON.parse(
        '{"type":"object","__proto__":{"polluted":true},"constructor":"bad","properties":{"titulo":{"type":"string"},"nested":{"type":"object"},"prototype":{"type":"string"}}}'
      ) as Record<string, unknown>;

      mockAnthropicStream.mockReturnValueOnce({
        finalMessage: async () => ({
          stop_reason: "end_turn",
          content: [
            { type: "thinking", thinking: "hmm" },
            { type: "text", text: '{"titulo":"Akira"}' },
          ],
        }),
      });

      const res = await p.generateJson("claude", {
        system: "sys",
        prompt: "comic",
        image: { data: "img64", mimeType: "IMAGE/JPG" },
        schema: dirtySchema,
      });
      expect(res).toBe('{"titulo":"Akira"}');
      const callArg = mockAnthropicStream.mock.calls[0][0] as {
        betas?: string[];
        fallbacks?: string;
        messages: Array<{ content: unknown[] }>;
        output_config: { format: { schema: Record<string, unknown> } };
      };
      expect(callArg.betas).toContain("server-side-fallback-2026-07-01");
      expect(callArg.fallbacks).toBe("default");
      expect(callArg.messages[0].content[0]).toEqual({
        type: "image",
        source: { type: "base64", media_type: "image/jpeg", data: "img64" },
      });
      expect(callArg.output_config.format.schema).toEqual({
        type: "object",
        additionalProperties: false,
        required: ["titulo", "nested"],
        properties: {
          titulo: { type: "string" },
          nested: { type: "object", additionalProperties: false, required: [] },
        },
      });

      // Unsupported image MIME type
      await expect(
        p.generateJson("claude", {
          system: "sys",
          prompt: "x",
          image: { data: "img64", mimeType: "image/bmp" },
          schema: sampleSchema,
        })
      ).rejects.toMatchObject({ status: 400 });

      // Refusal stop_reason -> 422
      mockAnthropicStream.mockReturnValueOnce({
        finalMessage: async () => ({ stop_reason: "refusal", content: [] }),
      });
      await expect(
        p.generateJson("claude", { system: "sys", prompt: "x", schema: sampleSchema })
      ).rejects.toMatchObject({ status: 422 });

      // max_tokens stop_reason -> 502
      mockAnthropicStream.mockReturnValueOnce({
        finalMessage: async () => ({ stop_reason: "max_tokens", content: [] }),
      });
      await expect(
        p.generateJson("claude", { system: "sys", prompt: "x", schema: sampleSchema })
      ).rejects.toMatchObject({ status: 502 });

      // Non-fallback CLAUDE_MODEL omits betas/fallbacks
      process.env.CLAUDE_MODEL = "claude-3-5-haiku-latest";
      vi.resetModules();
      const pHaiku = await loadProviders();
      mockAnthropicStream.mockReturnValueOnce({
        finalMessage: async () => ({
          stop_reason: "end_turn",
          content: [{ type: "text", text: "{}" }],
        }),
      });
      await pHaiku.generateJson("claude", { system: "sys", prompt: "x", schema: sampleSchema });
      const haikuArg = mockAnthropicStream.mock.calls.at(-1)?.[0] as { betas?: unknown };
      expect(haikuArg.betas).toBeUndefined();
    });

    it("runs gemma via Ollama /api/chat (NDJSON stream, errors, timeouts, 404/500, size cap)", async () => {
      const p = await loadProviders();

      // 1. Multi-chunk NDJSON stream with image
      const encoder = new TextEncoder();
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(encoder.encode('{"message":{"content":"{\\"ti"}}\n\n'));
          controller.enqueue(encoder.encode('{"message":{"content":"tulo\\":\\"Watchmen\\"}"}}'));
          controller.close();
        },
      });
      mockUndiciFetch.mockResolvedValueOnce(new Response(stream, { status: 200 }));
      const out = await p.generateJson("gemma", {
        system: "sys",
        prompt: "scan",
        image: { data: "b64", mimeType: "image/png" },
        schema: sampleSchema,
      });
      expect(out).toBe('{"titulo":"Watchmen"}');

      // 2. Chunk containing error field -> 502
      mockUndiciFetch.mockResolvedValueOnce(
        new Response('{"error":"VRAM exhausted"}\n', { status: 200 })
      );
      await expect(
        p.generateJson("gemma", { system: "sys", prompt: "scan", schema: sampleSchema })
      ).rejects.toMatchObject({ status: 502, message: "Ollama: VRAM exhausted" });

      // 3. Oversized stream > 2 MB -> 502
      const hugeStream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new Uint8Array(2 * 1024 * 1024 + 64));
          controller.close();
        },
      });
      mockUndiciFetch.mockResolvedValueOnce(new Response(hugeStream, { status: 200 }));
      await expect(
        p.generateJson("gemma", { system: "sys", prompt: "scan", schema: sampleSchema })
      ).rejects.toMatchObject({ status: 502 });

      // 4. HTTP 404 -> 503 with ollama pull hint
      mockUndiciFetch.mockResolvedValueOnce(
        new Response(JSON.stringify({ error: "model not found" }), { status: 404 })
      );
      await expect(
        p.generateJson("gemma", { system: "sys", prompt: "scan", schema: sampleSchema })
      ).rejects.toMatchObject({ status: 503 });

      // 5. HTTP 500 with JSON error and HTTP 500 with non-JSON body
      mockUndiciFetch.mockResolvedValueOnce(
        new Response(JSON.stringify({ error: "custom ollama error" }), { status: 500 })
      );
      await expect(
        p.generateJson("gemma", { system: "sys", prompt: "scan", schema: sampleSchema })
      ).rejects.toMatchObject({ status: 500, message: "custom ollama error" });

      mockUndiciFetch.mockResolvedValueOnce(new Response("bad gateway", { status: 500 }));
      await expect(
        p.generateJson("gemma", { system: "sys", prompt: "scan", schema: sampleSchema })
      ).rejects.toMatchObject({ status: 500 });

      // 6. Timeout error -> 504
      mockUndiciFetch.mockRejectedValueOnce(
        Object.assign(new Error("timeout"), { cause: { code: "UND_ERR_HEADERS_TIMEOUT" } })
      );
      await expect(
        p.generateJson("gemma", { system: "sys", prompt: "scan", schema: sampleSchema })
      ).rejects.toMatchObject({ status: 504 });

      // 7. Connection error in dev vs production -> 503
      mockUndiciFetch.mockRejectedValueOnce(new Error("fetch failed"));
      await expect(
        p.generateJson("gemma", { system: "sys", prompt: "scan", schema: sampleSchema })
      ).rejects.toMatchObject({ status: 503 });

      process.env.NODE_ENV = "production";
      mockUndiciFetch.mockRejectedValueOnce(new Error("ECONNREFUSED"));
      await expect(
        p.generateJson("gemma", { system: "sys", prompt: "scan", schema: sampleSchema })
      ).rejects.toMatchObject({ status: 503 });
    });

    it("runs gemma via LOCAL_AI_URL /v1/chat/completions (auto-discovered model, errors, timeouts, size cap)", async () => {
      process.env.LOCAL_AI_URL = "http://localhost:8080";
      vi.resetModules();
      const p = await loadProviders();

      // 1. /v1/models unreachable -> 503
      globalThis.fetch = vi.fn().mockRejectedValue(new Error("ECONNREFUSED")) as unknown as typeof fetch;
      await expect(
        p.generateJson("gemma", { system: "sys", prompt: "p", schema: sampleSchema })
      ).rejects.toMatchObject({ status: 503 });

      // 2. /v1/models empty list in dev & prod -> 503
      globalThis.fetch = vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ data: [] }), { status: 200 })
      ) as unknown as typeof fetch;
      await expect(
        p.generateJson("gemma", { system: "sys", prompt: "p", schema: sampleSchema })
      ).rejects.toMatchObject({ status: 503 });

      process.env.NODE_ENV = "production";
      await expect(
        p.generateJson("gemma", { system: "sys", prompt: "p", schema: sampleSchema })
      ).rejects.toMatchObject({ status: 503 });
      process.env.NODE_ENV = "test";

      // 3. Valid /v1/models + completion with image & empty fallback
      globalThis.fetch = vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ data: [{ id: "local-qwen" }] }), { status: 200 })
      ) as unknown as typeof fetch;
      mockUndiciFetch.mockResolvedValueOnce(
        new Response(
          JSON.stringify({ choices: [{ message: { content: '{"titulo":"Sandman"}' } }] }),
          { status: 200 }
        )
      );
      const out = await p.generateJson("gemma", {
        system: "sys",
        prompt: "p",
        image: { data: "imgdata", mimeType: "image/webp" },
        schema: sampleSchema,
      });
      expect(out).toBe('{"titulo":"Sandman"}');

      // Empty choices -> ""
      globalThis.fetch = vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ data: [{ id: "local-qwen" }] }), { status: 200 })
      ) as unknown as typeof fetch;
      mockUndiciFetch.mockResolvedValueOnce(new Response(JSON.stringify({}), { status: 200 }));
      expect(await p.generateJson("gemma", { system: "sys", prompt: "p", schema: sampleSchema })).toBe("");

      // 4. With explicit LOCAL_AI_MODEL: timeout (504), connection fail (503), oversized response (502), 404->503, 500 error
      process.env.LOCAL_AI_MODEL = "pinned-model";
      vi.resetModules();
      const pPinned = await loadProviders();

      mockUndiciFetch.mockRejectedValueOnce(
        Object.assign(new Error("body timeout"), { cause: { code: "UND_ERR_BODY_TIMEOUT" } })
      );
      await expect(
        pPinned.generateJson("gemma", { system: "sys", prompt: "p", schema: sampleSchema })
      ).rejects.toMatchObject({ status: 504 });

      mockUndiciFetch.mockRejectedValueOnce(new Error("ECONNREFUSED"));
      await expect(
        pPinned.generateJson("gemma", { system: "sys", prompt: "p", schema: sampleSchema })
      ).rejects.toMatchObject({ status: 503 });

      mockUndiciFetch.mockResolvedValueOnce(
        new Response("x", { status: 200, headers: { "content-length": "5000000" } })
      );
      await expect(
        pPinned.generateJson("gemma", { system: "sys", prompt: "p", schema: sampleSchema })
      ).rejects.toMatchObject({ status: 502 });

      mockUndiciFetch.mockResolvedValueOnce(
        new Response(JSON.stringify({ error: { message: "Model missing" } }), { status: 404 })
      );
      await expect(
        pPinned.generateJson("gemma", { system: "sys", prompt: "p", schema: sampleSchema })
      ).rejects.toMatchObject({ status: 503 });

      mockUndiciFetch.mockResolvedValueOnce(
        new Response(JSON.stringify({ error: " plain err " }), { status: 500 })
      );
      await expect(
        pPinned.generateJson("gemma", { system: "sys", prompt: "p", schema: sampleSchema })
      ).rejects.toMatchObject({ status: 500 });

      mockUndiciFetch.mockResolvedValueOnce(new Response("non-json error body", { status: 502 }));
      await expect(
        pPinned.generateJson("gemma", { system: "sys", prompt: "p", schema: sampleSchema })
      ).rejects.toMatchObject({ status: 502 });
    });
  });

  describe("searchWebUrls across providers", () => {
    it("returns [] when provider is unconfigured or does not support web search (gemma)", async () => {
      const p = await loadProviders();
      expect(await p.searchWebUrls("google", { prompt: "find", query: "q" })).toEqual([]);
      expect(await p.searchWebUrls("gemma", { prompt: "find", query: "q" })).toEqual([]);
    });

    it("extracts and deduplicates url_citation annotations for google", async () => {
      process.env.GEMINI_API_KEY = "gem-key";
      const p = await loadProviders();

      mockGeminiCreate.mockResolvedValueOnce({
        steps: [
          { type: "tool_call" },
          {
            type: "model_output",
            content: [
              { type: "other" },
              {
                type: "text",
                annotations: [
                  { type: "url_citation", url: "https://example.com/a" },
                  { type: "url_citation", url: "https://example.com/a" },
                  { type: "other_ann", url: "https://ignored.example" },
                  { type: "url_citation", url: "https://example.com/b" },
                ],
              },
            ],
          },
        ],
      });

      const urls = await p.searchWebUrls("google", {
        prompt: "find cover",
        query: "cover",
        image: { data: "img", mimeType: "image/jpeg" },
      });
      expect(urls).toEqual(["https://example.com/a", "https://example.com/b"]);

      // Empty steps without image
      mockGeminiCreate.mockResolvedValueOnce({});
      expect(await p.searchWebUrls("google", { prompt: "find", query: "q" })).toEqual([]);
    });

    it("extracts URLs from claude web_search_tool_result and citations, handling pause_turn and unsupported images", async () => {
      process.env.ANTHROPIC_API_KEY = "sk-ant-key";
      const p = await loadProviders();

      mockAnthropicStream
        .mockReturnValueOnce({
          finalMessage: async () => ({
            stop_reason: "pause_turn",
            content: [
              {
                type: "web_search_tool_result",
                content: [
                  { url: "https://books.example/1" },
                  { url: "https://books.example/1" },
                ],
              },
            ],
          }),
        })
        .mockReturnValueOnce({
          finalMessage: async () => ({
            stop_reason: "end_turn",
            content: [
              {
                type: "text",
                text: "Found",
                citations: [
                  { type: "web_search_result_location", url: "https://books.example/2" },
                  { type: "other_citation", url: "https://ignored.example" },
                ],
              },
            ],
          }),
        });

      // Unsupported image mime falls back gracefully to text-only search
      const urls = await p.searchWebUrls("claude", {
        prompt: "search book",
        query: "book",
        image: { data: "bmpdata", mimeType: "image/bmp" },
      });
      expect(urls).toEqual(["https://books.example/1", "https://books.example/2"]);
      expect(mockAnthropicStream).toHaveBeenCalledTimes(2);

      // Valid PNG image + no-image call
      mockAnthropicStream.mockReturnValueOnce({
        finalMessage: async () => ({ stop_reason: "end_turn", content: [] }),
      });
      expect(
        await p.searchWebUrls("claude", {
          prompt: "search with png",
          query: "png",
          image: { data: "pngdata", mimeType: "image/png" },
        })
      ).toEqual([]);
    });
  });

  describe("formatAiError edge cases", () => {
    it("maps AiProviderError, 402 credits, 429 quota, 401/403 keys/Google session, 503 overloaded, and fallbacks", async () => {
      const p = await loadProviders();

      // 1. AiProviderError
      const ownErr = new p.AiProviderError(422, "Custom msg");
      expect(p.formatAiError(ownErr, "fallback", "claude")).toEqual({
        status: 422,
        message: "Custom msg",
        logDetail: "[claude] 422: Custom msg",
      });

      // 2. Anthropic credit balance error -> 402
      const creditRes = p.formatAiError(
        { status: 400, error: { error: { message: "Your credit balance is too low" } } },
        "fallback",
        "claude"
      );
      expect(creditRes.status).toBe(402);
      expect(creditRes.message).toMatch(/Claude/);

      // 3. Quota / 429
      const quotaRes = p.formatAiError(
        { statusCode: 429, data$: { error: { message: "Rate limit exceeded", code: "too_many_requests" } } },
        "fallback",
        "google"
      );
      expect(quotaRes.status).toBe(429);

      // 4. 401/403 with Google account (no server GEMINI_API_KEY)
      const validToken = "ya29.a0AfH6SMBx_valid_token_987654";
      const acctErr = p.runWithGoogleAccount(validToken, "", () =>
        p.formatAiError({ status: 403, message: "PERMISSION_DENIED" }, "fallback", "google")
      );
      expect(acctErr.status).toBe(403);
      expect(acctErr.message).toMatch(/Google/);

      // 5. Invalid API key in dev vs production
      process.env.NODE_ENV = "development";
      const keyDev = p.formatAiError(
        { status: 401, message: "invalid x-api-key" },
        "fallback",
        "claude"
      );
      expect(keyDev.status).toBe(401);
      expect(keyDev.message).toContain("ANTHROPIC_API_KEY");

      process.env.NODE_ENV = "production";
      const keyProd = p.formatAiError(
        { status: 401, message: "API_KEY_INVALID" },
        "fallback",
        "google"
      );
      expect(keyProd.status).toBe(401);
      expect(keyProd.message).not.toContain("GEMINI_API_KEY");

      // 6. Overloaded 503 -> preserves 503 with fallback message
      const overloaded = p.formatAiError(
        { status: 503, error: { message: "Overloaded" } },
        "Servicio temporalmente saturado",
        "claude"
      );
      expect(overloaded).toEqual({
        status: 503,
        message: "Servicio temporalmente saturado",
        logDetail: "[claude] 503: Overloaded",
      });

      // 7. Unknown non-HTTP status -> 500
      const generic = p.formatAiError("unexpected string", "Fallo genérico", "gemma");
      expect(generic.status).toBe(500);
      expect(generic.message).toBe("Fallo genérico");
    });
  });
});
