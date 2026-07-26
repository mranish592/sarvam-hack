// The follow-up questions. Templates, not generations.
//
// This isn't a shortcut around the spec — the spec writes the questions AS templates
// (Part 1, turn 2 "good shapes" and the turn 3 table). Filling them in code costs 0ms
// instead of 20–33s, and it makes the interviewer inspectable: every question can be
// traced to the exact fragment that triggered it and the marker that fired.
//
// Rules honoured here, from the spec:
//  - open with the citation, using the framing that matches the source
//  - ONE question — no compound "and also, how did you…", which lets them pick the easy half
//  - body under 30 words excluding the quote
//
// Turn 1 is not here: it is always the same walk-me-through-your-recent-role opener, built
// by `openingQuestion` in lib/prompts.ts.

import { MARKER_PRIORITY, techIn, type Turn3Hint } from "./grill";
import type { Claim } from "./store";

// Turn 2 cites what they just said; turn 3 reaches back to the same thread.
const NOW = "You just said";
const BACK = "A minute ago you said";

/** `{q}` = the cleaned quote, `{tech}` = the technology named in it. */
type Bank = Record<string, string[]>;

/* -------------------------------- turn 2 --------------------------------- */
// Ask for MECHANISM, not opinion. Every variant has to be answerable only by someone who
// was actually in the code — that's the whole test.

const TURN2_BY_MARKER: Bank = {
  unexplained_tech: [
    `${NOW} {q} — what was {tech} doing there that a simpler option couldn't?`,
    `${NOW} {q}. What specifically did {tech} handle in that path?`,
    `${NOW} {q} — where exactly did {tech} sit in the flow?`,
    `${NOW} {q}. If {tech} had gone down for an hour, what would have broken first?`,
    `${NOW} {q} — who chose {tech}, and what was the alternative on the table?`,
  ],
  unquantified: [
    `${NOW} {q} — improved from what to what?`,
    `${NOW} {q}. How did you measure that?`,
    `${NOW} {q} — what was the number before, and what was it after?`,
    `${NOW} {q}. What was the baseline you were comparing against?`,
    `${NOW} {q} — how did you know it was better and not just different?`,
  ],
  unsupported_scale: [
    `${NOW} {q} — what was the actual volume going through it?`,
    `${NOW} {q}. What number were you seeing at peak?`,
    `${NOW} {q} — how much of that traffic hit the part you built?`,
    `${NOW} {q}. What broke first as that number went up?`,
  ],
  vague_ownership: [
    `${NOW} {q} — what was your specific piece of that?`,
    `${NOW} {q}. Which part of it did you build yourself?`,
    `${NOW} {q} — what did you personally do there?`,
    `${NOW} {q}. Where does your work end and someone else's start in that?`,
    `${NOW} {q} — what would have gone differently if you hadn't been on it?`,
  ],
  hedged: [
    `${NOW} {q} — what do you know for certain about that part?`,
    `${NOW} {q}. Which bit of that are you sure about?`,
    `${NOW} {q} — what part of it did you see yourself?`,
    `${NOW} {q}. Where would you go to look that up right now?`,
  ],
};

// Nothing fired, so probe the mechanism of whatever kind of claim it is.
const TURN2_BY_KIND: Bank = {
  ownership: [
    `${NOW} {q} — what broke most often in that?`,
    `${NOW} {q}. What did you change that you'd point to first?`,
    `${NOW} {q} — what was the hardest bug you hit in it?`,
    `${NOW} {q}. What did a normal day on that actually look like?`,
  ],
  technology: [
    `${NOW} {q} — what was it doing that the simpler option couldn't?`,
    `${NOW} {q}. Why was that the right tool for it?`,
    `${NOW} {q} — what did you have to work around in it?`,
  ],
  metric: [
    `${NOW} {q} — how did you measure that?`,
    `${NOW} {q}. What moved it — what did you actually change?`,
    `${NOW} {q} — what else moved when that did?`,
    `${NOW} {q}. Where were you reading that number from?`,
  ],
  decision: [
    `${NOW} {q} — what did you give up by going that way?`,
    `${NOW} {q}. Who disagreed with that, and what was their case?`,
    `${NOW} {q} — what would have changed your mind at the time?`,
  ],
  system: [
    `${NOW} {q} — walk me through what happens when a request hits that.`,
    `${NOW} {q}. Where did it fail first when it failed?`,
    `${NOW} {q} — what was the part of it you understood least well?`,
    `${NOW} {q}. What did you have to change in it most often?`,
  ],
};

/* -------------------------------- turn 3 --------------------------------- */
// The consequence question: a judgment, never a fact lookup. Same thread, always.

const TURN3: Record<Turn3Hint, string[]> = {
  tradeoff: [
    `${BACK} {q} — what did you give up by going that way?`,
    `${BACK} {q}. If someone on your team had argued for the simpler option, what was your answer?`,
    `${BACK} {q} — what would you do differently building it again?`,
    `${BACK} {q}. What did that cost you somewhere else in the system?`,
  ],
  narrow: [
    `${BACK} {q} — concretely, what did you write yourself in that path?`,
    `${BACK} {q}. Name the one thing in there you changed with your own hands.`,
    `${BACK} {q} — what did that look like on an actual day?`,
    `${BACK} {q}. Take me to the one file or service you'd open first.`,
  ],
  hedge: [
    `${BACK} {q} — what would you check to be sure?`,
    `${BACK} {q}. How would you verify that today?`,
    `${BACK} {q} — what would convince you that's wrong?`,
  ],
  // Pushed once for a number and still didn't get one. Ask for the evidence instead of
  // the number, which is answerable even when they genuinely don't remember it.
  quantify: [
    `${BACK} {q} — where would that number have shown up, if I asked you to prove it?`,
    `${BACK} {q}. What would you have had to look at to know that was true?`,
    `${BACK} {q} — what was the number you were watching while you worked on it?`,
  ],
};

/* ------------------------------- selection -------------------------------- */

// Variant chosen by hash of the quote, not at random: deterministic (so a demo replays
// identically) but different per claim, so a session never repeats a phrasing.
function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h);
}

const pick = (bank: string[], seed: string) => bank[hash(seed) % bank.length];

function fill(tmpl: string, claim: Claim): string {
  const q = claim.quoteForSpeech || claim.sourceQuote;
  return tmpl.replace("{q}", q).replace("{tech}", techIn(q) || techIn(claim.sourceQuote) || "it");
}

export function turn2Question(claim: Claim): string {
  const marker = MARKER_PRIORITY.find((m) => claim.markers.includes(m));
  // A tech template that can't name the technology reads worse than the generic one.
  const bank =
    marker === "unexplained_tech" && !techIn(claim.quoteForSpeech) && !techIn(claim.sourceQuote)
      ? TURN2_BY_KIND[claim.kind]
      : marker
        ? TURN2_BY_MARKER[marker]
        : TURN2_BY_KIND[claim.kind];

  return fill(pick(bank ?? TURN2_BY_KIND.system, claim.sourceQuote), claim);
}

export function turn3Question(claim: Claim, hint: Turn3Hint): string {
  return fill(pick(TURN3[hint], claim.sourceQuote + hint), claim);
}
