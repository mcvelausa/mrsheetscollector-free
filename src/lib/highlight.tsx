import type { ReactNode } from "react";

const STOPWORDS = new Set(
  "de del la las el los un una unos unas y e o u en con por para a al the of and in on".split(" ")
);

/** One char → its plain form (no accents, lower case), keeping positions. */
function plainChar(c: string): string {
  const p = c.normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase();
  return p.length === 1 ? p : c.toLowerCase().slice(0, 1) || " ";
}

/** The words searched: what was typed/read plus the barcodes. */
export function searchTerms(texts: string[]): string[] {
  const out = new Set<string>();
  for (const text of texts) {
    for (const raw of String(text ?? "").split(/[^\p{L}\p{N}]+/u)) {
      const w = [...raw].map(plainChar).join("");
      if (w.length < 2 || STOPWORDS.has(w)) continue;
      out.add(w);
    }
  }
  // Longest first, so "lip oil" doesn't stop at "li".
  return [...out].sort((a, b) => b.length - a.length);
}

/** The text with the searched words in bold (capitals and accents ignored). */
export function highlight(text: string, terms: string[]): ReactNode {
  if (!text || terms.length === 0) return text;
  const chars = [...text];
  const plain = chars.map(plainChar).join("");
  const isWordChar = (ch: string | undefined) => Boolean(ch && /[\p{L}\p{N}]/u.test(ch));
  const marked = new Array<boolean>(chars.length).fill(false);
  // The same text without spaces, dashes or dots ("AB-STORE" → "abstore"), with
  // the position of each letter in the original.
  const compactAt: number[] = [];
  let compact = "";
  for (let i = 0; i < plain.length; i++) {
    if (isWordChar(plain[i])) {
      compact += plain[i];
      compactAt.push(i);
    }
  }
  for (const term of terms) {
    // Like the search: capitals and accents don't matter, and words of 3 or
    // more letters are found inside other words too ("oil" in "LIPOIL").
    let from = 0;
    for (;;) {
      const at = plain.indexOf(term, from);
      if (at < 0) break;
      from = at + 1;
      // Two letters ("de", "xl") only as a whole word.
      if (term.length <= 2 && (isWordChar(plain[at - 1]) || isWordChar(plain[at + term.length]))) continue;
      for (let i = at; i < at + term.length; i++) marked[i] = true;
    }
    // "abstore" in "AB-STORE", "8410 0764" in "84100764".
    if (term.length >= 4) {
      const t = term.replace(/[^\p{L}\p{N}]/gu, "");
      let cf = 0;
      for (;;) {
        const at = compact.indexOf(t, cf);
        if (at < 0) break;
        cf = at + 1;
        for (let i = compactAt[at]; i <= compactAt[at + t.length - 1]; i++) marked[i] = true;
      }
    }
  }
  const parts: ReactNode[] = [];
  let i = 0;
  while (i < chars.length) {
    const bold = marked[i];
    let j = i;
    while (j < chars.length && marked[j] === bold) j++;
    const piece = chars.slice(i, j).join("");
    parts.push(
      bold ? (
        <strong key={i} className="font-semibold text-stone-950 bg-amber-100/70 rounded-sm">
          {piece}
        </strong>
      ) : (
        piece
      )
    );
    i = j;
  }
  return parts;
}

/** "Nombre: x · Stock: 3": bold only in the values, not in the column names. */
export function highlightSummary(summary: string, terms: string[]): ReactNode {
  if (terms.length === 0) return summary;
  return summary.split(" · ").map((seg, k) => {
    const colon = seg.indexOf(": ");
    const body =
      colon > 0 ? (
        <>
          {seg.slice(0, colon + 2)}
          {highlight(seg.slice(colon + 2), terms)}
        </>
      ) : (
        highlight(seg, terms)
      );
    return (
      <span key={k}>
        {k > 0 && " · "}
        {body}
      </span>
    );
  });
}
