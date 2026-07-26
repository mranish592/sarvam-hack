// Claim extraction, grill scoring and selection — in CODE, not with an LLM.
//
// Why: the follow-up question used to cost one `sarvam-105b` call per turn, and that call
// was 20–33s of the ~30s turn. But the spec (Part 1) defines all five grill markers as
// literal keyword patterns and all the follow-up questions as templates, so none of this
// ever needed a model. Doing it here makes a turn STT → template → TTS ≈ 4.6s.
//
// The other half of the win is correctness: a quote sliced out of the transcript is an
// exact substring BY CONSTRUCTION. It cannot be a paraphrase, so the regenerate-and-
// revalidate loop the LLM needed is gone. `quoteIsReal` is still asserted at the end as a
// cheap net, not as a gate we expect to trip.

import { normQuote, quoteIsReal, sameQuote, type Claim } from "./store";

/* ------------------------------ vocabularies ------------------------------ */

// Named technologies. Presence alone doesn't make a claim `technology` — see KIND order.
const TECH = [
  "kafka", "rabbitmq", "sqs", "kinesis", "pubsub", "redis", "memcached", "postgres",
  "postgresql", "mysql", "mongodb", "dynamodb", "cassandra", "elasticsearch", "opensearch",
  "clickhouse", "snowflake", "bigquery", "spark", "airflow", "flink", "hadoop", "kubernetes",
  "k8s", "docker", "terraform", "ansible", "jenkins", "argo", "istio", "nginx", "envoy",
  "graphql", "grpc", "rest", "websocket", "lambda", "s3", "ec2", "aws", "gcp", "azure",
  "react", "nextjs", "node", "django", "flask", "rails", "spring", "golang", "kotlin",
  "rust", "typescript", "python", "java", "scala", "prometheus", "grafana", "datadog",
  "sentry", "temporal", "celery", "varnish", "cloudflare", "stripe", "razorpay",
];

// Fires `vague_ownership`. Straight from the spec table.
const VAGUE = [
  "\\bwe\\b", "\\bwe'?re\\b", "\\bwe'?ve\\b", "\\bus\\b", "\\bour\\b",
  "was involved in", "were involved in", "helped with", "helped out",
  "part of the team", "worked on it together", "the team was",
];

// Fires `hedged`. Hedges are NOT stripped from quoteForSpeech — the turn-3 hedge
// question ("what would you check to be sure?") needs the hedge audible.
const HEDGE = [
  "i think", "i guess", "i believe", "i'?d say", "sort of", "kind of", "probably",
  "maybe", "mostly", "more or less", "pretty much", "i suppose", "not sure",
  "don'?t remember", "something like",
];

// Fires `unquantified` when no digit sits in the same clause.
const IMPROVEMENT = [
  "improved", "improve", "reduced", "reduce", "increased", "decreased", "optimi[sz]ed",
  "faster", "slower", "better", "cut", "boosted", "sped up", "brought down", "dropped",
  "grew", "scaled", "a lot", "significantly", "quite a bit", "massively", "much better",
];

// Fires `unsupported_scale` when no digit sits in the same clause.
const SCALE = [
  "millions? of", "billions? of", "thousands? of", "lakhs?", "crores?", "at scale",
  "high scale", "large scale", "web scale", "huge (?:traffic|volume|load|scale)",
  "high (?:traffic|volume|throughput|load)", "massive (?:traffic|volume|scale)",
  "peak traffic", "tons of",
];

// Suppresses `unexplained_tech`: the clause already says what the technology DOES.
const MECHANISM = [
  "because", "so that", "in order to", "which (?:meant|let|allowed|gave)", "handles?",
  "handled", "handling", "buffers?", "buffered", "partitions?", "partitioned", "shard",
  "sharded", "guarantees?", "ordering", "replicat", "retr(?:y|ies|ied)", "dedup",
  "back ?pressure", "fan ?out", "persists?", "persisted", "durab", "idempoten",
  "it was doing", "it does", "throughput of", "consumer group", "offset",
];

