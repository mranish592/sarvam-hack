import { CONTENT_PARAMS, type ContentScores, type Metrics } from "./metrics";

/* --------------------------- the citation rule --------------------------- */
//
// No prompt states the citation rule any more, because no prompt writes a question. Turn 1
// is assembled by `openingQuestion` below and turns 2 and 3 by lib/templates.ts, so the
// rule is enforced by construction: the framing phrase is ours, and the quote is a
// substring validated before it is ever spoken.

/* ------------------------------- turn 1 --------------------------------- */

/**
 * Turn 1 is ALWAYS the same question: walk me through your most recent role. So the model
 * is no longer asked to write it — it only reads the resume for the three parts the
 * sentence needs (title, company, one quotable line from that role), and
 * `openingQuestion` assembles it. Two things that used to fail can't any more: the shape
 * can't drift off "walk me through it", and the grammar can't break, because the fragment
 * is placed by us rather than by a reasoning trace.
 */
export type RoleAnchor = {
  role: string;
  company: string;
  sourceQuote: string;
  quoteForSpeech: string;
};

export function turn1Prompt(resumeText: string) {
  return `Read this resume and pull out four fields about the MOST RECENT role only.

role: the job title, exactly as written. No company, no dates.
company: the employer name for that role. Empty string if there isn't one.
sourceQuote: one fragment from THAT ROLE's bullets, copied character for character.
quoteForSpeech: the same fragment, only the capitalisation changed if needed.

sourceQuote rules — these are validated, and a failure throws the quote away:
- An EXACT substring of the resume. Never a summary, never tidied up, never re-worded.
- Maximum 12 words. The load-bearing fragment, not a whole bullet.
- It gets spoken inside the sentence "Your resume says you ___", so it must read
  grammatically after the word "you" — a past-tense verb phrase like "owned the Kafka
  pipeline" or "reduced API latency by 40%". Never a participle ("owning product"), never
  a bare noun phrase ("the payments gateway"), never a sentence with its own subject.
- Prefer the bullet carrying the biggest claim: a named system, a number, or a decision.
- If no bullet fits after "you", return "" for both quote fields rather than forcing one.

Return raw JSON only:
{"role":"...","company":"...","sourceQuote":"...","quoteForSpeech":"..."}

RESUME:
${resumeText.slice(0, 8000)}`;
}

const OPENER = "walk me through what you actually owned there day to day, and the piece you'd call most yours";

/**
 * The opening question, assembled in code. `quote` is only used once it has been validated
 * as a real substring of the resume — an empty quote degrades to the role-only form rather
 * than to an invented one.
 */
