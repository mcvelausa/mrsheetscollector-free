/**
 * Barcode numbers printed on a photo ("9 788499 082479", "ISBN 978-84-…"),
 * accepted only with a right check digit. Pure code: used by the server and
 * by the browser when the server can't be reached.
 */

export interface BarcodeFromText {
  format: string;
  code: string;
  kind: "isbn" | "issn" | "ean" | "other";
  issn?: string;
  issue?: string;
}

export function issnFrom977(ean: string): string {
  const body = ean.slice(3, 10);
  const sum = body.split("").reduce((acc, d, i) => acc + Number(d) * (8 - i), 0);
  const check = (11 - (sum % 11)) % 11;
  const c = check === 10 ? "X" : String(check);
  return `${body.slice(0, 4)}-${body.slice(4)}${c}`;
}

export function eanChecksumOk(code: string): boolean {
  const digits = code.split("").map(Number);
  const check = digits.pop()!;
  const sum = digits.reverse().reduce((acc, d, i) => acc + d * (i % 2 === 0 ? 3 : 1), 0);
  return (10 - (sum % 10)) % 10 === check;
}

/**
 * When the bars can't be read: the number printed under them
 * ("9 788499 082479", "ISBN 978-84-9908-247-9") from the photo text,
 * accepted only if its check digit is right.
 */
export function barcodesFromText(lines: string[]): BarcodeFromText[] {
  const results: BarcodeFromText[] = [];
  // Line by line: a number must not run into the next line ("… 1997").
  const candidates = lines.flatMap((l) => l.match(/(?:\d[ -]?){11,17}\d/g) || []);
  for (const raw of candidates) {
    const d = raw.replace(/\D/g, "");
    const code = d.length >= 13 ? d.slice(0, 13) : d.length === 12 ? d : "";
    if (!code) continue;
    const ean = code.length === 12 ? `0${code}` : code;
    if (!eanChecksumOk(ean) || results.some((r) => r.code === code)) continue;
    const kind: BarcodeFromText["kind"] = /^97[89]/.test(ean)
      ? "isbn"
      : ean.startsWith("977")
      ? "issn"
      : "ean";
    const addOn = code.length === 13 ? d.slice(13) : "";
    results.push({
      format: "EAN13 (texto)",
      code,
      kind,
      issn: kind === "issn" ? issnFrom977(ean) : undefined,
      issue: [2, 5].includes(addOn.length) ? addOn : undefined,
    });
  }
  return results;
}

/**
 * Price after "Comparable value" / "Compare at" on a shop tag, as "xx.xx".
 * The reader often takes "$" for "S" ("COMPARABLEVALUE S11.00").
 */
export function comparableValue(text: string): string {
  const flat = String(text ?? "").slice(0, 4000).replace(/\s+/g, " ");
  const m = flat.match(
    /\bcompar[a-z]{0,15}\b\s*(?:value|valor|price|precio|at|a)?\s*[:\-]?\s*(?:[$S€]|usd|eur)?\s*(\d{1,5}(?:[.,]\d{1,2})?)/i
  );
  if (!m) return "";
  const n = Number(m[1].replace(",", "."));
  return Number.isFinite(n) && n > 0 ? n.toFixed(2) : "";
}
