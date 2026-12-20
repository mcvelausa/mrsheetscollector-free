import assert from "node:assert/strict";
import test from "node:test";
import { cellUrl, driveFileId, driveImageUrl, imageSrc, isImageFormula } from "../src/lib/driveImage.ts";

test("cellUrl extracts an image URL from a Sheets IMAGE formula", () => {
  assert.equal(cellUrl('=IMAGE("https://example.com/item.jpg", 4)'), "https://example.com/item.jpg");
});

test("cellUrl trims a plain URL", () => {
  assert.equal(cellUrl("  https://example.com/item.jpg  "), "https://example.com/item.jpg");
});

test("isImageFormula recognizes IMAGE formulas regardless of case or whitespace", () => {
  assert.equal(isImageFormula('  =image("https://example.com/item.jpg")'), true);
  assert.equal(isImageFormula("https://example.com/item.jpg"), false);
});

test("driveFileId reads common Google Drive URL formats", () => {
  assert.equal(driveFileId("https://drive.google.com/file/d/file_123-abc/view"), "file_123-abc");
  assert.equal(driveFileId("https://drive.google.com/uc?export=view&id=file-456"), "file-456");
  assert.equal(driveFileId("https://drive.google.com/thumbnail?id=file789"), "file789");
  assert.equal(driveFileId("https://lh3.googleusercontent.com/d/google-file"), "google-file");
});

test("driveFileId returns null for unrelated or malformed URLs", () => {
  assert.equal(driveFileId("https://example.com/file/d/not-drive"), null);
  assert.equal(driveFileId(""), null);
});

test("driveImageUrl supports an optional width", () => {
  assert.equal(driveImageUrl("abc-123"), "https://lh3.googleusercontent.com/d/abc-123");
  assert.equal(driveImageUrl("abc-123", 640), "https://lh3.googleusercontent.com/d/abc-123=w640");
});

test("imageSrc converts Drive links and preserves other image URLs", () => {
  assert.equal(imageSrc("https://drive.google.com/file/d/drive-id/view"), "https://lh3.googleusercontent.com/d/drive-id=w400");
  assert.equal(imageSrc("https://example.com/photo.png", 200), "https://example.com/photo.png");
});