// A counterfactual isn't a claim about what happened, so it isn't grillable: pushing on
// "we probably could have measured it better" gets you a hypothetical, not a fact.
const COUNTERFACTUAL = ["(?:could|would|should|might)(?:'ve| have| of)", "if we had", "if i had"];

const OWNERSHIP_VERB = [
  "\\bi owned\\b", "\\bi built\\b", "\\bi led\\b", "\\bi wrote\\b", "\\bi designed\\b",
  "\\bi implemented\\b", "\\bi ran\\b", "\\bi managed\\b", "\\bi handled\\b",
  "\\bi was\\b", "\\bi did\\b", "\\bmy\\b", "owned", "built", "\\bled\\b", "wrote",
  "designed", "implemented", "managed", "involved in", "helped", "worked on",
  "responsible for", "\\bmine\\b",
];

// Ordinary engineering verbs. Without these the substance filter throws away real claims
// — "we started with a proof of concept" names no technology and no metric, and is still
// exactly the kind of sentence this interview exists to push on.
const ACTION_VERB = [
  "started", "migrated", "shipped", "launched", "fixed", "refactored", "rewrote", "wrote",
  "deployed", "tested", "integrated", "added", "removed", "set up", "rolled out",
  "monitored", "debugged", "reviewed", "measured", "moved", "split", "merged", "serve",
  "served", "handles", "handled", "supported", "maintained", "automated", "configured",
];

const DECISION = [
  "decided", "chose", "chosen", "picked", "went with", "instead of", "rather than",
  "trade ?off", "the reason we", "we opted", "settled on",
];

const SYSTEM_NOUN = [
  "service", "services", "pipeline", "system", "platform", "api", "apis",
  "database", "db", "architecture", "monolith", "microservice",
  "microservices", "backend", "frontend", "infra", "infrastructure", "cluster", "jobs?",
  "cron", "queue", "cache", "endpoint", "migration", "bottleneck", "traffic", "load",
  "users?", "requests?", "events?", "logs?", "index", "quer(?:y|ies)", "schema",
  "deploys?", "releases?", "tests?", "bugs?", "incidents?", "outages?", "rollout",
  "teams?", "proof of concept", "poc", "prototype", "feature", "features", "codebase",
];

const METRIC_NOUN = [
  "latency", "p99", "p95", "p50", "throughput", "qps", "rps", "uptime", "downtime",
  "error rate", "conversion", "revenue", "cost", "load time", "response time",
  "deploy frequency", "coverage", "milliseconds?", "ms", "seconds?", "percent", "numbers?",
  "baseline", "performance", "scale",
];

// Dropped from quoteForSpeech. Fillers and restarts only — never hedges (spec Part 1,
// quote hygiene: "clean for speech, verbatim for scoring").
const FILLER_PHRASE = /\b(?:umm+|um|uh+|ah+|aah|er+|erm|hmm+|matlab|basically|actually|i mean|you know|like)\b/gi;

// Trimmed off the FRONT of a quote: discourse noise a person didn't mean to say. Nothing
// grammatical is trimmed here — cutting the leading "it was" off "it was kind of a
// bottleneck" leaves a dangling predicate that can't be read back to anyone.
const LEAD_TRIM = new Set([
  "so", "and", "but", "or", "then", "yeah", "yes", "no", "okay", "ok", "well", "right",
  "umm", "um", "uh", "ah", "aah", "er", "erm", "hmm", "matlab", "basically", "actually",
  "like", "just", "also", "because", "that", "which",
]);

// Trimmed off the END, where a function word means the fragment is visibly cut off.
const TRAIL_TRIM = new Set([
  ...LEAD_TRIM,
  "the", "a", "an", "my", "our", "their", "its", "of", "to", "in", "on", "at", "for",
  "with", "is", "was", "were", "it", "i", "we",
]);

// Word-bounded on purpose: an unbounded "cut" matches "executed", and an unbounded "ms"
// matches "systems". Entries that already carry \b just get a redundant one.
const any = (parts: string[]) => new RegExp(`\\b(?:${parts.join("|")})\\b`, "i");

