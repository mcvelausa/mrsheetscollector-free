import { describe, expect, it } from "vitest";
import {
  clearSuppliers,
  findSupplier,
  getSuppliers,
  setSuppliersText,
} from "../../src/lib/suppliers";
import {
  clearSearchFieldsMetadata,
  getCatalogHeaders,
  getSearchFields,
  rememberCatalogHeaders,
} from "../../src/lib/searchFields";
import {
  loadSavedCategories,
  sanitizeStoredCategories,
  saveCategoriesToStorage,
} from "../../src/lib/defaultCategories";

describe("storage helpers", () => {
  it("stores and matches supplier names", () => {
    setSuppliersText("Panini, A.B. Store, Panini");
    expect(getSuppliers()).toEqual(["Panini", "A.B. Store"]);
    expect(findSupplier("novedades de A-B STORE hoy", ["A.B. Store"])).toBe("A.B. Store");
    expect(findSupplier("sin coincidencias", ["Panini"])).toBeNull();
    clearSuppliers();
  });

  it("remembers searchable catalog headers and clears metadata", () => {
    clearSearchFieldsMetadata();
    rememberCatalogHeaders([
      { campos: { Nombre: "Batman", OCR: "texto", Stock: "2" } },
      { campos: { Nombre: "Superman", Editorial: "DC" } },
    ]);
    expect(getCatalogHeaders()).toEqual(["Nombre", "Stock", "Editorial"]);
    expect(getSearchFields()).toBeNull();

    localStorage.setItem("mrsheets:searchFields", "Nombre, Editorial");
    expect(getSearchFields()).toEqual(["Nombre", "Editorial"]);

    clearSearchFieldsMetadata();
  });

  it("sanitizes and migrates saved categories", () => {
    expect(sanitizeStoredCategories(null)).toEqual([]);
    expect(
      sanitizeStoredCategories([
        null,
        {
          nombre: "Cómics",
          campos: [
            { key: "__proto__", label: "Invalido", tipo: "text" },
            { key: "titulo", label: "", tipo: "unknown" },
            { key: "precio", label: "Precio", tipo: "text" },
          ],
        },
      ])
    ).toEqual([
      {
        nombre: "Cómics",
        descripcion: "",
        campos: [
          { key: "titulo", label: "titulo", description: "", tipo: "text" },
          { key: "precio", label: "Precio", description: "", tipo: "text" },
        ],
      },
    ]);

    saveCategoriesToStorage([
      {
        nombre: "Cómics",
        descripcion: "",
        campos: [
          { key: "titulo", label: "Título", description: "", tipo: "text" },
          { key: "precio", label: "Precio", description: "", tipo: "text" },
        ],
      },
    ]);
    const loaded = loadSavedCategories();
    expect(loaded[0].nombre).toBe("Cómics");
  });
});
