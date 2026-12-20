import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { EN } from "../src/lib/i18n.en.ts";

const sourceRoot = path.resolve("src");

function sourceFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const fullPath = path.join(directory, entry.name);
    if (entry.isDirectory()) return sourceFiles(fullPath);
    return /\.tsx?$/.test(entry.name) && !["i18n.ts", "i18n.en.ts"].includes(entry.name)
      ? [fullPath]
      : [];
  });
}

function referencedSpanishStrings(): Set<string> {
  const strings = new Set<string>();
  const callPattern = /\btj?\(\s*(["'])(.*?)\1/gs;
  for (const file of sourceFiles(sourceRoot)) {
    const contents = readFileSync(file, "utf8");
    for (const match of contents.matchAll(callPattern)) strings.add(match[2]);
  }
  return strings;
}

test("every literal t()/tj() string has a non-empty English translation", () => {
  const missing = [...referencedSpanishStrings()].filter((source) => !EN[source]?.trim());
  assert.deepEqual(missing, []);
});

test("English translations preserve every interpolation placeholder", () => {
  const mismatches = Object.entries(EN).flatMap(([source, translation]) => {
    const placeholders = (text: string) => [...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
    const sourceVars = placeholders(source);
    const translatedVars = placeholders(translation);
    return JSON.stringify(sourceVars) === JSON.stringify(translatedVars)
      ? []
      : [{ source, translation, sourceVars, translatedVars }];
  });
  assert.deepEqual(mismatches, []);
});
