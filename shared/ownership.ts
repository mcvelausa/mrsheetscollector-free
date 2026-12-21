/**
 * "¿Lo tengo?": plain text and barcode search over the catalog rows, no AI
 * and no internet. Used by the server (/api/check-ownership) and, when the
 * server can't be reached, by the browser itself.
 */

export interface CatalogCheckEntry {
  id: string;
  coleccion: string;
  baseColeccion?: string;
  fila: number;
  resumen: string;
  campos?: Record<string, string>;
  fotoUrl?: string;
}

export interface CheckOwnershipInput {
  queryText?: string;
  /** Extra search phrases (e.g. alternatives read from a photo). */
  extraQueries?: string[];
  /** Barcodes read from the photo (EAN-13, UPC, Code 128…): exact match. */
  barcodes?: string[];
  /** Only these columns are searched ("Buscar por"); empty = all of them. */
  searchFields?: string[];
  catalog?: CatalogCheckEntry[];
}

export interface CheckOwnershipOutput {
  status: "owned" | "possible_match" | "not_owned";
  detectedName: string;
  detectedDetails: string;
  explanation: string;
  matches: Array<{
    id: string;
    coleccion: string;
    fila: number;
    confianza: "alta" | "media";
    motivo: string;
    resumen: string;
    fotoUrl: string;
  }>;
}

/** Picks the Spanish or English text. */
export type Translate = (es: string, en: string) => string;

/** The query is empty: nothing to search. */
export class EmptyQueryError extends Error {}

const MAX_CATALOG_ENTRIES = 10_000;
const MAX_FIELDS_PER_ITEM = 60;
const MAX_QUERY_LENGTH = 400;
const MAX_TOKENS_PER_QUERY = 24;

