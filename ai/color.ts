/**
 * Main colour of a product photo from its pixels (no model): the centre of
 * the photo, each pixel given the nearest named colour; coloured pixels win
 * over white/grey/black, which are usually background.
 */
import sharp from "sharp";

const PALETTE: Array<[string, number[][]]> = [
  ["Rojo", [[200, 30, 30], [150, 20, 30], [220, 60, 50]]],
  ["Rosa", [[240, 150, 170], [190, 120, 120], [230, 90, 140], [210, 150, 150]]],
  ["Naranja", [[240, 140, 40], [220, 110, 50]]],
  ["Amarillo", [[240, 220, 50], [250, 235, 120]]],
  ["Verde", [[40, 160, 60], [100, 140, 60], [30, 90, 50], [150, 200, 120]]],
  ["Azul", [[40, 80, 200], [100, 160, 220], [20, 40, 100], [60, 120, 170]]],
  ["Morado", [[120, 50, 170], [170, 80, 200], [80, 30, 110]]],
  ["Marrón", [[120, 70, 40], [160, 110, 70], [90, 55, 35]]],
  ["Beige", [[220, 200, 160], [200, 180, 140]]],
  ["Dorado", [[200, 160, 60], [180, 140, 50]]],
  ["Negro", [[20, 20, 20], [40, 40, 45]]],
  ["Blanco", [[245, 245, 245], [225, 225, 220]]],
  ["Gris", [[128, 128, 128], [170, 170, 170], [90, 90, 90]]],
];
const NEUTRAL = new Set(["Negro", "Blanco", "Gris"]);

function toLab([r, g, b]: number[]): number[] {
  const lin = (c: number) => {
    c /= 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  const [R, G, B] = [lin(r), lin(g), lin(b)];
  const x = (R * 0.4124 + G * 0.3576 + B * 0.1805) / 0.95047;
  const y = R * 0.2126 + G * 0.7152 + B * 0.0722;
  const z = (R * 0.0193 + G * 0.1192 + B * 0.9505) / 1.08883;
  const f = (t: number) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  return [116 * f(y) - 16, 500 * (f(x) - f(y)), 200 * (f(y) - f(z))];
}

/** The colour names it can give (also a guide for the AI). */
export const COLOR_NAMES: string[] = PALETTE.map(([name]) => name);

const LAB_PALETTE = PALETTE.flatMap(([name, rgbs]) => rgbs.map((rgb) => ({ name, lab: toLab(rgb) })));

export async function dominantColorName(image: Buffer): Promise<string> {
  const img = sharp(image, { limitInputPixels: 64_000_000 }).rotate();
  const { width = 0, height = 0 } = await img.metadata();
  if (!width || !height) return "";
  const { data } = await img
    .extract({
      left: Math.round(width * 0.2),
      top: Math.round(height * 0.2),
      width: Math.max(1, Math.round(width * 0.6)),
      height: Math.max(1, Math.round(height * 0.6)),
    })
    .resize(64, 64, { fit: "fill" })
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });

  const counts = new Map<string, number>();
  let chromatic = 0;
  const total = data.length / 3;
  for (let i = 0; i < data.length; i += 3) {
    const lab = toLab([data[i], data[i + 1], data[i + 2]]);
    let best = LAB_PALETTE[0];
    let bestD = Infinity;
    for (const p of LAB_PALETTE) {
      const d = (lab[0] - p.lab[0]) ** 2 + (lab[1] - p.lab[1]) ** 2 + (lab[2] - p.lab[2]) ** 2;
      if (d < bestD) {
        bestD = d;
        best = p;
      }
    }
    counts.set(best.name, (counts.get(best.name) || 0) + 1);
    if (!NEUTRAL.has(best.name)) chromatic += 1;
  }
  const sorted = [...counts.entries()].sort((a, b) => b[1] - a[1]);
  // A product with colour on a plain background: its colour, not the background's.
  if (chromatic / total >= 0.2) {
    return sorted.find(([name]) => !NEUTRAL.has(name))?.[0] ?? sorted[0][0];
  }
  return sorted[0][0];
}
