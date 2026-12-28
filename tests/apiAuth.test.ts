import assert from "node:assert/strict";
import test from "node:test";
import {
  apiJsonHeaders,
  authHeader,
  getApiAuthToken,
  setApiAuthToken,
} from "../src/lib/apiAuth.ts";

test("API auth stores real tokens and rejects the offline sentinel", () => {
  setApiAuthToken("google-token");
  assert.equal(getApiAuthToken(), "google-token");
  assert.deepEqual(authHeader(), { Authorization: "Bearer google-token" });
  assert.equal(apiJsonHeaders().Authorization, "Bearer google-token");

  setApiAuthToken("__offline__");
  assert.equal(getApiAuthToken(), null);
  assert.deepEqual(authHeader(), {});
});