const RE = {
  tech: new RegExp(`\\b(?:${TECH.join("|")})\\b`, "i"),
  // A quote has to be ABOUT something. Without this, speech throws up fragments like
  // "sort of the team" — grammatical, marker-bearing, and worthless to ask about.
  substance: any([
    ...TECH, ...METRIC_NOUN, ...SYSTEM_NOUN, ...IMPROVEMENT, ...SCALE, ...OWNERSHIP_VERB,
    ...ACTION_VERB, ...DECISION,
  ]),
  vague: any(VAGUE),
  hedge: any(HEDGE),
  improvement: any(IMPROVEMENT),
  scale: any(SCALE),
  mechanism: any(MECHANISM),
  counterfactual: any(COUNTERFACTUAL),
  // Something has to be ASSERTED. Speech leaves behind dangling predicates — a comma in
  // "Kafka was, kind of a bottleneck" yields "kind of a bottleneck", which is
  // marker-bearing and substantive and still impossible to read back to anyone.
  subject: /\b(?:i|we|you|it|they|he|she)\b/i,
  verb: /\b(?:is|was|were|are|am|been|has|had|have|do|does|did|don'?t|didn'?t|\p{L}+ed)\b/iu,
  ownership: any([...OWNERSHIP_VERB, ...ACTION_VERB]),
  decision: any(DECISION),
  system: any(SYSTEM_NOUN),
  metric: any(METRIC_NOUN),
  digit: /\d/,
};

/* ----------------------------- tokenisation ------------------------------ */

type Tok = { lower: string; start: number; end: number };

// Offsets are kept so every quote can be sliced straight out of the original string.
// "p99", "40%" and "3x" stay single tokens; a "." is never part of a token.
function tokenise(text: string): Tok[] {
  const out: Tok[] = [];
  const re = /[\p{L}\p{N}][\p{L}\p{N}'’%]*/gu;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    out.push({ lower: m[0].toLowerCase(), start: m.index, end: m.index + m[0].length });
  }
  return out;
}

// "because" is deliberately NOT a boundary: it is the mechanism connector, and splitting
// on it would strand "we used Kafka" from "it guarantees ordering" and fire
// `unexplained_tech` on a claim they actually explained. Same for "so that".
const BOUNDARY_WORD = new Set(["and", "but", "so", "or", "then"]);

const isBoundary = (toks: Tok[], i: number) =>
  BOUNDARY_WORD.has(toks[i].lower) && !(toks[i].lower === "so" && toks[i + 1]?.lower === "that");

/**
 * Split into clause-sized spans. A boundary is either punctuation between two words or a
 * coordinating conjunction — the same places a person would pause. Clauses are the unit
 * markers are tested against; the quote is a trimmed window inside one.
 */
function clauses(text: string, toks: Tok[]): Tok[][] {
  const out: Tok[][] = [];
  let cur: Tok[] = [];
  for (let i = 0; i < toks.length; i++) {
    const gap = i === 0 ? "" : text.slice(toks[i - 1].end, toks[i].start);
    // A comma between two identical words is a stutter, not a clause break — "involved in
    // the, the Kafka side" is one claim. Splitting there would strand the subject and lose
    // the vague_ownership marker that the fragment is carrying.
    const stutter = i > 0 && toks[i].lower === toks[i - 1].lower;
    const conj = isBoundary(toks, i);
    if (!stutter && (/[.,;:?!—–…]/.test(gap) || conj) && cur.length) {
      out.push(cur);
      cur = [];
    }
    if (conj) continue; // the conjunction itself starts nothing
    cur.push(toks[i]);
  }
  if (cur.length) out.push(cur);
  return out;
}

const MAX_QUOTE_TOKENS = 12; // the spec's quote-hygiene ceiling
const MIN_QUOTE_TOKENS = 3;

// A window must not stop in the middle of a phrase: cutting "with a proof of concept" to
// "with a proof" is the kind of clipped quote that gives the whole citation away as
// machine-made. If the next word is one of these, the window backs off instead.
const DANGLING_NEXT = new Set(["of", "in", "on", "for", "to", "with", "from", "by", "at", "and"]);

