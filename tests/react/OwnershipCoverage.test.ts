import { describe, expect, it } from "vitest";
import {
  checkOwnership,
  EmptyQueryError,
  type CatalogCheckEntry,
} from "../../shared/ownership";

const translate = (es: string) => es;

const entry = (
  id: string,
  campos: Record<string, string> | undefined,
  resumen = ""
): CatalogCheckEntry => ({
  id,
  coleccion: "Cómics",
  fila: 2,
  resumen,
  campos,
  fotoUrl: "https://example.com/cover.jpg",
});

describe("ownership coverage", () => {
  it("rejects empty queries and returns a useful empty-catalog result", () => {
    expect(() => checkOwnership({ queryText: " \n " }, translate)).toThrow(EmptyQueryError);
    expect(() => checkOwnership({}, translate)).toThrow(EmptyQueryError);

    expect(checkOwnership({ queryText: "Batman" }, translate)).toMatchObject({
      status: "not_owned",
      detectedName: "Batman",
      detectedDetails: "",
      matches: [],
    });
  });

  it("matches normalized text, accents, punctuation and catalog summary fields", () => {
    const result = checkOwnership({
      queryText: "batman año uno",
      catalog: [
        entry("exact", { Nombre: "Bátman: Año Uno" }),
        entry("summary", undefined, "Título: Superman · Número: 1"),
        entry("ocr-only", { OCR: "Batman Año Uno" }),
      ],
    }, translate);

    expect(result.status).toBe("owned");
    expect(result.matches.map((match) => match.id)).toEqual(["exact"]);
    expect(result.matches[0]).toMatchObject({
      confianza: "alta",
      fotoUrl: "https://example.com/cover.jpg",
    });

    const summary = checkOwnership({
      queryText: "superman 1",
      catalog: [entry("summary", undefined, "Título: Superman · Número: 1")],
    }, translate);
    expect(summary.matches[0]).toMatchObject({ id: "summary", confianza: "alta" });
  });

  it("honors configured search fields and ignores empty, reserved and OCR-only fields", () => {
    const catalog = [
      entry("filtered", {
        Nombre: "Batman",
        Editorial: "DC Comics",
        OCR: "Batman Año Uno",
        " ": "Batman",
        constructor: "Batman",
      }),
    ];
    expect(checkOwnership({
      queryText: "DC",
      searchFields: ["Nombre"],
      catalog,
    }, translate).status).toBe("not_owned");

    expect(checkOwnership({
      queryText: "Batman",
      searchFields: [" nombre "],
      catalog,
    }, translate).matches.map((match) => match.id)).toEqual(["filtered"]);

    expect(checkOwnership({
      queryText: "Batman",
      searchFields: ["OCR"],
      catalog: [entry("only-ocr", { OCR: "Batman" })],
    }, translate).status).toBe("not_owned");
  });

  it("handles query alternatives, stopwords, partial tokens and compact matching", () => {
    const catalog = [
      entry("long", { Nombre: "The Legend of Zelda: Tears of the Kingdom" }),
      entry("short", { Serie: "A B 12" }),
      entry("partial", { Descripción: "AmazingSpiderMan collectible" }),
    ];
    expect(checkOwnership({
      queryText: "zelda",
      extraQueries: ["  ", "Tears of the Kingdom", "zelda"],
      catalog,
    }, translate).matches.map((match) => match.id)).toContain("long");

    expect(checkOwnership({
      queryText: "a b 12",
      catalog: [catalog[1]],
    }, translate).status).toBe("owned");

    expect(checkOwnership({
      queryText: "Spider Man",
      catalog: [catalog[2]],
    }, translate).matches.map((match) => match.id)).toContain("partial");

    expect(checkOwnership({
      queryText: "totally unrelated words",
      catalog: [entry("empty", { Nombre: "", "  ": "  " })],
    }, translate).status).toBe("not_owned");
  });

  it("confirms exact barcode variants and marks incomplete barcode evidence as possible", () => {
    const exact = checkOwnership({
      queryText: "unrelated search",
      barcodes: ["9780306406157", "9780306406157", "123"],
      catalog: [entry("isbn", { Código: "978-0-306-40615-7" })],
    }, translate);
    expect(exact).toMatchObject({
      status: "owned",
      matches: [{ id: "isbn", confianza: "alta" }],
    });

    const legacyIsbn = checkOwnership({
      queryText: "unrelated",
      barcodes: ["9780306406157"],
      catalog: [entry("isbn10", { Código: "ISBN 0306406152" })],
    }, translate);
    expect(legacyIsbn.matches[0]).toMatchObject({ id: "isbn10", confianza: "alta" });

    const partial = checkOwnership({
      queryText: "unrelated",
      barcodes: ["036000291452", "9780306406157"],
      catalog: [entry("upc", { Código: "036000291452" })],
    }, translate);
    expect(partial).toMatchObject({
      status: "possible_match",
      matches: [{ id: "upc", confianza: "media" }],
    });
  });

  it("limits extra queries, ignores unusable rows and distinguishes text confidence with barcodes", () => {
    const possible = checkOwnership({
      queryText: "batman",
      barcodes: ["036000291452"],
      extraQueries: ["Batman", "Detective Comics"],
      catalog: [
        entry("text-only", { Nombre: "Batman Año Uno" }),
        entry("barcode-and-text", { Nombre: "Batman", UPC: "036000291452" }),
      ],
    }, translate);
    expect(possible.status).toBe("owned");
    expect(possible.matches[0]).toMatchObject({ id: "barcode-and-text", confianza: "alta" });
    expect(possible.matches.some((match) => match.id === "text-only")).toBe(true);

    const noActiveFields = checkOwnership({
      queryText: "anything",
      catalog: [entry("reserved", Object.fromEntries([
        ["__proto__", "anything"],
        ["constructor", "anything"],
      ]))],
    }, translate);
    expect(noActiveFields.status).toBe("not_owned");
  });

  it("returns plural explanations and caps the number of visible matches", () => {
    const result = checkOwnership({
      queryText: "Batman",
      catalog: Array.from({ length: 36 }, (_, i) =>
        entry(`item-${i}`, { Nombre: `Batman ${i}` })
      ),
    }, translate);
    expect(result.status).toBe("owned");
    expect(result.matches).toHaveLength(30);
    expect(result.explanation).toContain("30 coincidencias");
  });
});
