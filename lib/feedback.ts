// Turns the two score axes into something a candidate can act on.
//
// The scorecard alone was not readable as feedback: "ownership 1/3" tells you a number,
// not what to do about it. Every focus area here answers three questions in order —
// what happened (with the evidence), what it costs you in a real interview, and the one
// thing to do tonight. Nothing is invented: the evidence is either a quote the content
// judge had to justify its score with, or a counted number with its published threshold.
//
// All of this is CODE, not a model call. The copy is fixed per parameter and band, and
// only the topic and the evidence vary — which is why it is specific without being
// unfalsifiable, and why it costs 0ms.

import {
  CONTENT_PARAMS,
  deliveryMeasures,
  type ContentScores,
  type Measure,
  type Metrics,
} from "./metrics";
import type { Turn } from "./store";

export type Severity = "high" | "medium";

export type FocusArea = {
  id: string;
  axis: "content" | "delivery";
  severity: Severity;
  /** The weakness in plain words — never a score, never a trait. */
  title: string;
  /** Their own quote, or the measured number. */
  evidence: string;
  evidenceLabel: "Your words" | "Measured";
  /** Threshold for a number, the judge's reason for a quote. */
  evidenceNote: string;
  /** Why it costs them something in a real interview. */
  cost: string;
  /** One physical action, tonight. */
  drill: string;
};

/* ------------------------------ content copy ------------------------------ */

type Copy = { title: string; cost: string; drill: string };

// `weak` = scored 0 or 1, `partial` = scored 2. A 3 is a strength, not a focus area.
const CONTENT_COPY: Record<keyof ContentScores, { weak: Copy; partial: Copy }> = {
  specificity: {
    weak: {
      title: "The answers describe the work without showing evidence of it",
      cost: "An interviewer can't tell the difference between someone who built the thing and someone who sat next to it. When there's nothing concrete to hold on to, they assume the smaller version.",
      drill:
        "Say {topic} out loud again with three hard facts in the first fifteen seconds: the name of the system, one number, and one decision that was yours.",
    },
    partial: {
      title: "The detail is there, the numbers behind it aren't",
      cost: "Unsupported detail is exactly where a good interviewer starts digging, and every follow-up spends time you wanted for your strongest story.",
      drill:
        "Write down one real number for {topic} — what it was before and after — then say the answer again leading with it.",
    },
  },
  ownership: {
    weak: {
      title: "You describe the team's work more than your own",
      cost: '"We" hides where your work ended, so the interviewer has to guess — and they guess low. This is the most common reason a strong project reads as a weak candidate.',
      drill:
        'Say {topic} again using "I" for every action that was actually yours, and finish with one sentence naming what you did NOT do.',
    },
    partial: {
      title: "Your contribution is stated, but its edges are blurry",
      cost: "A fuzzy boundary guarantees a follow-up, and being pushed on the scope of your own work is what makes a candidate start hedging.",
      drill:
        'Say one sentence out loud about {topic} in exactly this form: "I owned X, and Y was someone else\'s."',
    },
  },
  depth: {
    weak: {
      title: "Pushed twice, the answer restated instead of going deeper",
      cost: "Follow-ups are where the decision actually gets made. Depth under pressure is the most predictive thing in the room — more than the project, more than the resume.",
      drill:
        'Ask yourself "and one level below that?" three times about {topic}, and answer each one out loud before you let yourself stop.',
    },
    partial: {
      title: "You added detail under pressure, but not mechanism",
      cost: "More detail answers what happened. Interviewers are listening for why it worked, which is the part that proves you'd make the same call again.",
      drill:
        "Add one line to {topic}: what the obvious simpler option was, and why you didn't take it — then say the whole answer out loud once.",
    },
  },
  structure: {
    weak: {
      title: "The answers wander before they land",
      cost: "A listener who loses the thread stops evaluating your content and starts waiting for the point. Everything after that lands on someone who's no longer listening properly.",
      drill:
        "Say {topic} in exactly three sentences — situation, what you did, what changed — and time yourself at forty-five seconds.",
    },
    partial: {
      title: "Situation and action are clear; the outcome trails off",
      cost: "An answer with no landing leaves the interviewer to decide for themselves whether it worked, and they won't decide generously.",
      drill:
        "Add one closing sentence to {topic} that says what changed and how you knew it changed, then say the whole answer once, start to finish.",
    },
  },
};

/* ----------------------------- delivery copy ----------------------------- */

