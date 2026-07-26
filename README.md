# Umm

*it counts the things you didn't mean to say*

A voice mock-interviewer. It reads your resume, asks a question out loud, listens to your
spoken answer, asks a follow-up **based on what you actually said**, and after 3 turns tells
you where you were weak — on **content** and on **delivery**.

Delivery is the differentiator. Sarvam's Saaras STT runs in `mode: "verbatim"`, which keeps
the fillers, restarts and mid-sentence language switches that ordinary speech-to-text
normalises away. That mess is the signal.

## Run

```bash
npm install
npm run dev          # http://localhost:3000
```

`MOCK=1` is the default in `.env` — the entire flow (question → record → transcript →
metrics → follow-up → report) runs with **zero API credits** on canned data.

To go live: put your key in `.env` and set `MOCK=0`, then restart the dev server.

```
SARVAM_API_KEY=your-key
MOCK=0
```

## Resume input

Two paths, and the fallback cannot fail:

1. **PDF upload** — `unpdf` extracts the text locally (free), then one Sarvam pass restructures
   it into Markdown, which is rendered on screen and fed to the interviewer. Structured
   Markdown is much better context than a wall of broken PDF line-wraps.
2. **Textarea** — always available. Nothing is rendered as Markdown until a parse finishes
   or the text is edited by hand, so a half-parsed resume is never previewed.

The Markdown pass is best-effort: if it fails, times out, or returns something that doesn't
look like the resume, the route falls back to the raw extracted text and sets
`structured: false`. A bad PDF degrades to a paste; it can never block an interview.

Sarvam has no document-parse endpoint on this account (`/parse/*` all 404), so the Markdown
step goes through chat.

## Question funnel & evaluation

Implements `docs/QUESTION_AND_EVAL_SPEC.md`.

**Funnel** — turn 1 broad (harvest material from the resume), turn 2 specific (is the
material real), turn 3 consequence (did they understand the tradeoff). Turn 3's shape —
tradeoff / narrow harder / attack the hedge — is picked deterministically in code from
turn 2's extraction, not by another model call.

**Citation rule, enforced not requested.** Every question opens by naming its source. For
turns 2 and 3 the `sourceQuote` is *sliced out of the transcript in code*, so it is an exact
substring by construction and cannot be a paraphrase — see Latency below. For turn 1, which
is still model-written, the quote is validated against the resume (`quoteIsReal` in
`lib/store.ts`), regenerated once on failure, then falls back to the no-quote form. Quotes
read aloud use `quoteForSpeech` — stumbles stripped, first person swapped for second, hedges
deliberately left in; the verbatim string is kept for display and scoring. A fragment already
read back to them is never re-quoted (`session.usedQuotes`).

**Two axes, uncontaminated.** Delivery is computed in `lib/metrics.ts` and the LLM never
scores it. Content is judged by an LLM that never sees the metrics. These are separate
calls — the report is 2 calls, not 1, specifically so the judge can't see delivery. The
instruction call is the only place both axes meet.

**Rates, not counts.** Fillers and hedges are per 100 words, so answering at length is not
punished. Every number on screen shows its thresholds next to it.

**Language switch is reported, never scored.** It's a pressure marker pointing at the topic
to rehearse. It is excluded from the delivery band and the instruction prompt forbids
framing it as a fault.

Two places the spec left a gap, decided here and flagged in code:

- The 2×2 has two content rows but scoring has three bands, so the row boundary is
  total ≥ 7 of 12 (`quadrant()` in `lib/metrics.ts`).
- "At most one measure outside its best band" is averaged per answer across the session, so
  a 3-turn session isn't judged more harshly than a 1-turn one.

## Latency — the follow-up questions are generated in code

Measured on this account: Saaras STT is 1.5s, Bulbul TTS is 3.1s, and `sarvam-105b` takes
**20–33s** to write one question. The voice round trip was never the problem; the model
deliberating was ~85% of every turn. Streaming doesn't help either — it streams *thinking*
for 12.4 of 12.5s and the answer in the last 0.1s, and the thinking is the rubric, which
can't be shown to the candidate. Full measurements in `docs/SIMPLIFY_PLAN.md`.

So turns 2 and 3 don't call a model at all. The spec defines the five grill markers as
literal keyword patterns and the follow-up questions as templates, so:

```
release button → STT 1.5s → extract + score + select + fill template (0ms) → TTS ≈ 1.5s
```

- `lib/grill.ts` — clause splitting, the five markers as regexes, `kind`, `grillScore`,
  and the spec's selection rule. Also the counterfactual / dangling-predicate filters that
  real verbatim speech turns out to need.
- `lib/templates.ts` — 2–3 phrasings per (marker × kind) and per turn-3 shape, chosen by
  hash of the quote: deterministic across replays, never repeated within a session.

