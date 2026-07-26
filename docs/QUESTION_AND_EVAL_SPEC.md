# Umm — Question Strategy & Evaluation Ruleset

**Companion to `BUILD_PLAN.md`. This document defines the interview logic and scoring. Implement exactly as specified — the thresholds and rules here are the product, not placeholders.**

---

## Part 1 — The question funnel

Three turns. Each has a different job. **Never change topic at turn 3.**

```
Turn 1   BROAD        harvest material
Turn 2   SPECIFIC     test whether the material is real
Turn 3   CONSEQUENCE  test whether they understood the tradeoff
```

### The citation rule — applies to every question

**Every question must name where it came from before it asks anything.** A question with no visible source sounds generated. A question that cites its source sounds like a person holding your resume.

Two source types, and the wording must make clear which one it is:

| Source | Framing | Example |
| --- | --- | --- |
| **Resume** | "Your resume says…" / "It says here you…" | "Your resume says you *reduced p99 latency by 40%* at Razorpay — from what to what?" |
| **Their own answer** | "You just said…" / "A minute ago you said…" | "You just said you were *involved in the Kafka side* — what was it doing there?" |

**The quote must be exact.** This is the part that needs enforcement, not just instruction:

1. Extraction stores `sourceQuote` as an **exact substring** of the source text — resume text or transcript. Never a summary.
2. The question generator receives that exact string and is required to reproduce it unchanged.
3. **Validate before speaking:** assert `sourceQuote` appears verbatim in the source. If it doesn't, regenerate once. If it fails twice, fall back to the no-quote form below.

A paraphrase presented as a quote is the single easiest thing for a judge to catch — they'll be reading the resume on screen while listening.

**Quote hygiene:**
- Maximum 12 words. Trim to the load-bearing fragment, don't quote a whole bullet.
- Question body stays under 30 words *excluding* the quote; total under 45.
- **When quoting the candidate's own speech, use a cleaned version** — fillers and restarts stripped. Keep the verbatim string for metrics, but never read someone's "umm, we, we built" back to them mid-interview. It sounds like mockery and it breaks the interviewer illusion. Clean for speech, verbatim for scoring.
- The quote is spoken by TTS, so quotation marks are inaudible. The framing phrase is what creates the boundary — "your resume says you *X*, and I want to know *Y*" reads clearly aloud. Never rely on punctuation to do that work.

**No-quote fallback:** if extraction produced nothing quotable, anchor to the role instead and never invent a quote: *"In your most recent role at {company} — what did you own?"*

**Show the citation in the UI.** Highlight the exact resume line or transcript fragment the question came from. It costs nothing and it makes the reasoning legible on stage.

### Turn 1 — the harvesting question

Turn 1 is **not primarily for scoring.** Its job is to produce grillable material. Score it, but weight it lightest.

Generate one question from the resume, citing it, in this shape:

> "Your resume says you *{exact quote from most recent role}* — walk me through what you actually owned there day to day, and the piece you'd call most yours."

Constraints:
- Cites the resume per the citation rule above
- Anchored to the most recent role
- Deliberately open — invites 60–90 seconds
- Asks for **scope** and **personal contribution** in the same breath, because the gap between those two is where most weak claims live
- Body under 35 words excluding the quote, phrased the way a person speaks, not the way a form reads

### Between turns — the extraction step

After every answer, one LLM call extracts a `Claim[]` from the verbatim transcript:

```ts
type Claim = {
  source: "resume" | "spoken";
  sourceQuote: string;      // EXACT substring of the source text — validated, never a summary
  quoteForSpeech: string;   // same fragment, fillers/restarts stripped, for TTS
  kind: "system" | "technology" | "ownership" | "metric" | "decision";
  markers: string[];        // which grill markers fired
  grillScore: number;       // 0–5
};
```

**Grill markers — one point each:**

| Marker | Fires when | Example |
| --- | --- | --- |
| `vague_ownership` | "we", "was involved in", "helped with", "part of the team that" | "we built the payments service" |
| `unquantified` | improvement claimed, no number | "improved performance a lot" |
| `unexplained_tech` | technology named, role in the system not explained | "we used Kafka" |
| `unsupported_scale` | scale claimed, no basis given | "millions of users" |
| `hedged` | the claim itself was hedged | "I think I owned most of it" |

**Selection rule:** attack the claim with the highest `grillScore`. On a tie, prefer `ownership` > `system` > `metric` > `technology` > `decision`.

