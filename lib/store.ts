import type { Metrics } from "./metrics";

/** Extracted between turns. `sourceQuote` is a validated exact substring of the
 *  source text; `quoteForSpeech` is the same fragment with the stumbles stripped,
 *  because reading someone's "umm, we, we built" back to them sounds like mockery. */
export type Claim = {
  source: "resume" | "spoken";
  sourceQuote: string;
  quoteForSpeech: string;
  kind: "system" | "technology" | "ownership" | "metric" | "decision";
  markers: string[];
  grillScore: number;
};

/** What the UI shows next to the question so the reasoning is legible on stage. */
export type Citation = {
  source: "resume" | "spoken";
  quote: string;
  markers: string[];
  quoted: boolean; // false when we fell back to the no-quote form
};

export type Turn = {
  question: string;
  citation: Citation | null;
  transcript: string;
  metrics: Metrics;
  claims: Claim[];
};

export type Session = {
  resumeText: string;
  pendingQuestion: string;
  pendingCitation: Citation | null;
  turns: Turn[];
  /** Verbatim fragments already read back to them. Kept as SOURCE quotes, not the cleaned
   *  speech versions — comparing "you measured p99" against "we we measured p99" never
   *  matches, and turn 3 would re-quote turn 2. */
  usedQuotes: string[];
};

// Attached to globalThis on purpose: Next's dev server hot-reloads modules and a
// plain module-level Map would silently reset mid-session.
const g = globalThis as unknown as { __sessions?: Map<string, Session> };
export const sessions = (g.__sessions ??= new Map<string, Session>());

export const TURN_LIMIT = 3;

/* --------------------------- quote validation --------------------------- */

/** Loose enough to survive punctuation and spacing drift, strict enough that a
 *  paraphrase fails. A paraphrase presented as a quote is the easiest thing for a
 *  judge to catch, so this is enforced, not merely requested in the prompt. */
export const normQuote = (s: string) =>
  s
    .toLowerCase()
    .replace(/[*_`#]/g, "")
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();

export function quoteIsReal(quote: string, source: string): boolean {
  const q = normQuote(quote);
  if (!q || q.split(" ").length < 2) return false;
  if (q.split(" ").length > 12) return false; // quote hygiene: max 12 words
  return normQuote(source).includes(q);
}

/** True if two quotes refer to the same fragment — used to stop turn 3 re-quoting turn 2. */
export function sameQuote(a: string, b: string): boolean {
  const [x, y] = [normQuote(a), normQuote(b)];
  return !!x && !!y && (x.includes(y) || y.includes(x));
}