// Keyed by measure, then by how bad it is. `pace` is keyed by direction instead, because
// slow and rushed are different problems with the same band.
const DELIVERY_COPY: Record<string, Copy> = {
  fillers: {
    title: "Filler words are crowding out the answer",
    cost: "At this rate the filler is the first thing a listener registers, and it reads as unprepared rather than as a habit.",
    drill:
      'Say {topic} again and pause silently everywhere you would have said "basically", "actually" or "like". Record it and count what\'s left.',
  },
  hedges: {
    title: "You hedge things you actually know",
    cost: 'An "I think" in front of something true makes the interviewer discount it too — you end up getting less credit than your own work earned.',
    drill:
      'Say the three things you are certain about in {topic} out loud with no "I think", "maybe" or "sort of" anywhere in them.',
  },
  restarts: {
    title: "Sentences restart mid-thought",
    cost: "Restarting reads as assembling the answer while speaking, which makes even a well-understood project sound like it's being reconstructed.",
    drill:
      "Say {topic} once at half speed and finish every sentence you start — even the ones you'd rather abandon halfway.",
  },
  pace_rushed: {
    title: "You're speaking faster than the answer can be followed",
    cost: "At this pace the details arrive faster than a listener can log them, so your best evidence is the first thing lost.",
    drill:
      "Say {topic} again about a third slower, with a full stop and an actual breath after each sentence.",
  },
  pace_slow: {
    title: "The pace is slow enough to read as hesitation",
    cost: "Long gaps between words get heard as searching for the answer, even when you're just being careful.",
    drill:
      "Say {topic} twice in a row without stopping. The second pass is almost always the one that finds its rhythm.",
  },
};

/* -------------------------------- assembly -------------------------------- */

/** Repeated words and leading discourse noise out, wording untouched. Enough to make a
 *  verbatim fragment readable as a label without paraphrasing it. */
const LEAD_NOISE =
  /^(?:so|and|but|then|umm+|um|uh+|ah+|er|erm|hmm+|like|just|basically|actually|matlab|i mean|you know|yeah|yes|okay|ok|well|right)[\s,]+/i;

function tidy(quote: string): string {
  const out: string[] = [];
  for (const w of quote.trim().split(/\s+/)) {
    if (out.length && out[out.length - 1].toLowerCase() === w.toLowerCase()) continue;
    out.push(w);
  }
  // Phrases, not single words: the fragment often opens "I mean I think we…", and stripping
  // token by token would leave the "I" and stop.
  let s = out.join(" ");
  for (let before = ""; before !== s; ) {
    before = s;
    s = s.replace(LEAD_NOISE, "");
  }
  return s.trim();
}

/**
 * The thing the whole interview was about, for the drills to name. The turn-1 resume quote
 * is the best version of it; a spoken claim is the fallback, and the generic phrase is used
 * rather than inventing a topic.
 */
export function topicOf(turns: Turn[]): string {
  const resumeQuote = turns[0]?.citation?.quoted ? turns[0].citation?.quote : "";
  const spoken = turns.flatMap((t) => t.claims ?? []).sort((a, b) => b.grillScore - a.grillScore)[0];
  // `sourceQuote`, not `quoteForSpeech`: the speech version is rewritten into second person
  // for the interviewer to read out ("you think you started…"), and quoting that back at
  // them as their own words is wrong. Stumbles are dropped, wording is not.
  const quote = resumeQuote || tidy(spoken?.sourceQuote ?? "");
  if (!quote.trim()) return "your most recent project";

  // Drills read this mid-sentence, so a full bullet makes the sentence unreadable. Trimmed
  // with an ellipsis rather than silently, because it is presented as their own words.
  const words = quote.trim().split(/\s+/);
  const short = words.length > 7 ? `${words.slice(0, 7).join(" ")}…` : words.join(" ");
  return `the "${short}" answer`;
}

/** Sum the answers into one set of rates, so a measure is judged on the session rather than
 *  on whichever single answer happened to be worst. Rates are recomputed from the totals,
 *  never averaged — averaging rates over answers of different lengths skews short ones. */
export function sessionMetrics(all: Metrics[]): Metrics {
  if (!all.length) {
    return {
      words: 0, fillers: 0, hedges: 0, fillerRate: 0, hedgeRate: 0,
      restarts: 0, wpm: 0, languageSwitch: false,
    };
  }
  const sum = (f: (m: Metrics) => number) => all.reduce((n, m) => n + f(m), 0);
  const words = sum((m) => m.words);
  const fillers = sum((m) => m.fillers);
  const hedges = sum((m) => m.hedges);
  const per100 = (n: number) => (words ? Math.round((n / words) * 1000) / 10 : 0);

  return {
    words,
    fillers,
    hedges,
    fillerRate: per100(fillers),
    hedgeRate: per100(hedges),
    // Restarts are a per-answer measure by design, so the session figure is the average.
    restarts: Math.round(sum((m) => m.restarts) / all.length),
    wpm: Math.round(sum((m) => m.wpm) / all.length),
    languageSwitch: all.some((m) => m.languageSwitch),
  };
}

