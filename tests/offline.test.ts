import assert from "node:assert/strict";
import test from "node:test";
import { isNetworkError, OfflineError, OFFLINE_TOKEN } from "../src/lib/offline.ts";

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