const trimEdges = (span: Tok[]): Tok[] => {
  let a = 0;
  let b = span.length - 1;
  while (a <= b && LEAD_TRIM.has(span[a].lower)) a++;
  while (b >= a && TRAIL_TRIM.has(span[b].lower)) b--;
  return span.slice(a, b + 1);
};

/** Trim filler/function words off both ends, then window down to the load-bearing part. */
function quoteSpan(text: string, span: Tok[]): Tok[] | null {
  let win = trimEdges(span);
  if (win.length < MIN_QUOTE_TOKENS) return null;

  if (win.length > MAX_QUOTE_TOKENS) {
    // Keep the head of the clause — that's where the subject is, and "we"/"I" is half the
    // evidence. Only slide the window when the interesting noun sits past the limit.
    const hit = win.findIndex((t) => RE.tech.test(t.lower) || RE.metric.test(t.lower));
    const from = hit >= MAX_QUOTE_TOKENS ? hit - 3 : 0;
    const all = win;
    let to = from + MAX_QUOTE_TOKENS;
    while (to > from + MIN_QUOTE_TOKENS && DANGLING_NEXT.has(all[to]?.lower ?? "")) to--;
    win = trimEdges(all.slice(from, to));
    if (win.length < MIN_QUOTE_TOKENS) return null;
  }

  // Hard-enforce the 12-word hygiene rule after normalisation, since normQuote splits
  // contractions ("don't" → "don t").
  while (win.length > MIN_QUOTE_TOKENS) {
    const q = text.slice(win[0].start, win[win.length - 1].end);
    if (normQuote(q).split(" ").length <= 12) break;
    win = win.slice(0, -1);
  }
  return win.length >= MIN_QUOTE_TOKENS ? win : null;
}

/* ------------------------------- the markers ------------------------------ */

function markersFor(clause: string): string[] {
  const m: string[] = [];
  const hasDigit = RE.digit.test(clause);
  if (RE.vague.test(clause)) m.push("vague_ownership");
  if (RE.improvement.test(clause) && !hasDigit) m.push("unquantified");
  if (RE.tech.test(clause) && !RE.mechanism.test(clause)) m.push("unexplained_tech");
  if (RE.scale.test(clause) && !hasDigit) m.push("unsupported_scale");
  if (RE.hedge.test(clause)) m.push("hedged");
  return m;
}

/**
 * Order matters and follows the spec's worked example: "we improved performance quite a
 * lot" is a `metric` despite the "we", while "we built the payments service" is
 * `ownership`, and "I was involved in the Kafka side" is `ownership` even though Kafka is
 * named. So: decision → metric → ownership → technology → system.
 */
function kindFor(clause: string): Claim["kind"] {
  if (RE.decision.test(clause)) return "decision";
  if (RE.improvement.test(clause) || RE.metric.test(clause)) return "metric";
  if (RE.ownership.test(clause)) return "ownership";
  if (RE.tech.test(clause)) return "technology";
  if (RE.system.test(clause)) return "system";
  // No system noun either, but somebody is claiming to have done something.
  return RE.vague.test(clause) || /\bi\b/i.test(clause) ? "ownership" : "system";
}