const deliveryCopyFor = (m: Measure): Copy | undefined =>
  m.key === "pace"
    ? DELIVERY_COPY[m.verdict === "slow" ? "pace_slow" : "pace_rushed"]
    : DELIVERY_COPY[m.key];

/**
 * What to work on, worst first. Content before delivery at equal severity: material is the
 * slower thing to fix, so it deserves the top of the list.
 */
export function focusAreas(content: ContentScores, all: Metrics[], turns: Turn[]): FocusArea[] {
  const topic = topicOf(turns);
  const fill = (s: string) => s.replace(/\{topic\}/g, topic);
  const out: FocusArea[] = [];

  for (const p of CONTENT_PARAMS) {
    const v = content[p.key];
    const score = typeof v?.score === "number" ? v.score : 0;
    if (score >= 3) continue;
    const copy = score <= 1 ? CONTENT_COPY[p.key].weak : CONTENT_COPY[p.key].partial;
    out.push({
      id: `content:${p.key}`,
      axis: "content",
      severity: score <= 1 ? "high" : "medium",
      title: copy.title,
      evidence: v?.quote?.trim() ?? "",
      evidenceLabel: "Your words",
      evidenceNote: v?.why?.trim() ?? "",
      cost: copy.cost,
      drill: fill(copy.drill),
    });
  }

  // Language switch is deliberately absent: it is reported as a pressure marker and never
  // as a fault, so it can never become something to "work on".
  for (const m of deliveryMeasures(sessionMetrics(all))) {
    if (m.key === "switch" || m.band === "best") continue;
    const copy = deliveryCopyFor(m);
    if (!copy) continue;
    out.push({
      id: `delivery:${m.key}`,
      axis: "delivery",
      severity: m.band === "worst" ? "high" : "medium",
      title: copy.title,
      evidence: m.value,
      evidenceLabel: "Measured",
      evidenceNote: m.thresholds,
      cost: copy.cost,
      drill: fill(copy.drill),
    });
  }

  const rank = (f: FocusArea) =>
    (f.severity === "high" ? 0 : 2) + (f.axis === "content" ? 0 : 1);
  const ranked = out.sort((a, b) => rank(a) - rank(b));

  // Four is the ceiling on purpose: a list of eight things to fix is a list of none. But
  // the worst of EACH axis is seeded first, because four weak content parameters would
  // otherwise fill the list and the report would call delivery shaky while showing
  // nothing about it.
  const picked = [
    ranked.find((f) => f.axis === "content"),
    ranked.find((f) => f.axis === "delivery"),
  ].filter((f): f is FocusArea => !!f);

  for (const f of ranked) {
    if (picked.length >= 4) break;
    if (!picked.includes(f)) picked.push(f);
  }
  return picked.sort((a, b) => rank(a) - rank(b));
}

/** Only what the evidence actually supports — a top-band content score, or a measure
 *  inside its best band. No consolation prizes. */
export function strengths(content: ContentScores, all: Metrics[]): string[] {
  const out: string[] = [];

  for (const p of CONTENT_PARAMS) {
    const v = content[p.key];
    if ((v?.score ?? 0) < 3) continue;
    out.push(`${p.label} — ${v.why || p.bands[3]}`);
  }
  for (const m of deliveryMeasures(sessionMetrics(all))) {
    if (m.key === "switch" || m.band !== "best") continue;
    out.push(`${m.label} ${m.verdict ? `${m.verdict} ` : ""}at ${m.value}`);
  }
  return out;
}

/**
 * Where they switched out of English. Location, never deficiency — spec Part 2. One line
 * naming every topic, rather than the same sentence repeated per turn: three copies of
 * "you switched out of English" reads as an accusation however carefully it's worded.
 */
export function pressurePoints(turns: Turn[]): string[] {
  const topics = [
    ...new Set(
      turns
        .filter((t) => t.metrics.languageSwitch)
        .map((t) => (t.citation?.quoted ? `"${t.citation.quote.trim()}"` : ""))
        .filter(Boolean),
    ),
  ];
  const switched = turns.filter((t) => t.metrics.languageSwitch).length;
  if (!switched) return [];

  // Attributed to the question, not to them: the citation quote is the second-person
  // version the interviewer read out, so "while talking about" would put the interviewer's
  // words in their mouth.
  const where = topics.length
    ? `answering the question about ${topics.length === 1 ? topics[0] : `${topics.slice(0, -1).join(", ")} and ${topics[topics.length - 1]}`}`
    : `in ${switched === 1 ? "one of your answers" : `${switched} of your answers`}`;

  return [
    `You switched out of English ${where}. That's usually the spot where the answer felt least settled, so it's the one worth rehearsing — nothing here counts it against you.`,
  ];
}
