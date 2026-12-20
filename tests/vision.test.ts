import assert from "node:assert/strict";
import test from "node:test";
import sharp from "sharp";
import { describePhoto } from "../ai/vision.ts";

async function redImage(): Promise<Buffer> {
  return sharp({
    create: {
      width: 20,
      height: 20,
      channels: 3,
      background: { r: 200, g: 30, b: 30 },
    },
  })
    .png()
    .toBuffer();
}

test("uses text hints to identify a product and read its color locally", async () => {
  const result = await describePhoto(await redImage(), "lip oil");

  assert.deepEqual(result, {
    objeto: "Brillo / aceite de labios",
    color: "Rojo",
    objetoScore: 1,
    colorScore: 1,
    objetoFrom: "text",
  });
});

test("maps ISBN and ISSN barcode kinds to product categories", async () => {
  const image = await redImage();
  const [book, magazine] = await Promise.all([
    describePhoto(image, "", ["isbn"]),
    describePhoto(image, "", ["issn"]),
  ]);

  assert.equal(book.objeto, "Libro");
  assert.equal(book.objetoFrom, "barcode");
  assert.equal(magazine.objeto, "Revista");
  assert.equal(magazine.objetoFrom, "barcode");
});

test("still uses a text hint when the image cannot be decoded", async () => {
  const result = await describePhoto(Buffer.from("not an image"), "lip oil");

  assert.equal(result.objeto, "Brillo / aceite de labios");
  assert.equal(result.objetoFrom, "text");
  assert.equal(result.color, "");
});
