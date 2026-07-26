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

export const TURN_LIMIT = 3;

/* --------------------------- session transport --------------------------- */

// There is deliberately no server-side session store. Vercel routes each request to
// an arbitrary lambda instance, so a Map here — even parked on globalThis — is
// invisible to the next request and every follow-up 404s as "session expired". It
// only ever worked locally because `next dev` is one long-lived process.
//
// The browser is the one thing that survives across turns, so it holds the session
// and posts it back with each answer. That means the client can forge its own state;
// for a self-scoring practice tool that buys nothing, and it keeps the app free of a
// database. Anything multi-user or authoritative wants real storage instead.

const isMetrics = (v: unknown): v is Metrics =>
  !!v && typeof v === "object" && typeof (v as Metrics).words === "number";

function parseTurn(v: unknown): Turn | null {
  const t = v as Partial<Turn>;
  if (!t || typeof t !== "object") return null;
  if (typeof t.question !== "string" || typeof t.transcript !== "string") return null;
  if (!isMetrics(t.metrics)) return null;
  return {
    question: t.question,
    citation: t.citation ?? null,
    transcript: t.transcript,
    metrics: t.metrics,
    claims: Array.isArray(t.claims) ? t.claims : [],
  };
}

/** Returns null on anything malformed so the route can answer 400 rather than throw
 *  deep inside the report, where a missing `metrics` would surface as a bare 500. */
export function parseSession(raw: unknown): Session | null {
  if (typeof raw !== "string") return null;
  let v: unknown;
  try {
    v = JSON.parse(raw);
  } catch {
    return null;
  }
  const s = v as Partial<Session>;
  if (!s || typeof s !== "object") return null;
  if (typeof s.resumeText !== "string" || !s.resumeText.trim()) return null;
  if (typeof s.pendingQuestion !== "string") return null;
  if (!Array.isArray(s.turns) || !Array.isArray(s.usedQuotes)) return null;

  const turns: Turn[] = [];
  for (const raw of s.turns) {
    const t = parseTurn(raw);
    if (!t) return null;
    turns.push(t);
  }
  if (turns.length >= TURN_LIMIT) return null; // already finished; nothing left to answer

  return {
    resumeText: s.resumeText,
    pendingQuestion: s.pendingQuestion,
    pendingCitation: s.pendingCitation ?? null,
    turns,
    usedQuotes: s.usedQuotes.filter((q): q is string => typeof q === "string"),
  };
}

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