**Measured: 1.3–3.7s per follow-up turn, down from 25–38s.** It also removes a failure mode
rather than adding one — a code-sliced quote can't be a paraphrase, so the
regenerate-and-revalidate loop is gone, and a judge asking "was that follow-up AI-generated?"
gets the exact fragment and the marker that fired.

The model is kept exactly where waiting is acceptable: the resume→Markdown pass, turn 1
(fired in the background 3s after the resume settles, so "Start interview" responds in
~0.4s), and the end-of-session report.

**Acknowledgements.** `/api/ack` returns six one-second interviewer noises ("Right.",
"Okay — one more on that."), synthesised once and served from the TTS disk cache. One plays
the instant the talk button is released, so the gap is never silence.

## Recording limit

Saaras rejects a single recording over 30 seconds. The UI counts up and auto-stops at 25s,
refuses to upload anything over 30s, and `stt()` maps the API's error to something
actionable if one slips through.

## Credit discipline

- `MOCK=1` by default — all development costs nothing.
- TTS is cached to `.cache/tts/`, keyed by SHA-256 of the text. A repeated question never
  regenerates audio.
- Per real 3-turn session: **4 chat calls** — 1 PDF-markdown, 1 for turn 1, 2 for the report
  (content judge + instruction) — plus 3 STT and 2 TTS (the report isn't spoken). Turns 2
  and 3 cost no tokens at all. That's half the chat calls of the LLM-per-turn design.
- Keep test answers under ~15 s; audio length drives STT cost.
- `max_tokens` is deliberately high (2000–4000) — see below, the cap has to cover the
  model's reasoning trace, not just its answer.

## The reasoning-model trap

Both Sarvam chat models are reasoning models and **thinking cannot be turned off**:
`reasoning_effort` only accepts `low|medium|high`, and `/no_think`, `chat_template_kwargs`
and `thinking:false` are all ignored. `max_tokens` covers the reasoning trace, so a tight
cap returns `content: null`.

Worse, **`sarvam-30b` loops** on these prompts — it derives the right answer inside its
reasoning, doubts it, re-derives it, and never emits `content` (verified null at 4000 tokens
/ 51 s). `sarvam-105b` terminates cleanly with `finish_reason: "stop"`. Hence 105b is the
default; do not "optimise" it back to 30b.

**`max_tokens` is capped at 4096 by the starter tier** — and it covers reasoning *plus*
answer. Headroom cannot be bought: asking for 6000 is not a bigger budget, it is an instant
400 that surfaces as a mysterious one-second failure. `chat()` hard-clamps to
`MAX_TOKENS_LIMIT` so that can't happen again.

Since the ceiling is fixed, the trace has to be made shorter instead, and
**`reasoning_effort: "low"` is what makes everything fit** — on the resume-to-Markdown call
it is the difference between `finish_reason: "stop"` with a complete document and `"length"`
with the answer truncated. Do not remove it.

Three defences remain in `lib/sarvam.ts` for when a trace still overruns: `chat()` falls back
to `reasoning_content`, `extractJSON()` digs out the *last* balanced JSON block of the
expected shape, and `repairTruncated()` closes a JSON tail that was cut mid-object so a
question clipped by a few words still beats a 500.

The symptom to recognise: with caps this tight, failures are **nondeterministic**. The same
resume can succeed in 23s and 500 at 59s depending on how long the model happens to
deliberate. A one-off failure is not proof the input is bad.

## Layout

| Path | Purpose |
| --- | --- |
| `app/page.tsx` | Entire UI. One client component, four states. |
| `app/api/resume/route.ts` | PDF in → local text extraction → Markdown via one chat call |
| `app/api/session/route.ts` | Resume text → Q1 + audio (the one model-written question) |
| `app/api/answer/route.ts` | Audio → transcript, metrics, next question or report |
| `app/api/ack/route.ts` | Six cached interviewer noises, played on button release |
| `lib/grill.ts` | Claim extraction, the five markers, scoring, selection — no model |
| `lib/templates.ts` | The turn 2 / turn 3 question templates |
| `lib/sarvam.ts` | `chat()` · `tts()` · `stt()` + mock switch + TTS cache |
| `lib/metrics.ts` | Delivery metrics, bands, thresholds, content rubric, the 2×2 |
| `lib/prompts.ts` | Prompts: markdown, turn 1, content judge, instruction |
| `lib/store.ts` | Session `Map` on `globalThis` + quote validation |
| `lib/mock.ts` | Canned transcripts / responses / silent WAV / sample resume |

`app/api/resume/route.ts` also normalises stray HTML tags back into Markdown — the model
occasionally emits `<h1>`/`<li>` despite being told not to, and react-markdown would render
those as literal text.

## Non-negotiable

STT must stay `mode: "verbatim"` (`lib/sarvam.ts`). Switching it to `"transcribe"` deletes
the delivery signal and the product has no differentiation left.