export function checkOwnership(body: CheckOwnershipInput, L: Translate): CheckOwnershipOutput {
  const queryText = String(body?.queryText ?? "").trim().slice(0, MAX_QUERY_LENGTH);
  const catalog = Array.isArray(body?.catalog) ? body.catalog.slice(0, MAX_CATALOG_ENTRIES) : [];
  if (!queryText) {
    throw new EmptyQueryError(
      L(
        "Escribe el nombre del producto (o sube una foto) para comprobar si lo tienes.",
        "Type the product name (or upload a photo) to check whether you have it."
      )
    );
  }

  const normalizeSearchText = (str: string): string =>
    String(str ?? "")
      // NFKD also folds stylized/full-width letters, ligatures and º/ª.
      .normalize("NFKD")
      .toLowerCase()
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/ß/g, "ss")
      .replace(/[#/_.,:;()\[\]{}"'!?¡¿-]+/g, " ")
      .replace(/\s+/g, " ")
      .trim();

  const SEARCH_STOPWORDS = new Set([
    "de",
    "del",
    "la",
    "las",
    "el",
    "los",
    "un",
    "una",
    "unos",
    "unas",
    "y",
    "e",
    "o",
    "u",
    "en",
    "con",
    "por",
    "para",
    "a",
    "al",
    "the",
    "of",
    "and",
    "in",
    "on",
  ]);

  // Pure text search over the sheets: no AI involved. Photo searches first
  // call /api/read-photo-text and then come here with the text read.
  const detectedName = queryText || L("Producto", "Product");
  const detectedDetails = "";
  // Barcode → every way it may be written in a sheet: as is, without
  // leading zeros, UPC-A ↔ EAN-13 (leading 0) and the old ISBN-10.
  const barcodeVariants = new Map<string, string>();
  for (const raw of Array.isArray(body.barcodes) ? body.barcodes.slice(0, 6) : []) {
    const raw0 = String(raw ?? "").toUpperCase().replace(/[^0-9A-Z]/g, "");
    if (raw0.length < 6) continue;
    // 0724… and 724… are the same code.
    const code = /^\d+$/.test(raw0) ? raw0.replace(/^0+/, "") : raw0;
    if (code.length < 6) continue;
    const add = (v: string) => v.length >= 6 && barcodeVariants.set(v, code);
    add(raw0);
    add(code);
    if (/^\d+$/.test(code)) {
      add(code.replace(/^0+/, ""));
      if (code.length === 12) add(`0${code}`);
      if (code.length === 13 && /^97[89]/.test(code)) {
        const body9 = code.slice(3, 12);
        const sum = body9.split("").reduce((acc, d, i) => acc + Number(d) * (10 - i), 0);
        const c = (11 - (sum % 11)) % 11;
        if (code.startsWith("978")) add(body9 + (c === 10 ? "X" : String(c)));
      }
    }
  }
  /** Different codes read from the photo (each one must be in the row). */
  const requestedCodes = [...new Set(barcodeVariants.values())];
  const compactCode = (v: string) => String(v ?? "").toUpperCase().replace(/[^0-9A-Z]/g, "");

  const extraQueries = (Array.isArray(body.extraQueries) ? body.extraQueries : [])
    .map((q) => String(q ?? "").trim().slice(0, MAX_QUERY_LENGTH))
    .filter(Boolean)
    .slice(0, 5);
  if (catalog.length === 0) {
    return {
      status: "not_owned",
      detectedName,
      detectedDetails,
      explanation:
        L(
          "Todavía no hay productos registrados en tus colecciones dentro de la carpeta MrSheetsCollector.",
          "There are no products saved in your collections in the MrSheetsCollector folder yet."
        ),
      matches: [],
    };
  }

  // Every column of every row is searched, except the OCR text: it is the
  // raw text read from a photo and would match almost anything.
  const OCR_COLUMN = /^\s*(ocr|texto\s*le[ií]do)\b/i;
  // "Buscar por" (⚙ Administración): only the columns listed there. Names
  // match ignoring capitals, accents and extra spaces.
  const headerKey = (h: string) =>
    String(h ?? "").normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/\s+/g, " ").trim();
  const onlyFields = new Set(
    (Array.isArray(body.searchFields) ? body.searchFields.slice(0, 80) : []).map(headerKey).filter(Boolean)
  );
  const isSearched = (label: string) =>
    !OCR_COLUMN.test(label) && (onlyFields.size === 0 || onlyFields.has(headerKey(label)));
  const getSearchableView = (
    item: CatalogCheckEntry
  ): {
    searchableCampos: Record<string, string>;
    hasActiveFields: boolean;
  } => {
    const campos: Record<string, string> = Object.create(null) as Record<string, string>;
    const isReservedKey = (k: string) =>
      k === "__proto__" || k === "constructor" || k === "prototype";
    if (item.campos && typeof item.campos === "object" && Object.keys(item.campos).length > 0) {
      for (const [k, v] of Object.entries(item.campos).slice(0, MAX_FIELDS_PER_ITEM)) {
        const trimmedKey = k.trim().slice(0, 120);
        if (!trimmedKey || isReservedKey(trimmedKey) || !isSearched(trimmedKey)) continue;
        const cleanVal = String(v ?? "").trim().slice(0, 1500);
        if (cleanVal) campos[trimmedKey] = cleanVal;
      }
    } else {
      for (const seg of String(item.resumen ?? "").slice(0, 4000).split(" · ").slice(0, MAX_FIELDS_PER_ITEM)) {
        const colonIdx = seg.indexOf(":");
        if (colonIdx > 0) {
          const label = seg.slice(0, colonIdx).trim().slice(0, 120);
          if (!label || isReservedKey(label) || !isSearched(label)) continue;
          campos[label] = seg.slice(colonIdx + 1).trim().slice(0, 1500);
        } else if (seg.trim() && onlyFields.size === 0) {
          campos["Campo"] = seg.trim().slice(0, 1500);
        }
      }
    }
    return {
      searchableCampos: campos,
      hasActiveFields: Object.keys(campos).length > 0,
    };
  };

  const searchableViewById = new Map(
    catalog.map((item) => [item.id, getSearchableView(item)])
  );

  // Search across all catalog items and all their columns
  const queryVariants = Array.from(
    new Set(
      [
        queryText,
        ...extraQueries,
      ]
        .map((q) => q.trim())
        .filter(Boolean)
    )
  );

  interface ScoredCatalogMatch {
    item: CatalogCheckEntry;
    score: number;
    confianza: "alta" | "media";
    matchedFields: string[];
    motivo: string;
  }

  const tokenMatchesText = (
    token: string,
    norm: string,
    compact: string,
    words: Set<string>
  ): boolean => {
    if (!token) return false;
    if (token.length <= 2 || /^\d+$/.test(token)) {
      return words.has(token);
    }
    return (
      norm.includes(token) ||
      (token.length >= 4 && compact.includes(token))
    );
  };

  const scoreItem = (item: CatalogCheckEntry): ScoredCatalogMatch | null => {
    const view = searchableViewById.get(item.id);
    if (!view || !view.hasActiveFields) return null;

    const fieldEntries: Array<{
      label: string;
      norm: string;
      compact: string;
      words: Set<string>;
    }> = [];

    for (const [k, v] of Object.entries(view.searchableCampos)) {
      const norm = normalizeSearchText(v);
      if (!norm) continue;
      fieldEntries.push({
        label: k,
        norm,
        compact: norm.replace(/\s+/g, ""),
        words: new Set(norm.split(" ").filter(Boolean)),
      });
    }

    if (fieldEntries.length === 0) return null;

    const fullNorm = normalizeSearchText(
      Object.values(view.searchableCampos).join(" ")
    );
    const fullCompact = fullNorm.replace(/\s+/g, "");
    const fullWords = new Set(fullNorm.split(" ").filter(Boolean));

    let best: ScoredCatalogMatch | null = null;

    // Barcodes: the product is the same only if this row has EVERY code
    // read (EAN13 and CODE128). One different code = another product.
    if (barcodeVariants.size > 0) {
      const codeFields: string[] = [];
      const matchedCodes = new Set<string>();
      for (const [label, value] of Object.entries(view.searchableCampos)) {
        // The whole cell, or the code inside it ("ISBN: 978-84-…",
        // "código interno ABC-12345-Z"), ignoring spaces and dashes.
        const cell = compactCode(value);
        let hit = false;
        for (const [variant, code] of barcodeVariants) {
          if (cell === variant || (variant.length >= 8 && cell.includes(variant))) {
            matchedCodes.add(code);
            hit = true;
          }
        }
        if (hit) codeFields.push(label);
      }
      const missing = requestedCodes.filter((c) => !matchedCodes.has(c));
      if (matchedCodes.size > 0 && missing.length === 0) {
        best = {
          item,
          score: 1000,
          confianza: "alta",
          matchedFields: codeFields,
          motivo: L(
            `Mismos códigos de barras (${[...matchedCodes].join(", ")}) en: ${codeFields.join(", ")}`,
            `Same barcodes (${[...matchedCodes].join(", ")}) in: ${codeFields.join(", ")}`
          ),
        };
      } else if (matchedCodes.size > 0) {
        best = {
          item,
          score: 500,
          confianza: "media",
          matchedFields: codeFields,
          motivo: L(
            `Coincide ${[...matchedCodes].join(", ")}, pero no ${missing.join(", ")}: puede ser otro producto`,
            `${[...matchedCodes].join(", ")} matches, but not ${missing.join(", ")}: it may be another product`
          ),
        };
      }
    }

    for (const variant of queryVariants) {
      const qNorm = normalizeSearchText(variant);
      if (!qNorm) continue;
      const qCompact = qNorm.replace(/\s+/g, "");
      const rawTokens = qNorm.split(" ").filter(Boolean).slice(0, MAX_TOKENS_PER_QUERY);
      const meaningful = rawTokens.filter((t) => !SEARCH_STOPWORDS.has(t));
      const tokens = meaningful.length > 0 ? meaningful : rawTokens;
      if (tokens.length === 0) continue;

      const phraseMatch =
        fullNorm.includes(qNorm) ||
        (qCompact.length >= 4 && fullCompact.includes(qCompact));

      let matchedTokenCount = 0;
      for (const tok of tokens) {
        if (tokenMatchesText(tok, fullNorm, fullCompact, fullWords)) {
          matchedTokenCount += 1;
        }
      }

      if (matchedTokenCount === 0 && !phraseMatch) continue;

      const matchedFieldsSet = new Set<string>();
      for (const fe of fieldEntries) {
        if (
          fe.norm.includes(qNorm) ||
          (qCompact.length >= 4 && fe.compact.includes(qCompact)) ||
          tokens.some((tok) =>
            tokenMatchesText(tok, fe.norm, fe.compact, fe.words)
          )
        ) {
          matchedFieldsSet.add(fe.label);
        }
      }
      const matchedFields = Array.from(matchedFieldsSet);

      const allTokensMatched = matchedTokenCount === tokens.length;
      const partialThreshold =
        matchedTokenCount >= 2 ||
        (tokens.length === 1 && matchedTokenCount === 1) ||
        (tokens.length >= 3 && matchedTokenCount / tokens.length >= 0.5);

      if (!phraseMatch && !allTokensMatched && !partialThreshold) {
        continue;
      }

      // With barcodes read, only the codes can confirm the product.
      const confianza: "alta" | "media" =
        (phraseMatch || allTokensMatched) && barcodeVariants.size === 0 ? "alta" : "media";
      const score =
        (phraseMatch ? 120 : allTokensMatched ? 75 : 20) +
        matchedTokenCount * 12 +
        matchedFields.length * 4;

      const motivo =
        matchedFields.length > 0
          ? L(
              `Coincide por texto en: ${matchedFields.join(", ")}`,
              `Text match in: ${matchedFields.join(", ")}`
            )
          : L("Coincidencia de texto en tus colecciones", "Text match in your collections");

      if (!best || score > best.score) {
        best = { item, score, confianza, matchedFields, motivo };
      }
    }

    return best;
  };

  const deterministicMatches: ScoredCatalogMatch[] = [];
  for (const item of catalog) {
    const scored = scoreItem(item);
    if (scored) {
      deterministicMatches.push(scored);
    }
  }
  deterministicMatches.sort((a, b) => b.score - a.score);

  const mergedMap = new Map<
    string,
    {
      id: string;
      coleccion: string;
      fila: number;
      confianza: "alta" | "media";
      motivo: string;
      resumen: string;
      fotoUrl: string;
      score: number;
    }
  >();

  // Merge deterministic full-text matches so no description/field match is ever missed
  for (const dm of deterministicMatches.slice(0, 40)) {
    const existing = mergedMap.get(dm.item.id);
    if (existing) {
      if (dm.confianza === "alta" && existing.confianza !== "alta") {
        existing.confianza = "alta";
      }
      if (dm.score > existing.score) {
        existing.score = dm.score;
      }
    } else {
      mergedMap.set(dm.item.id, {
        id: dm.item.id,
        coleccion: dm.item.coleccion,
        fila: dm.item.fila,
        confianza: dm.confianza,
        motivo: dm.motivo,
        resumen: dm.item.resumen,
        fotoUrl: dm.item.fotoUrl || "",
        score: dm.score,
      });
    }
  }

  const finalMatches = Array.from(mergedMap.values())
    .sort((a, b) => {
      if (a.confianza !== b.confianza) {
        return a.confianza === "alta" ? -1 : 1;
      }
      return b.score - a.score;
    })
    .slice(0, 30)
    .map(({ score: _score, ...rest }) => rest);

  let finalStatus: "owned" | "possible_match" | "not_owned" = "not_owned";
  if (finalMatches.some((m) => m.confianza === "alta")) {
    finalStatus = "owned";
  } else if (finalMatches.length > 0) {
    finalStatus = "possible_match";
  }

  const matchedCollections = Array.from(
    new Set(finalMatches.map((m) => m.coleccion))
  );

  let finalExplanation = "";
  if (finalMatches.length > 0) {
    const cols = matchedCollections.join(", ");
    const n = finalMatches.length;
    finalExplanation = L(
      `Se ${
        n === 1 ? "encontró 1 coincidencia" : `encontraron ${n} coincidencias`
      } en tus colecciones (${cols}) buscando en todos los campos y descripciones.`,
      `Found ${n === 1 ? "1 match" : `${n} matches`} in your collections (${cols}) searching every field and description.`
    );
  } else if (!finalExplanation) {
    finalExplanation =
      L(
        "No se encontraron coincidencias en tus colecciones registradas.",
        "No matches were found in your saved collections."
      );
  }

  return {
    status: finalStatus,
    detectedName,
    detectedDetails,
    explanation: finalExplanation,
    matches: finalMatches,
  };
}