**Store `markers` and show them in the UI.** "Asked because: vague ownership + unexplained tech" is a strong demo moment — it proves the follow-up was reasoned, not random.

### Turn 2 — the specific question

Attack the selected claim. Ask for mechanism, not opinion.

Good shapes:
- "You said you owned {X}. What broke most often, and what did you actually change?"
- "You mentioned {tech}. What was it doing in your system that the simpler option couldn't?"
- "You said {metric} improved. Improved from what to what, and how did you measure it?"

Rules:
- **Open with the citation**, using `quoteForSpeech` and the framing that matches `source`. This is what makes it feel like a conversation rather than a quiz.
- One question. No compound questions — "and also, how did you..." lets them pick the easy half.
- Body under 30 words excluding the quote.
- Same topic as the selected claim. Always.

### Turn 3 — the consequence question

Stay on the exact same thread. This is the level where thin knowledge becomes visible, because it asks for a judgment rather than a recall.

Choose based on turn 2's answer:

| Turn 2 answer | Turn 3 shape |
| --- | --- |
| Specific and confident | Tradeoff: "Why that and not {plausible alternative}? What did you give up?" |
| Vague or deflected | Narrow harder: "Concretely — what did *you* write?" |
| Hedged on one point | Attack the hedge: "You said you *think* it was {X}. What would you check to be sure?" |

Rules:
- Cite turn 2's answer, not the resume — by turn 3 the live thread is the source. "A minute ago you said…" is the right framing.
- Never introduce a new topic. Depth is the point.
- Never ask a question whose answer is a fact lookup. Ask for a decision, a tradeoff, or a verification method.
- Body under 30 words excluding the quote.

---

## Part 2 — Evaluation

Two independent axes. **They must never contaminate each other.**

| Axis | How | Source |
| --- | --- | --- |
| **Content** | LLM-judged | transcript text only |
| **Delivery** | Computed | metrics only |

Hard rules for the judging call:
- Content is judged from the transcript **only**. The LLM must never see the delivery metrics.
- Delivery is computed. **The LLM never scores delivery.**
- Never penalise content for fillers. Never reward delivery for a good answer.

### Content — 4 parameters, 0–3 each

Every score requires a short quote from their own transcript as evidence. **Default is the low band unless evidence exists** — no praise inflation.

**1. Specificity**
| | |
| --- | --- |
| 0 | Generalities only. No named systems, numbers, or decisions. |
| 1 | One concrete detail. |
| 2 | Several concrete details; some claims still unsupported. |
| 3 | Named systems, real numbers, and a decision they can defend. |

**2. Ownership clarity**
| | |
| --- | --- |
| 0 | All "we". Personal contribution unidentifiable. |
| 1 | Mostly "we", one "I". |
| 2 | Personal contribution stated but its boundary is fuzzy. |
| 3 | Exactly what they did, and what they didn't, is clear. |

**3. Depth under follow-up** *(computed across turns — the most predictive parameter)*
| | |
| --- | --- |
| 0 | Got vaguer when pushed. |
| 1 | Repeated the same level of detail in different words. |
| 2 | Added detail but not mechanism. |
| 3 | Went a level deeper each time it was pushed. |

**4. Structure**
| | |
| --- | --- |
| 0 | No shape. Wandered. |
| 1 | Some sequence. |
| 2 | Situation and action clear, outcome missing or vague. |
| 3 | Situation → action → outcome, in order, without padding. |

**Content band:** total 0–12. `0–4 thin` · `5–8 workable` · `9–12 solid`

### Delivery — 5 measures, computed

**Always rates per 100 words, never raw counts.** Raw counts punish people for answering at length, which would be wrong and easy for a judge to attack.

| Measure | Thresholds |
| --- | --- |
| **Filler rate** /100 words | `0–2 clean` · `3–5 noticeable` · `6+ distracting` |
| **Hedge rate** /100 words | `0–2 assured` · `3–5 tentative` · `6+ undermining` |
| **Restarts** (raw, per answer) | `0–1 fine` · `2–3 choppy` · `4+ struggling` |
| **Pace** (WPM) | `<110 slow` · `110–160 good` · `>160 rushed` |
| **Language switch** | reported, **never scored** — see below |

**Delivery band:** `steady` if at most one measure is outside its best band; `shaky` otherwise.

### The language-switch rule — read this carefully

A switch out of English is **reported as information, never counted as a fault.** No points deducted, no negative wording anywhere in the UI or the report.

It is treated as a **pressure marker**: it tells you *where* the difficulty was, so it points at the topic to rehearse. Phrase it that way and only that way:

