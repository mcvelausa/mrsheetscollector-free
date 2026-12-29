import { describe, expect, it } from "vitest";
import { checkOwnership, EmptyQueryError, type CatalogCheckEntry } from "../../shared/ownership";

const es = (s: string, _en: string) => s;
const en = (_s: string, e: string) => e;

describe("shared/ownership deep branch coverage", () => {
  it("throws EmptyQueryError in Spanish and English when queryText is missing or blank", () => {
    expect(() => checkOwnership({}, es)).toThrow(EmptyQueryError);
    expect(() => checkOwnership({ queryText: "   " }, en)).toThrow(/Type the product name/);
  });

  it("returns not_owned when catalog is empty or undefined", () => {
    const resEs = checkOwnership({ queryText: "Batman", catalog: [] }, es);
    expect(resEs.status).toBe("not_owned");
    expect(resEs.explanation).toContain("Todavía no hay productos");

    const resEn = checkOwnership({ queryText: "Batman" }, en);
    expect(resEn.status).toBe("not_owned");
    expect(resEn.explanation).toContain("There are no products");
  });

  it("handles ISBN-13 (978 with X check digit, numeric check digit, and 979), UPC-12, leading zeros, short/all-zero codes, and partial barcode mismatches", () => {
    // 9780804429573 -> ISBN-10 080442957X (check digit 10 => 'X')
    // 9780306406157 -> ISBN-10 0306406152 (numeric check digit)
    // 9791032305690 -> 979 ISBN-13 (no ISBN-10 generated)
    const catalog: CatalogCheckEntry[] = [
      {
        id: "isbn-x",
        coleccion: "Libros",
        fila: 2,
        resumen: "Libro X",
        campos: { ISBN: "080442957X", Nombre: "Libro clásico" },
      },
      {
        id: "upc-item",
        coleccion: "Figuras",
        fila: 3,
        resumen: "Figura",
        campos: { EAN: "0036000291452", SKU: "ABC-12345-Z", Nombre: "Figura coleccionable" },
      },
      {
        id: "partial-item",
        coleccion: "Figuras",
        fila: 4,
        resumen: "Otra variante",
        campos: { EAN: "036000291452", Nombre: "Variante incompleta" },
      },
    ];

    // Match ISBN-10 'X' via 978 ISBN-13
    const hitIsbnX = checkOwnership(
      {
        queryText: "Desconocido",
        barcodes: ["123", "00000000", "978-0-8044-2957-3"],
        catalog,
      },
      es
    );
    expect(hitIsbnX.status).toBe("owned");
    expect(hitIsbnX.matches[0]?.id).toBe("isbn-x");

    // Match both UPC-12 + alphanumeric SKU on upc-item (alta), while partial-item only matches UPC-12 (media)
    const multiCode = checkOwnership(
      {
        queryText: "Figura coleccionable",
        barcodes: ["360002914520".slice(0, 0) || "036000291452", "abc-12345-z", "9791032305690".slice(0, 0)],
        catalog,
      },
      en
    );
    expect(multiCode.status).toBe("owned");
    const alta = multiCode.matches.find((m) => m.id === "upc-item");
    const media = multiCode.matches.find((m) => m.id === "partial-item");
    expect(alta?.confianza).toBe("alta");
    expect(alta?.motivo).toContain("Same barcodes");
    expect(media?.confianza).toBe("media");
    expect(media?.motivo).toContain("matches, but not");

    // 978 numeric ISBN-10 and 979 ISBN-13
    const res979 = checkOwnership(
      {
        queryText: "NoExiste",
        barcodes: ["9780306406157", "9791032305690"],
        catalog,
      },
      es
    );
    expect(res979.status).toBe("not_owned");
  });

  it("parses resumen fallback when campos is empty, filters OCR/searchFields/reserved keys, and scores stopword, compact, numeric, and partial queries", () => {
    const catalog: CatalogCheckEntry[] = [
      {
        id: "resumen-1",
        coleccion: "Cómics",
        fila: 2,
        resumen: "Título: Spider-Man 12 · OCR: texto ignorado · Etiqueta suelta · __proto__: bad",
        campos: {},
        fotoUrl: "https://example.com/spidey.jpg",
      },
      {
        id: "resumen-2",
        coleccion: "Manga",
        fila: 5,
        resumen: "Título: Dragon Ball · Autor: Toriyama · Texto leído: ruido",
      },
      {
        id: "punctuation-only",
        coleccion: "Otros",
        fila: 6,
        resumen: "Notas: ---",
        campos: { Notas: "---", constructor: "ignored" },
      },
      {
        id: "empty-item",
        coleccion: "Otros",
        fila: 7,
        resumen: "",
      },
    ];

    // Compact phrase match ("spiderman") + extraQueries + numeric token ("12")
    const compactHit = checkOwnership(
      {
        queryText: "spiderman 12",
        extraQueries: ["   ", "Dragon Ball"],
        catalog,
      },
      es
    );
    expect(compactHit.status).toBe("owned");
    expect(compactHit.matches.length).toBe(2);
    expect(compactHit.explanation).toContain("encontraron 2 coincidencias");

    // Stopword-only query ("el de la") falls back to rawTokens
    const stopwordOnly = checkOwnership(
      {
        queryText: "de la",
        catalog: [
          {
            id: "sw",
            coleccion: "Libros",
            fila: 1,
            resumen: "Título: El Señor de la Noche",
          },
        ],
      },
      en
    );
    expect(stopwordOnly.status).toBe("owned");
    expect(stopwordOnly.explanation).toContain("Found 1 match");

    // Partial match (2 of 4 tokens) -> possible_match ("media")
    const partial = checkOwnership(
      {
        queryText: "Dragon Ball Edicion Limitada",
        searchFields: ["Título", "Autor"],
        catalog,
      },
      en
    );
    expect(partial.status).toBe("possible_match");
    expect(partial.matches[0]?.confianza).toBe("media");

    // Below partialThreshold (1 of 4 tokens) -> skipped -> not_owned
    const belowThreshold = checkOwnership(
      {
        queryText: "Dragon Zorro Galaxia Infinita",
        searchFields: ["Título"],
        catalog,
      },
      en
    );
    expect(belowThreshold.status).toBe("not_owned");
    expect(belowThreshold.explanation).toContain("No matches were found");
  });
});
