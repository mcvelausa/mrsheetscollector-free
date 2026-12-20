import assert from "node:assert/strict";
import test from "node:test";
import { L, langStore, requestLang } from "../ai/lang.ts";

test("server messages default to Spanish outside a request context", () => {
  assert.equal(requestLang(), "es");
  assert.equal(L("Guardado", "Saved"), "Guardado");
});

test("server messages use English inside an English request context", () => {
  langStore.run("en", () => {
    assert.equal(requestLang(), "en");
    assert.equal(L("Guardado", "Saved"), "Saved");
  });
});

test("request language contexts remain isolated across concurrent requests", async () => {
  const [spanish, english] = await Promise.all([
    Promise.resolve().then(() => langStore.run("es", () => L("Error", "Error"))),
    Promise.resolve().then(() => langStore.run("en", () => L("Error", "Failure"))),
  ]);
  assert.equal(spanish, "Error");
  assert.equal(english, "Failure");
});
