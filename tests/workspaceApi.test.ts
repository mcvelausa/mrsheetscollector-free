import assert from "node:assert/strict";
import test from "node:test";
import {
  buildCollectionSpreadsheetName,
  displaySheetName,
  extractSpreadsheetId,
  headersMatchCategory,
  rowForHeaders,
} from "../src/lib/workspaceApi.ts";
import type { CategoryDefinition } from "../src/types/inventory.ts";

const category: CategoryDefinition = {
  nombre: "Comics",
  descripcion: "Collected comics",
  campos: [
    { key: "titulo", label: "Título", description: "Product title", tipo: "text" },
    { key: "cantidad", label: "Cantidad", description: "Number of copies", tipo: "number" },
  ],
};

test("extractSpreadsheetId accepts a Google Sheets URL or a raw ID", () => {
  assert.equal(
    extractSpreadsheetId(" https://docs.google.com/spreadsheets/d/sheet_123/edit#gid=0 "),
    "sheet_123"
  );
  assert.equal(extractSpreadsheetId(" raw-sheet-id "), "raw-sheet-id");
});

test("collection spreadsheet names are suffixed once and capped at 100 characters", () => {
  assert.equal(buildCollectionSpreadsheetName("  Comics  "), "Comics-MrSheetsCollector");
  assert.equal(
    buildCollectionSpreadsheetName("Comics-MrSheetsCollector"),
    "Comics-MrSheetsCollector"
  );
  assert.equal(buildCollectionSpreadsheetName("   "), "General-MrSheetsCollector");
  assert.equal(buildCollectionSpreadsheetName("x".repeat(120)).length, 100);
});

test("displaySheetName hides the internal suffix without changing other names", () => {
  assert.equal(displaySheetName("Comics-MrSheetsCollector"), "Comics");
  assert.equal(displaySheetName("Comics - MrSheetsCollector"), "Comics");
  assert.equal(displaySheetName("Comics archive"), "Comics archive");
});

test("headersMatchCategory compares expected columns while ignoring accents and spacing", () => {
  assert.equal(
    headersMatchCategory(
      ["Fecha Registro", "Titulo", "Cantidad", "Foto URL", "Vista Previa"],
      category
    ),
    true
  );
  assert.equal(
    headersMatchCategory(
      ["Fecha Registro", "Cantidad", "Titulo", "Foto URL", "Vista Previa"],
      category
    ),
    false
  );
});

test("rowForHeaders maps values by field label or key and fills image metadata", () => {
  const row = rowForHeaders(
    ["Fecha Registro", "Nombre", "Stock", "Link", "Miniatura", "Unused"],
    category,
    { titulo: "Amazing Spider-Man", cantidad: 3 },
    { date: "2026-12-16", url: "https://drive.google.com/item", preview: "=IMAGE(\"x\")" }
  );

  assert.deepEqual(row, [
    "2026-12-16",
    "Amazing Spider-Man",
    3,
    "https://drive.google.com/item",
    "=IMAGE(\"x\")",
    "",
  ]);
});

test("rowForHeaders leaves missing values empty and does not overwrite a matched column", () => {
  const row = rowForHeaders(
    ["Título", "Producto", "URL"],
    category,
    { titulo: "Batman" },
    { date: "today", url: "https://example.com/image", preview: "" }
  );
  assert.deepEqual(row, ["Batman", "", "https://example.com/image"]);
});
