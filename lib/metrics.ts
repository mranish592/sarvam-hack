// Delivery is COMPUTED, never LLM-judged. Content is LLM-judged from the transcript
// only. The two axes must never contaminate each other (spec Part 2).
//
// All filler/hedge figures are rates per 100 words, never raw counts — raw counts
// punish people for answering at length.

export type Metrics = {
  words: number;
  fillers: number; // raw, for display alongside the rate
  hedges: number;
  fillerRate: number; // per 100 words
  hedgeRate: number;
  restarts: number; // raw per answer, by design
  wpm: number;
  languageSwitch: boolean;
};

/** "best" = the top band for that measure; band drives the steady/shaky verdict. */
export type Band = "best" | "mid" | "worst";

export type Measure = {
  key: string;
  label: string;
  value: string;
  verdict: string;
  band: Band;
  thresholds: string;
};

// Saaras renders these several ways ("uh" often comes back as "Ah"), so cover the variants.
const FILLERS = [
  "umm",
  "um",
  "uh",
  "ah",
  "aah",
  "er",
  "erm",
  "hmm",
  "matlab",
  "basically",
  "actually",
  "you know",
  "like",
];

const HEDGES = ["i think", "maybe", "sort of", "kind of", "probably", "i guess", "i believe"];

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function countPhrases(text: string, phrases: string[]): number {
  let n = 0;
  for (const p of phrases) {
    n += (text.match(new RegExp(`\\b${esc(p)}\\b`, "gi")) ?? []).length;
  }
  return n;
}

