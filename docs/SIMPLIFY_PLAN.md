# Simplify: get the LLM off the conversational path

Measured on this account, 2026-07-26.

## 1. What is actually slow

Per turn, ~25–38s:

| Stage | Time | Verdict |
| --- | --- | --- |
| Saaras STT (16s of audio) | **1.5s** | fast |
| Bulbul TTS (125 chars) | **3.1s** | fast |
| **`sarvam-105b` writing the next question** | **20–33s** | **this is the whole problem** |

The voice conversion is 4.6s of a 30s turn. **Removing speech entirely would save ~15%.**
The model thinking is ~85%.

So: it is not "choking", and it is not the back-and-forth between voice and text. It is one
reasoning model deliberating for 20–30 seconds before it writes a single word.

## 2. Why streaming does not fix it

Streaming works. Here is what it actually returns:

```
first reasoning chunk:   0.4s   (1044 chunks)
first ANSWER   chunk:   12.4s   (14 chunks)
done:                   12.5s
```

It streams *thinking* for 12.4 of 12.5 seconds, then the answer in the last 0.1s. Streaming
gives a progress bar, not a faster answer. There is nothing to show early except the model's
private reasoning — which is the rubric, and must not be shown to the candidate.

## 3. There is no voice conversational model on Sarvam

This was checked, not assumed. `GET /v1/models` returns exactly two models:

```
sarvam-105b, sarvam-30b     ← both TEXT chat, both reasoning models
```

Every speech-to-speech / realtime / voice-agent path returns 404:

```
/v1/realtime            404      /speech-to-speech       404
/v1/realtime/sessions   404      /v1/speech-to-speech    404
/voice-agent            404      /v1/audio/speech        404
/v1/conversations       404      /agents                 404
```

Sarvam's speech products are Saaras (STT) and Bulbul (TTS) as **separate** endpoints. There is
no single voice model that listens and replies. The "STT → LLM → TTS" shape isn't a design
choice we made; it is the only shape this API offers.

Two further reasons not to chase it even if it appeared:

- A speech-to-speech model does not hand you a **verbatim transcript**. Filler rate, hedge
  rate, restarts and the Hindi switch — the entire delivery axis, the thing no other tool has
  — exist only because Saaras `mode: "verbatim"` returns the mess. S2S would delete the
  product's differentiator to save 4.6s.
- It would not be faster anyway. The latency is deliberation, not transcription.

## 4. The simplification that actually makes it conversational

**Stop asking an LLM to write the follow-up questions. Generate them in code.**

This sounds like a downgrade until you re-read `QUESTION_AND_EVAL_SPEC.md` — the spec already
specifies the questions as templates:

> - "You said you owned {X}. What broke most often, and what did you actually change?"
> - "You mentioned {tech}. What was it doing that the simpler option couldn't?"
> - "You said {metric} improved. Improved from what to what, and how did you measure it?"
> - tradeoff: "Why that and not {alternative}? What did you give up?"
> - hedge: "You said you *think* it was {X}. What would you check to be sure?"

And the grill markers are defined as **literal keyword patterns**:

| Marker | Pattern |
| --- | --- |
| `vague_ownership` | "we", "was involved in", "helped with", "part of the team that" |
| `unquantified` | improvement word with no adjacent number |
| `unexplained_tech` | a known technology named, no mechanism verb nearby |
| `unsupported_scale` | "millions of", "at scale" with no basis |
| `hedged` | "I think", "sort of", "probably", "I guess" |

All five are regex-detectable. We already do exactly this kind of matching in
`lib/metrics.ts`. So claim extraction, marker scoring, selection and question construction
are all achievable in **pure code, 0ms**, with no model call and no JSON parsing.

### New per-turn shape

```
release button → STT 1.5s → extract claims + pick + fill template (0ms) → TTS 3.1s
                                                                        ≈ 4.6s total
```

With the pre-cached acknowledgement playing instantly on release, the perceived wait is ~0
and the next question lands in under 5 seconds. **That is conversational.**

### Where the LLM stays

| Call | When | Why it can stay slow |
| --- | --- | --- |
| Resume → Markdown | setup | user is reading their resume anyway |
| Turn 1 question | setup, in background | fire during the resume parse; ready before they click |
| Content judge + instruction | end of session | one wait, once, and they expect a report to take a moment |

Sarvam usage stays central: Saaras verbatim on every answer, Bulbul on every question, plus
the LLM for the resume pass and the report. The differentiator is untouched.

### The honest trade-off

Templated follow-ups are less adaptive than model-written ones. Mitigations:

- The **quote carries the specificity** — "You just said *we were involved in the Kafka side*
  — what was it doing that a plain queue couldn't?" reads as sharp because the quote is
  theirs, not because the sentence was generated.
- Keep 3–4 template variants per (marker × claim kind) and pick by hash of the quote, so it
  never repeats a phrasing within a session.
- Cases the templates can't cover (no marker fires, nothing quotable) fall back to the
  existing role-anchored question.

A judge asking "is the follow-up AI-generated?" gets a stronger answer than before: the
follow-up is *deterministic and inspectable* — here is the exact phrase that triggered it and
the marker that fired. That is more defensible than "the model chose", not less.

## 5. What gets deleted

This is a net **reduction** in code and moving parts:

- `grillPrompt`, `turn3Shape`, the `Turn3Hint` plumbing → replaced by a template table
- `chatJSON` retry + `extractJSON` + `repairTruncated` on the critical path → not needed
  (still used by the report call)
- quote validation regenerate-loop → unnecessary; a quote extracted in code is exact **by
  construction** and can never be a paraphrase
- 4 of 6 chat calls per session → credits drop by ~60% instead of rising

## 6. Plan

| Step | Work | Effect |
| --- | --- | --- |
| 1 | `lib/grill.ts` — regex markers, claim extraction, scoring, selection (port the patterns from the spec table) | 0ms extraction |
| 2 | `lib/templates.ts` — question templates keyed by marker × kind, variant picked by quote hash | 0ms questions |
| 3 | Rewire `/api/answer`: STT → grill → template → TTS. Delete the grill chat call | turn ≈ 4.6s |
| 4 | Pre-cached acknowledgement WAVs, played on button release | perceived ≈ 0s |
| 5 | Move turn 1 to a background call during resume parse | instant start |
| 6 | Leave the report as-is (2 calls, end of session) | unchanged |

Roughly 2–3 hours, and the codebase gets smaller. Step 3 is the one that buys the speed;
step 4 is the one that makes it *feel* instant.

Optional hybrid if templated turns read too flat in testing: keep code-generated questions for
turn 2 and let the LLM write only turn 3 (the consequence question, where phrasing matters
most). That is one 20s wait per session instead of two.

---

## 7. Shipped — measured after

All six steps are in. Measured against the live API with a real 16s recording:

| | Before | After |
| --- | --- | --- |
| Follow-up turn (release → question + audio) | 25–38s | **1.3–3.7s** |
| "Start interview" click → first question | 20–40s | **0.4s** (warmed during setup) |
| Dead air after they stop talking | 25–38s | **~0s** (ack plays on release) |
| Chat calls per session | 6 | **4** (markdown, turn 1, content judge, instruction) |
| End-of-session report | 45–60s | unchanged, by design |

The follow-up turn is now STT + TTS and nothing else; when the question happens to be a TTS
cache hit it lands in ~1.3s, and cold it lands in ~3.7s.

What the follow-up path costs in tokens: nothing.

### Where it differs from the plan

- **Person conversion.** Quoting a fragment back verbatim produces "You just said I was
  involved in the Kafka side", which reads as confusion when spoken, because quotation marks
  are inaudible. `quoteForSpeech` now swaps first person for second ("you were involved in
  the Kafka side") — the spec's own worked example does the same thing. `sourceQuote` stays
  verbatim for display and scoring.
- **Filters speech needed that the spec doesn't mention.** Real verbatim transcripts throw up
  fragments that pass every marker test and still can't be read aloud. Three filters were
  added: a quote must assert something (a subject or a verb — kills "kind of a bottleneck"),
  must be about something (kills "sort of the team"), and must not be a counterfactual
  (kills "we probably could have measured it better", which grills a hypothetical).
- **A stutter is not a clause break.** "involved in the, the Kafka side" is one claim; the
  comma is a restart. Splitting there stranded the subject and lost the `vague_ownership`
  marker, which is why the spec's worked example scored 3 by hand and 2 in code. Fixed —
  extraction now reproduces the spec's Part 5 example exactly, including the selection.
- **A stray hedge attaches to its neighbour.** In "I led the team, umm, sort of." the hedge
  lands in its own clause. It now attaches to the claim it points at, forward for "I think"
  and backward for "sort of", within two clauses, and never from a counterfactual.
- **Q1 capitalisation is repaired in code** (`fixQuoteCase`), not asked for twice. Resume
  bullets start with a capital, and "Your resume says you Owned the Kafka pipeline" was
  surviving the prompt rule roughly half the time.