export function openingQuestion(anchor: { role?: string; company?: string }, quote: string): string {
  const role = (anchor.role ?? "").trim();
  const company = (anchor.company ?? "").trim();
  const where = role && company ? `${role} at ${company}` : role || company;

  const q = quote.trim().replace(/^["“”']|["“”']$/g, "");
  // Lowercase a leading capital so the fragment reads as part of our sentence — resume
  // bullets start capitalised, and "says you Owned" lands as a stumble when spoken.
  const spoken = /^[A-Z][a-z]/.test(q) ? q[0].toLowerCase() + q.slice(1) : q;

  if (spoken && where) {
    return `Let's start with your most recent role, ${where}. Your resume says you ${spoken} — ${OPENER}.`;
  }
  if (spoken) return `Your resume says you ${spoken} — ${OPENER}.`;
  if (where) return `Let's start with your most recent role, ${where}. ${cap(OPENER)}.`;
  return `Let's start with your most recent role. ${cap(OPENER)}.`;
}

const cap = (s: string) => s[0].toUpperCase() + s.slice(1);

/**
 * Title and company read straight out of the structured Markdown, so the opener still
 * names the role when the model call fails outright. Headings we emit look like
 * "### Staff Engineer, **FinFlow** (Mar 2023 – present)".
 */
export function roleFromResume(resumeText: string): { role: string; company: string } {
  const head = resumeText.match(/^#{3}\s*(.+)$/m)?.[1] ?? resumeText.match(/^#{2}\s*(.+)$/m)?.[1];
  if (!head) return { role: "", company: "" };

  const clean = head
    .replace(/[*_`]/g, "")
    .replace(/\([^)]*\)\s*$/, "") // trailing dates
    .replace(/[,|–—-]\s*$/, "")
    .trim();

  const m = clean.match(/^(.+?)\s*(?:,|\sat\s|\s[–—|]\s|\s-\s)\s*(.+)$/);
  if (!m) return { role: clean, company: "" };

  const [, a, b] = m;
  // "FinFlow — Staff Engineer" is as common as "Staff Engineer, FinFlow", so decide by
  // which half actually looks like a job title.
  return TITLE_WORD.test(b) && !TITLE_WORD.test(a)
    ? { role: b.trim(), company: a.trim() }
    : { role: a.trim(), company: b.trim() };
}

const TITLE_WORD =
  /\b(?:engineer|developer|architect|lead|manager|director|head|founder|analyst|scientist|designer|consultant|intern|sde|pm|cto|vp)\b/i;

/* ------------------- the follow-up questions live in code ----------------- */
//
// Turns 2 and 3 used to be a `grillPrompt` chat call. They aren't any more: the spec
// defines the markers as literal keyword patterns and the questions as templates, so
// `lib/grill.ts` extracts and `lib/templates.ts` phrases, both in 0ms. See
// docs/SIMPLIFY_PLAN.md for the measurements that forced the change.

/** Used when nothing quotable came out of the answer — anchor to the role, never invent
 *  a quote. */
export function noQuoteFallback(resumeText: string): string {
  const { role, company } = roleFromResume(resumeText);
  const where = role && company ? `${role} at ${company}` : role || company;
  return where
    ? `Staying with ${where} — what's the one piece of that you'd defend as entirely yours?`
    : "Staying with that project — what's the one piece of it you'd defend as entirely yours?";
}

/* ------------------------------ evaluation ------------------------------ */

/**
 * CONTENT ONLY. This call must never see the delivery metrics — content judged from
 * fillers would be a fabricated correlation, and it is the one thing the spec forbids
 * most explicitly.
 */
export function contentPrompt(turns: { question: string; transcript: string }[]) {
  const rubric = CONTENT_PARAMS.map(
    (p) => `${p.label} (${p.key}): ` + p.bands.map((b, i) => `${i}=${b}`).join(" · "),
  ).join("\n");

  return `Score this mock interview on CONTENT only, from the transcripts.

Four parameters, 0 to 3 each:
${rubric}

RULES:
- DEFAULT TO THE LOW BAND unless the transcript contains evidence for a higher one.
  No praise inflation.
- Every score needs a short EXACT quote from their own words as evidence. If you cannot
  find a quote that justifies a score above 0, the score is 0.
- "depth" is judged ACROSS turns: did they go deeper each time they were pushed, or
  restate the same level of detail in different words?
- Judge only what was said. Ignore how it was said — fillers, pauses and stumbles are
  NOT content and must not affect any score.
- "why" is one short sentence, specific, no flattery.

Return raw JSON only:
{"specificity":{"score":0,"quote":"...","why":"..."},
"ownership":{"score":0,"quote":"...","why":"..."},
"depth":{"score":0,"quote":"...","why":"..."},
"structure":{"score":0,"quote":"...","why":"..."}}

${turns
  .map((t, i) => `--- TURN ${i + 1} ---\nQUESTION: ${t.question}\nTHEIR ANSWER: ${t.transcript}`)
  .join("\n\n")}`;
}

/**
 * The single instruction. Separate call from the content judge on purpose: the judge
 * must not see delivery, but the instruction is allowed to use both axes.
 */
export function instructionPrompt(opts: {
  content: ContentScores;
  contentBand: string;
  deliveryBand: string;
  weakest: string;
  focus: string;
  switchTopics: string[];
  topic: string;
}) {
  const { content, contentBand, deliveryBand, weakest, focus, switchTopics, topic } = opts;

  return `Write ONE instruction the candidate can act on tonight in ten minutes.

Good: "Re-answer the Kafka question out loud twice, starting with the number, and don't
say 'basically'."
Bad: "Work on being more confident and structured in your responses."

Requirements:
- One sentence. One action. Names the actual topic they were asked about.
- It must attack THE BIGGEST PROBLEM, stated below. The report shows that problem right
  next to this instruction, so an instruction about anything else reads as a contradiction.
- The action must be something they physically DO tonight — say it out loud twice, write
  one sentence down and read it back. Never an abstract goal like "be more structured".
${
  switchTopics.length
    ? `- They switched out of English while discussing: ${switchTopics.join(", ")}. Treat that
  ONLY as a pressure marker showing where the answer felt least settled, so point the
  rehearsal at that topic. Never describe it as a fault, a weakness or an error. Never
  suggest they avoid switching.`
    : "- Do not mention language."
}
- Never predict hireability. No scores, no percentages, no personality traits.

Return raw JSON only: {"instruction":"..."}

TOPIC OF THE INTERVIEW: ${topic}
THE BIGGEST PROBLEM: ${focus}
CONTENT BAND: ${contentBand}
DELIVERY BAND: ${deliveryBand}
WEAKEST CONTENT PARAMETER: ${weakest}
CONTENT EVIDENCE: ${JSON.stringify(content)}`;
}

/** Which content parameter to nudge, without letting delivery touch the content score. */
export function weakestContent(c: ContentScores): string {
  const ranked = CONTENT_PARAMS.map((p) => ({ label: p.label, score: c[p.key]?.score ?? 0 })).sort(
    (a, b) => a.score - b.score,
  );
  return ranked[0].label;
}

export type { Metrics };