> "You switched to Hindi while explaining the Kafka consumer group. That's usually where the answer felt least settled — worth rehearsing that one."

Rationale, and worth saying on stage if a judge asks: this is a code-mixing-native audience. A tool that scolds Indian engineers for speaking Hindi under pressure is both wrong and ugly. The signal is *location*, not deficiency. This is also the clearest reason the build needs Sarvam rather than an English-only stack — no other STT can even see the switch.

### The confidence gap — the headline output

Cross the two bands. This 2×2 is the product's thesis, and it belongs at the top of the report:

| | Delivery steady | Delivery shaky |
| --- | --- | --- |
| **Content solid** | **Ready** — go interview | **Rehearse** — you know this, you don't sound like you know it |
| **Content thin** | **Study** — you sound convincing and you're not. Highest-risk quadrant. | **Rebuild** — start with the material |

Two of these are non-obvious and worth naming out loud in the demo: **Rehearse** is the one every other tool misses, and **Study** is the one candidates never self-diagnose, because sounding fluent feels like competence.

---

## Part 3 — Report format

Show, in this order:

1. **Quadrant verdict** — one of the four, one sentence of explanation
2. **Per-turn strip** — question, the verbatim transcript with stumbles intact, the 5 delivery numbers with their band labels
3. **Content scorecard** — 4 parameters, score, and the quote that justifies it
4. **One instruction** — a single sentence, one action, tonight

**Every number on screen displays its threshold next to it.** `Fillers: 7 per 100 words (6+ = distracting)`. Numbers without visible thresholds read as a black box and invite a judge to ask what they mean.

**Show the verbatim transcript with the mess left in.** It is the most convincing artifact in the build — the proof that ordinary transcription would have deleted the evidence.

### The single instruction

One sentence. One action. Specific enough to do in ten minutes tonight.

- Good: "Re-answer the Kafka question out loud twice, starting with the number, and don't say 'basically'."
- Bad: "Work on being more confident and structured in your responses."

---

## Part 4 — Prohibited outputs

Do not generate, display, or compute any of these. Each is unfalsifiable, and each invites an attack the build cannot survive:

- A single composite score out of 100
- Any hireability, employability, or pass/fail prediction
- Personality traits, or confidence described as a trait rather than an observed event
- Accent assessment, pronunciation scoring, or fluency judgement
- Comparison against other users or any implied percentile
- Inference about content quality from delivery metrics, or the reverse
- A paraphrase presented as a quote — every quoted fragment must be a validated exact substring of the resume or the transcript

Stick to observable events and published thresholds. Everything on screen must be traceable to either a quote or a counted token.

---

## Part 5 — Worked example

**Resume line:** *"Owned payments reconciliation pipeline; improved throughput at scale."*

**Turn 1:** "Your resume says you *owned payments reconciliation pipeline* — walk me through what that meant day to day, and the piece that was most yours."

**Answer (verbatim):** *"So umm basically we... we built the payments reconciliation service, and I was involved in the, the Kafka side of it mostly, and we improved performance quite a lot."*

**Extraction:**
| `sourceQuote` (exact) | `quoteForSpeech` | Source | Kind | Markers | Grill |
| --- | --- | --- | --- | --- | --- |
| "we built the payments reconciliation service" | same | spoken | ownership | vague_ownership, unexplained_tech | 2 |
| "I was involved in the, the Kafka side" | "involved in the Kafka side" | spoken | ownership | vague_ownership, unexplained_tech, hedged | 3 |
| "we improved performance quite a lot" | same | spoken | metric | vague_ownership, unquantified | 2 |

Selected: the Kafka claim, grillScore 3. Note the cleaned quote — the doubled "the, the" is kept for metrics and dropped for speech.

**Turn 2:** "You just said you were *involved in the Kafka side* — what was Kafka doing there that a plain queue couldn't?"

**Turn 3** *(turn 2 came back vague)*: "A minute ago you said *it handled the ordering* — concretely, what did you write yourself in that path?"

**Delivery, turn 1:** 32 words, 8.4s → fillers 2 (6.3/100 → distracting), hedges 0, restarts 2 (choppy), pace 229 WPM (rushed) → **shaky**

**Content:** specificity 1, ownership 0, depth 1, structure 1 = 3 → **thin**

**Verdict:** Rebuild. *"The material isn't there yet on this one — you named Kafka but not what it was doing."*

**Instruction:** "Write down, in one sentence, what Kafka did in that pipeline that a queue couldn't. Then say it out loud without the word 'basically'."
