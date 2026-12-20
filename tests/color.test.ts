import assert from "node:assert/strict";
import test from "node:test";
import sharp from "sharp";
import { dominantColorName } from "../ai/color.ts";

const WIDTH = 100;
const HEIGHT = 100;

async function createImage(
  colorAt: (x: number, y: number) => [number, number, number]
): Promise<Buffer> {
  const pixels = Buffer.alloc(WIDTH * HEIGHT * 3);
  for (let y = 0; y < HEIGHT; y++) {
    for (let x = 0; x < WIDTH; x++) {
      pixels.set(colorAt(x, y), (y * WIDTH + x) * 3);
    }
  }
  return sharp(pixels, { raw: { width: WIDTH, height: HEIGHT, channels: 3 } })
    .png()
    .toBuffer();
}

test("detects the color of a solid product image", async () => {
  const image = await createImage(() => [40, 80, 200]);
  assert.equal(await dominantColorName(image), "Azul");
});

test("prefers a colored object over a neutral background", async () => {
  const image = await createImage((x, y) =>
    x >= 30 && x < 70 && y >= 30 && y < 70 ? [40, 80, 200] : [255, 255, 255]
  );
  assert.equal(await dominantColorName(image), "Azul");
});

test("returns a neutral color when the image has no chromatic pixels", async () => {
  const image = await createImage(() => [245, 245, 245]);
  assert.equal(await dominantColorName(image), "Blanco");
});