// First person → second person, because the question says the quote out loud and quotation
// marks are inaudible (spec Part 1). "You just said I was involved in the Kafka side"
// reads as confusion; "you were involved in the Kafka side" reads as an interviewer.
// Verb agreement only breaks on was/am — every other verb form is shared.
const PERSON: [RegExp, string][] = [
  [/\bi was\b/gi, "you were"],
  [/\bwe was\b/gi, "you were"],
  [/\bwe were\b/gi, "you were"],
  [/\bi am\b/gi, "you are"],
  [/\bi'm\b/gi, "you're"],
  [/\bwe're\b/gi, "you're"],
  [/\bwe've\b/gi, "you've"],
  [/\bi've\b/gi, "you've"],
  [/\b(?:i|we)\b/gi, "you"],
  [/\b(?:my|our)\b/gi, "your"],
  [/\b(?:me|us)\b/gi, "you"],
  [/\bmyself\b/gi, "yourself"],
  [/\bmine\b/gi, "yours"],
];

/** Fillers and restarts out, hedges left in. Punctuation goes with it — this string is
 *  only ever spoken, never displayed as the verbatim record. */
function cleanForSpeech(quote: string): string {
  const words = quote
    .replace(FILLER_PHRASE, " ")
    .split(/[^\p{L}\p{N}'’%]+/u)
    .filter(Boolean);

  const out: string[] = [];
  for (const w of words) {
    if (out.length && out[out.length - 1].toLowerCase() === w.toLowerCase()) continue; // "the the"
    out.push(w);
  }
  while (out.length && LEAD_TRIM.has(out[0].toLowerCase())) out.shift();
  while (out.length && TRAIL_TRIM.has(out[out.length - 1].toLowerCase())) out.pop();

  let s = out.join(" ");
  for (const [re, to] of PERSON) s = s.replace(re, to);
  // Lowercase a sentence-initial capital so the fragment reads as part of our sentence,
  // but leave proper nouns ("Kafka") alone.
  return /^[A-Z][a-z]/.test(s) && !RE.tech.test(s.split(" ")[0] ?? "") ? s[0].toLowerCase() + s.slice(1) : s;
}

// Never quote a fragment containing Devanagari: TTS is en-IN, the tokeniser drops matras,
// and the language switch is a pressure marker to point at in the report — never something
// to read back at the candidate.
const hasDevanagari = (s: string) => /[ऀ-ॿ]/.test(s);

/* ------------------------------- extraction ------------------------------- */

/** Everything grillable in one answer, best claim first. Cost: one pass, no API call. */
export function extractClaims(transcript: string): Claim[] {
  const toks = tokenise(transcript);
  const spans = clauses(transcript, toks);
  const found: { claim: Claim; at: number }[] = [];
  const strayHedges: number[] = [];

  for (let i = 0; i < spans.length; i++) {
    const span = spans[i];
    const clauseText = transcript.slice(span[0].start, span[span.length - 1].end);
    const win = quoteSpan(transcript, span);
    const sourceQuote = win ? transcript.slice(win[0].start, win[win.length - 1].end) : "";
    const usable =
      !!sourceQuote &&
      !hasDevanagari(sourceQuote) &&
      RE.substance.test(sourceQuote) &&
      (RE.subject.test(sourceQuote) || RE.verb.test(sourceQuote)) &&
      !RE.counterfactual.test(clauseText) &&
      quoteIsReal(sourceQuote, transcript); // net, not a gate

    if (!usable) {
      // "I led the team, umm, sort of." — the hedge lands in a clause with nothing to
      // claim. Dropping it silently would lose the marker, so remember where it was.
      // Counterfactuals are excluded: "we could have done it faster" hedges a
      // hypothetical, and pinning that on the neighbouring claim would be inventing.
      if (RE.hedge.test(clauseText) && !RE.counterfactual.test(clauseText)) strayHedges.push(i);
      continue;
    }

    const quoteForSpeech = cleanForSpeech(sourceQuote);
    if (quoteForSpeech.split(" ").length < 2) continue;

    const markers = markersFor(clauseText);
    found.push({
      at: i,
      claim: {
        source: "spoken",
        sourceQuote,
        quoteForSpeech,
        kind: kindFor(clauseText),
        markers,
        grillScore: markers.length,
      },
    });
  }

  // Which claim a stray hedge belongs to depends on which way it points: "I think" /
  // "I guess" introduce the claim that follows, "sort of" / "probably" qualify the one
  // just made. Only ever attached within two clauses, so a hedge can't drift across a
  // sentence and mark something it had nothing to do with.
  for (const at of strayHedges) {
    const forward = /\b(?:i think|i guess|i believe|i mean|i suppose|maybe)\b/i.test(
      transcript.slice(spans[at][0].start, spans[at][spans[at].length - 1].end),
    );
    const owner = forward
      ? found.find((f) => f.at > at && f.at - at <= 2)
      : [...found].reverse().find((f) => f.at < at && at - f.at <= 2);
    if (owner && !owner.claim.markers.includes("hedged")) {
      owner.claim.markers.push("hedged");
      owner.claim.grillScore++;
    }
  }

  // Drop near-duplicate fragments (speech repeats itself), then keep the top few —
  // the spec asks for 2 to 4 claims per answer.
  const unique: Claim[] = [];
  for (const c of rank(found.map((f) => f.claim))) {
    if (unique.some((u) => sameQuote(u.sourceQuote, c.sourceQuote))) continue;
    unique.push(c);
    if (unique.length === 4) break;
  }
  return unique;
}

/** Spec selection rule: highest grillScore, ties by ownership > system > metric >
 *  technology > decision. */
const KIND_RANK: Record<Claim["kind"], number> = {
  ownership: 0,
  system: 1,
  metric: 2,
  technology: 3,
  decision: 4,
};

/**
 * Which marker makes the sharpest question, and so also the third tie-break. `hedged` is
 * last for both reasons: turn 3 has a dedicated shape for a hedge, and a claim that is
 * *only* hedged ("I think maybe around 400 milliseconds") is less grillable than one
 * hiding its owner or its number.
 */
export const MARKER_PRIORITY = [
  "unexplained_tech",
  "unquantified",
  "unsupported_scale",
  "vague_ownership",
  "hedged",
];

const markerRank = (c: Claim) => {
  const i = MARKER_PRIORITY.findIndex((m) => c.markers.includes(m));
  return i < 0 ? MARKER_PRIORITY.length : i;
};

function rank(claims: Claim[]): Claim[] {
  return [...claims].sort(
    (a, b) =>
      b.grillScore - a.grillScore ||
      KIND_RANK[a.kind] - KIND_RANK[b.kind] ||
      markerRank(a) - markerRank(b) ||
      b.sourceQuote.length - a.sourceQuote.length,
  );
}

/** The claim to attack. Never re-reads a fragment already quoted back to them. */
export function selectClaim(claims: Claim[], avoidQuotes: string[]): Claim | undefined {
  const fresh = claims.filter((c) => !avoidQuotes.some((q) => sameQuote(c.sourceQuote, q)));
  return rank(fresh)[0] ?? rank(claims)[0];
}

/* -------------------------------- turn 3 --------------------------------- */

export type Turn3Hint = "tradeoff" | "narrow" | "hedge" | "quantify";

/**
 * Deterministic, from turn 2's extraction — spec Part 1, turn 3 table, plus `quantify`.
 * The order is "what did turn 2's answer fail to give me": certainty, then a number, then
 * a boundary, and if none of those failed, the tradeoff.
 */
export function pickTurn3Hint(claims: Claim[], selected: Claim | undefined): Turn3Hint {
  if (selected?.markers.includes("hedged")) return "hedge";
  // Asked for a number in turn 2 and got another unquantified claim back.
  if (selected?.markers.some((m) => m === "unquantified" || m === "unsupported_scale"))
    return "quantify";
  // A measurement claim with no number in it — "we measured p99" — has an obvious next
  // question, and it isn't the tradeoff one. Asking "what did you give up by going that
  // way" about an act of measuring reads as a non-sequitur.
  if (selected?.kind === "metric" && !/\d/.test(selected.sourceQuote)) return "quantify";

  const worst = Math.max(0, ...claims.map((c) => c.grillScore));
  if (worst >= 2) return "narrow";
  // The tradeoff question needs a choice to have been made. Against an ownership or system
  // claim there is nothing to have given up, so narrow instead.
  return selected?.kind === "decision" || selected?.kind === "technology" ? "tradeoff" : "narrow";
}

/** First named technology in a fragment, for the templates that need to say it. */
export function techIn(text: string): string {
  const m = text.match(RE.tech);
  if (!m) return "";
  const raw = m[0];
  // Say it the way it's written, not the way it was typed mid-sentence.
  const proper: Record<string, string> = { k8s: "Kubernetes", postgres: "Postgres", api: "the API" };
  return proper[raw.toLowerCase()] ?? raw[0].toUpperCase() + raw.slice(1);
}
