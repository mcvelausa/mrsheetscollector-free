import assert from "node:assert/strict";
import test from "node:test";
import {
  AI_PROVIDER_IDS,
  AiProviderError,
  defaultProvider,
  formatAiError,
  isAiProviderId,
  isLocalOnly,
  isProviderConfigured,
  resolveProvider,
  shouldAskProvider,
} from "../ai/providers.ts";
import { langStore } from "../ai/lang.ts";

function withEnv(values: Record<string, string | undefined>, run: () => void): void {
  const previous = Object.fromEntries(
    Object.keys(values).map((key) => [key, process.env[key]])
  );
  for (const [key, value] of Object.entries(values)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  try {
    run();
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

test("provider IDs accept only the supported providers", () => {
  assert.deepEqual(AI_PROVIDER_IDS, ["google", "claude", "gemma"]);
  assert.equal(isAiProviderId("google"), true);
  assert.equal(isAiProviderId("unknown"), false);
  assert.equal(isAiProviderId(null), false);
});

test("defaultProvider normalizes the configured value and falls back to Google", () => {
  withEnv({ AI_LOCAL_ONLY: undefined, AI_PROVIDER: "  CLAUDE " }, () =>
    assert.equal(defaultProvider(), "claude")
  );
  withEnv({ AI_LOCAL_ONLY: undefined, AI_PROVIDER: "invalid" }, () =>
    assert.equal(defaultProvider(), "google")
  );
  withEnv({ AI_LOCAL_ONLY: undefined, AI_PROVIDER: undefined }, () =>
    assert.equal(defaultProvider(), "google")
  );
});

test("isLocalOnly recognizes documented truthy values", () => {
  for (const value of ["true", "1", "yes", "on", "si", "sí", " YES "]) {
    withEnv({ AI_LOCAL_ONLY: value }, () => assert.equal(isLocalOnly(), true));
  }
  for (const value of [undefined, "", "false", "0", "no", "off"]) {
    withEnv({ AI_LOCAL_ONLY: value }, () => assert.equal(isLocalOnly(), false));
  }
});

test("local-only mode forces Gemma and skips provider selection", () => {
  withEnv(
    { AI_LOCAL_ONLY: "true", AI_PROVIDER: "claude", AI_PROVIDER_ASK: "true" },
    () => {
      assert.equal(defaultProvider(), "gemma");
      assert.equal(shouldAskProvider(), false);
      assert.equal(resolveProvider("google"), "gemma");
      assert.equal(resolveProvider("claude"), "gemma");
    }
  );
});

test("shouldAskProvider recognizes common false values", () => {
  for (const value of ["false", "0", "no", "off", " OFF "]) {
    withEnv(
      { AI_LOCAL_ONLY: undefined, AI_PROVIDER_ASK: value },
      () => assert.equal(shouldAskProvider(), false)
    );
  }
  withEnv({ AI_LOCAL_ONLY: undefined, AI_PROVIDER_ASK: "true" }, () =>
    assert.equal(shouldAskProvider(), true)
  );
  withEnv({ AI_LOCAL_ONLY: undefined, AI_PROVIDER_ASK: undefined }, () =>
    assert.equal(shouldAskProvider(), true)
  );
});

test("resolveProvider accepts a supported request header and otherwise uses the default", () => {
  withEnv({ AI_LOCAL_ONLY: undefined, AI_PROVIDER: "claude" }, () => {
    assert.equal(resolveProvider(" GEMMA "), "gemma");
    assert.equal(resolveProvider("unsupported"), "claude");
    assert.equal(resolveProvider(undefined), "claude");
  });
});

test("provider configuration checks API keys while Gemma needs no key", () => {
  withEnv({ GEMINI_API_KEY: "  ", ANTHROPIC_API_KEY: "secret" }, () => {
    assert.equal(isProviderConfigured("google"), false);
    assert.equal(isProviderConfigured("claude"), true);
    assert.equal(isProviderConfigured("gemma"), true);
  });
});

test("formatAiError preserves provider errors and maps rate limits", () => {
  const original = formatAiError(new AiProviderError(418, "provider message"), "fallback", "google");
  assert.deepEqual(original, {
    status: 418,
    message: "provider message",
    logDetail: "[google] 418: provider message",
  });

  const limited = langStore.run("en", () =>
    formatAiError({ status: 429, message: "too many requests" }, "fallback", "claude")
  );
  assert.equal(limited.status, 429);
  assert.match(limited.message, /Claude .*request limit reached/i);
  assert.match(limited.logDetail, /\[claude\] 429/);
});

test("formatAiError uses the fallback message for unknown provider errors", () => {
  assert.deepEqual(formatAiError({}, "Safe fallback", "google"), {
    status: 500,
    message: "Safe fallback",
    logDetail: "[google] 500: Safe fallback",
  });
});
