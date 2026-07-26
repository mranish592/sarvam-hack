import { CONTENT_PARAMS, type ContentScores, type Metrics } from "./metrics";

/** Raw PDF-extracted text → structured Markdown. Better context for the interviewer
 *  than a wall of broken line-wraps, and it's what we render back to the candidate. */
export function markdownPrompt(rawText: string) {
  return `Reformat this raw text extracted from a resume PDF into clean Markdown.

Rules:
- Keep every fact. Change no wording. Invent nothing, add no commentary.
- Markdown syntax ONLY. Never emit HTML tags — use "# ", "## ", "### ", "- ", "**bold**".
- Name as "# ". Section names (Experience, Skills, Education) as "## ".
- Each role as "### " with the company and dates on the same line.
- "- " bullet list for responsibilities and achievements.
- Blank line between every block.
- Repair PDF extraction artifacts: broken line wraps, stray spacing, split words.
- This extractor DROPS "fi" and "fl" ligatures, leaving gaps or missing letters. Restore
  the real word from context: "rst revenue" is "first revenue", "speci c" is "specific",
  "pro les" is "profiles", "bene t" is "benefit", "work ow" is "workflow". Fix every one.
- If a section is unclear, keep the text as-is rather than guessing.
- Output the Markdown only. No preamble, no code fence.

RAW TEXT:
${rawText.slice(0, 12000)}`;
}

/* --------------------------- the citation rule --------------------------- */

const CITATION_RULES = `THE CITATION RULE — every question names where it came from before it asks anything.
A question with no visible source sounds generated. A question that cites its source
sounds like a person holding your resume.

- Quoting the resume: open with "Your resume says you ..." or "It says here you ..."
- Quoting their own speech: open with "You just said ..." or "A minute ago you said ..."
- sourceQuote MUST be an EXACT substring of the source text, copied character for
  character. Never a summary, never tidied up. It is validated against the source and
  the whole question is thrown away if it does not match.
- Maximum 12 words. Trim to the load-bearing fragment, do not quote a whole bullet.
- quoteForSpeech is the same fragment with fillers and restarts removed, so it can be
  read aloud without sounding like mockery. If the fragment is already clean, repeat it.
- The question is spoken aloud, so quotation marks are inaudible. The framing phrase
  creates the boundary. Never rely on punctuation to do that work.
- One question only. No compound questions — "and also, how did you..." lets them pick
  the easy half.
- Adjust only the CAPITALISATION of the quote so it reads as a sentence when spoken
  ("Your resume says you owned the Kafka pipeline", not "you Owned the Kafka pipeline").
  Change nothing else about the wording.
- The sentence must be GRAMMATICAL when read aloud. "Your resume says you ..." only works
  if the fragment continues naturally from "you" — a past-tense verb phrase like "owned
  the pipeline" or "reduced latency by 40%". If the fragment does not fit after "you"
  (a participle like "owning product and infra", or a noun phrase), pick a different
  fragment, or switch the framing to "Your resume says — {quote} — ..." /
  "It says here, {quote}. ...". Never produce "says you Owning ...".`;

/* ------------------------------- turn 1 --------------------------------- */

export function turn1Prompt(resumeText: string) {
  return `You are a senior engineering interviewer opening a screen. Ask the first question.

${CITATION_RULES}

TURN 1 IS THE HARVESTING QUESTION. Its job is to produce grillable material, not to score.
- Anchor to the MOST RECENT role on the resume.
- Deliberately open — it should invite 60 to 90 seconds of talking.
- Ask for SCOPE and PERSONAL CONTRIBUTION in the same breath. The gap between those two
  is where weak claims live.
- Body under 35 words excluding the quote. Phrased the way a person speaks out loud.

Shape to follow:
"Your resume says you {exact quote from most recent role} — walk me through what you
actually owned there day to day, and the piece you'd call most yours."

Return raw JSON only:
{"sourceQuote":"...","quoteForSpeech":"...","question":"..."}

RESUME:
${resumeText.slice(0, 8000)}`;
}

/* ------------------- the follow-up questions live in code ----------------- */
//
// Turns 2 and 3 used to be a `grillPrompt` chat call. They aren't any more: the spec
// defines the markers as literal keyword patterns and the questions as templates, so
// `lib/grill.ts` extracts and `lib/templates.ts` phrases, both in 0ms. See
// docs/SIMPLIFY_PLAN.md for the measurements that forced the change.

/**
 * "Your resume says you Owned the Kafka pipeline" — the model is told to fix the
 * capitalisation of an embedded quote and sometimes doesn't, because resume bullets start
 * with a capital. Spoken aloud it lands as a stumble, so it's repaired here rather than
 * asked for twice. Only the first letter, only mid-sentence, and only when the word isn't
 * an acronym or a proper noun (which are all-caps or stay capitalised anyway).
 */
export function fixQuoteCase(question: string, quote: string): string {
  const at = question.indexOf(quote);
  if (at <= 0 || !/^[A-Z][a-z]/.test(quote)) return question;
  const word = quote.split(/\s+/)[0];
  if (/^(?:I|API|AWS|SQL|CI|CD|UX|UI)$/.test(word)) return question;
  return question.slice(0, at) + quote[0].toLowerCase() + question.slice(at + 1);
}

/** Used when nothing quotable came out of the answer — anchor to the role, never invent
 *  a quote. */
export function noQuoteFallback(resumeText: string): string {
  const role = resumeText.match(/^#{2,3}\s*(.+)$/m)?.[1]?.replace(/[*_]/g, "").trim();
  return role
    ? `In your most recent role — ${role} — what did you own?`
    : "In your most recent role, what did you own?";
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
  switchTopics: string[];
  topic: string;
}) {
  const { content, contentBand, deliveryBand, weakest, switchTopics, topic } = opts;

  return `Write ONE instruction the candidate can act on tonight in ten minutes.

Good: "Re-answer the Kafka question out loud twice, starting with the number, and don't
say 'basically'."
Bad: "Work on being more confident and structured in your responses."

Requirements:
- One sentence. One action. Names the actual topic they were asked about.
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
