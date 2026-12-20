import assert from "node:assert/strict";
import test from "node:test";
import { barcodesFromText } from "../shared/barcodeText.ts";

test("parses formatted ISBN and UPC numbers with valid check digits", () => {
  const barcodes = barcodesFromText([
    "ISBN 978-0-306-40615-7",
    "UPC 0 36000 29145 2",
  ]);

  assert.deepEqual(
    barcodes.map(({ code, kind }) => ({ code, kind })),
    [
      { code: "9780306406157", kind: "isbn" },
      { code: "036000291452", kind: "ean" },
    ]
  );
});

test("rejects invalid check digits and deduplicates formatted matches", () => {
  const barcodes = barcodesFromText([
    "9780306406158",
    "9780306406157",
    "ISBN 978-0-306-40615-7",
  ]);

  assert.equal(barcodes.length, 1);
  assert.equal(barcodes[0].code, "9780306406157");
});

test("parses an ISSN EAN add-on as its issue number", () => {
  const [barcode] = barcodesFromText(["977123456700305"]);

  assert.deepEqual(
    { code: barcode.code, kind: barcode.kind, issn: barcode.issn, issue: barcode.issue },
    { code: "9771234567003", kind: "issn", issn: "1234-5679", issue: "05" }
  );
});

test("does not join a barcode split across separate OCR lines", () => {
  assert.deepEqual(barcodesFromText(["978030640615", "7"]), []);
});
