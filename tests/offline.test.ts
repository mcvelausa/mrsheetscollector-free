import assert from "node:assert/strict";
import test from "node:test";
import {
  forgetUser,
  getLastSheetsSync,
  getRememberedUser,
  isNetworkError,
  markSheetsSynced,
  OfflineError,
  OFFLINE_TOKEN,
  rememberUser,
} from "../src/lib/offline.ts";

test("isNetworkError recognizes fetch network errors", () => {
  assert.equal(isNetworkError(new TypeError("fetch failed")), true);
});

test("isNetworkError recognizes application offline errors", () => {
  assert.equal(isNetworkError(new OfflineError("offline")), true);
});

test("isNetworkError rejects unrelated errors and non-errors", () => {
  assert.equal(isNetworkError(new Error("bad response")), false);
  assert.equal(isNetworkError("offline"), false);
  assert.equal(isNetworkError(null), false);
});

test("offline session token has the documented sentinel value", () => {
  assert.equal(OFFLINE_TOKEN, "__offline__");
});

test("remembers, reads, and forgets the last offline account", () => {
  const storage = new Map<string, string>();
  const localStorageMock = {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key),
  };
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: localStorageMock,
  });
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: {
      dispatchEvent: () => true,
      addEventListener: () => {},
      removeEventListener: () => {},
    },
  });

  rememberUser({ email: "collector@example.com", displayName: "Collector" });
  assert.deepEqual(getRememberedUser(), {
    email: "collector@example.com",
    displayName: "Collector",
  });

  forgetUser();
  assert.equal(getRememberedUser(), null);

  const before = getLastSheetsSync();
  markSheetsSynced();
  assert.equal(typeof getLastSheetsSync(), "number");
  assert.equal(before === getLastSheetsSync(), false);
});