function countRestarts(text: string): number {
  // Case A: immediately repeated word — "the the", "we we".
  const words = text.toLowerCase().match(/[\p{L}']+/gu) ?? [];
  let n = 0;
  for (let i = 1; i < words.length; i++) if (words[i] === words[i - 1]) n++;

  // Case B: a clause broken off and restarted on the same word —
  // "the team was, the team was stretched".
  const clauses = text
    .split(/[,;—–-]+/)
    .map((c) => c.trim().toLowerCase())
    .filter(Boolean);
  for (let i = 1; i < clauses.length; i++) {
    const a = clauses[i - 1].match(/[\p{L}']+/u)?.[0];
    const b = clauses[i].match(/[\p{L}']+/u)?.[0];
    if (a && b && a === b && a.length > 1) n++;
  }
  return n;
}

export function computeMetrics(transcript: string, durationMs: number): Metrics {
  const words = (transcript.match(/[\p{L}\p{N}']+/gu) ?? []).length;
  const minutes = Math.max(durationMs, 1) / 60000;
  const per100 = (n: number) => (words ? Math.round((n / words) * 1000) / 10 : 0);

  const fillers = countPhrases(transcript, FILLERS);
  const hedges = countPhrases(transcript, HEDGES);

  return {
    words,
    fillers,
    hedges,
    fillerRate: per100(fillers),
    hedgeRate: per100(hedges),
    restarts: countRestarts(transcript),
    wpm: Math.round(words / minutes),
    languageSwitch: /[ऀ-ॿ]/.test(transcript),
  };
}

/**
 * The five measures with their published thresholds. Every number shown on screen
 * carries its threshold — a number without one reads as a black box.
 *
 * Language switch is REPORTED, never scored (spec Part 2). It is a pressure marker
 * pointing at the topic to rehearse, not a fault, so it is excluded from the band.
 */
export function deliveryMeasures(m: Metrics): Measure[] {
  const band3 = (v: number, mid: number, worst: number): Band =>
    v >= worst ? "worst" : v >= mid ? "mid" : "best";

  return [
    {
      key: "fillers",
      label: "Filler rate",
      value: `${m.fillerRate} per 100 words (${m.fillers} total)`,
      verdict: m.fillerRate >= 6 ? "distracting" : m.fillerRate >= 3 ? "noticeable" : "clean",
      band: band3(m.fillerRate, 3, 6),
      thresholds: "0–2 clean · 3–5 noticeable · 6+ distracting",
    },
    {
      key: "hedges",
      label: "Hedge rate",
      value: `${m.hedgeRate} per 100 words (${m.hedges} total)`,
      verdict: m.hedgeRate >= 6 ? "undermining" : m.hedgeRate >= 3 ? "tentative" : "assured",
      band: band3(m.hedgeRate, 3, 6),
      thresholds: "0–2 assured · 3–5 tentative · 6+ undermining",
    },
    {
      key: "restarts",
      label: "Restarts",
      value: `${m.restarts} this answer`,
      verdict: m.restarts >= 4 ? "struggling" : m.restarts >= 2 ? "choppy" : "fine",
      band: band3(m.restarts, 2, 4),
      thresholds: "0–1 fine · 2–3 choppy · 4+ struggling",
    },
    {
      key: "pace",
      label: "Pace",
      value: `${m.wpm} WPM`,
      verdict: m.wpm > 160 ? "rushed" : m.wpm < 110 ? "slow" : "good",
      band: m.wpm > 160 || m.wpm < 110 ? "mid" : "best",
      thresholds: "<110 slow · 110–160 good · >160 rushed",
    },
    {
      key: "switch",
      label: "Language switch",
      value: m.languageSwitch ? "yes — a pressure marker, not a fault" : "none detected",
      verdict: "", // never scored, so no verdict word to show

      band: "best", // never scored, by design
      thresholds: "reported only — points at the topic to rehearse",
    },
  ];
}

export type DeliveryBand = "steady" | "shaky";

/** Steady if at most one scored measure is outside its best band. */
export function deliveryBand(all: Metrics[]): DeliveryBand {
  const outside = all
    .flatMap(deliveryMeasures)
    .filter((x) => x.key !== "switch" && x.band !== "best").length;
  // Averaged over answers so a 3-turn session isn't judged more harshly than a 1-turn one.
  return outside / Math.max(all.length, 1) <= 1 ? "steady" : "shaky";
}

/* ----------------------------- content axis ----------------------------- */

export type ContentParam = { score: number; quote: string; why: string };

export type ContentScores = {
  specificity: ContentParam;
  ownership: ContentParam;
  depth: ContentParam;
  structure: ContentParam;
};

export const CONTENT_PARAMS: {
  key: keyof ContentScores;
  label: string;
  bands: string[];
}[] = [
  {
    key: "specificity",
    label: "Specificity",
    bands: [
      "Generalities only",
      "One concrete detail",
      "Several details, some unsupported",
      "Named systems, real numbers, a defensible decision",
    ],
  },
  {
    key: "ownership",
    label: "Ownership clarity",
    bands: [
      'All "we" — contribution unidentifiable',
      'Mostly "we", one "I"',
      "Contribution stated, boundary fuzzy",
      "What they did and didn't do is clear",
    ],
  },
  {
    key: "depth",
    label: "Depth under follow-up",
    bands: [
      "Got vaguer when pushed",
      "Same detail, different words",
      "Added detail but not mechanism",
      "Went a level deeper each push",
    ],
  },
  {
    key: "structure",
    label: "Structure",
    bands: [
      "No shape, wandered",
      "Some sequence",
      "Situation and action clear, outcome vague",
      "Situation → action → outcome, no padding",
    ],
  },
];

export const contentTotal = (c: ContentScores) =>
  CONTENT_PARAMS.reduce((n, p) => n + clamp03(c[p.key]?.score), 0);

const clamp03 = (n: unknown) =>
  typeof n === "number" && Number.isFinite(n) ? Math.max(0, Math.min(3, Math.round(n))) : 0;

export type ContentBand = "thin" | "workable" | "solid";

export function contentBand(total: number): ContentBand {
  return total <= 4 ? "thin" : total <= 8 ? "workable" : "solid";
}

/* ------------------------- the confidence gap 2×2 ------------------------ */

export type Quadrant = "Ready" | "Rehearse" | "Study" | "Rebuild";

// The 2×2 has two content rows but scoring has three bands, so the midpoint of
// "workable" (7 of 12) is the row boundary. Spec doesn't fix this; documented here
// rather than buried.
export function quadrant(total: number, delivery: DeliveryBand): { name: Quadrant; line: string } {
  const strong = total >= 7;
  if (strong && delivery === "steady")
    return { name: "Ready", line: "The material is there and you sound like it is. Go interview." };
  if (strong)
    return {
      name: "Rehearse",
      line: "You know this — you don't sound like you know it. That gap is fixable tonight.",
    };
  if (delivery === "steady")
    return {
      name: "Study",
      line: "You sound convincing and the material isn't there yet. Highest-risk quadrant, because fluency feels like competence.",
    };
  return { name: "Rebuild", line: "Start with the material, not the delivery." };
}
