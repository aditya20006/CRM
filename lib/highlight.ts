/**
 * Finds the sentences in a source that best support a profile statement, so the
 * viewer can jump straight to them. Deterministic: shared key words and numbers.
 */

const STOP = new Set(
  "the and for with that this from have has had are was were will would their they them his her him she you your our ours not but all any can its into over than then there these those what when where which who why how about after before also been being both each just more most only other such very per via off out own same too under until upon while within without should could does did doing because between during through again further once here whom some few nor".split(
    " ",
  ),
);

function stem(w: string) {
  return w.replace(/(ing|ed|es|s)$/, "");
}

export function keywords(text: string) {
  const out = new Set<string>();
  for (const raw of text.toLowerCase().match(/\$?\d[\d,.]*[km%]?|[a-z][a-z'-]+/g) ?? []) {
    const w = raw.replace(/[$,]/g, "").replace(/'s$/, "");
    if (/^\d/.test(w)) out.add(w);
    else if (w.length >= 3 && !STOP.has(w)) out.add(stem(w));
  }
  return out;
}

export interface Segment {
  text: string;
  hit: boolean;
  /** Line break after this segment. */
  br: boolean;
}

/** Splits text into sentences and marks the ones that best match the query. */
export function highlight(body: string, query: string): Segment[] {
  const want = keywords(query);
  const segs: Segment[] = [];
  for (const line of body.split("\n")) {
    const parts = line.split(/(?<=[.!?])\s+(?=[A-Z0-9"'(])/);
    parts.forEach((p, i) => segs.push({ text: p, hit: false, br: i === parts.length - 1 }));
  }
  if (!want.size) return segs;
  const scores = segs.map((s) => {
    const words = keywords(s.text);
    let n = 0;
    for (const w of words) if (want.has(w)) n += /^\d/.test(w) ? 2 : 1;
    return n;
  });
  const best = Math.max(0, ...scores);
  if (best < 2) return segs;
  // The best sentence, plus any others nearly as strong (at most three in total).
  const ranked = scores
    .map((s, i) => ({ s, i }))
    .filter((x) => x.s >= Math.max(2, best * 0.6))
    .sort((a, b) => b.s - a.s)
    .slice(0, 3);
  for (const { i } of ranked) segs[i].hit = true;
  return segs;
}
