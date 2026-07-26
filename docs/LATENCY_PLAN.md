# Making it conversational — measured plan

All numbers below were measured against this account on 2026-07-26, not estimated.

## Where the time actually goes

Per turn, today (~25–38s wall clock):

| Stage | Time | Share |
| --- | --- | --- |
| STT (`saaras:v3`, 16s of audio) | **1.5s** | ~5% |
| Chat — extraction + next question (`sarvam-105b`) | **20–33s** | **~85%** |
| TTS (`bulbul:v3`, 125 chars → 333KB) | **3.1s** | ~10% |

Setup is one markdown call (~29s) plus one turn-1 call (~21–46s).

**The LLM is the entire problem. Speech is already fast.**

## Why streaming does not fix this

Streaming works (`stream: true`, SSE, `delta.reasoning_content` / `delta.content`). But the
ordering kills the idea:

```
first reasoning chunk:  0.4s   (1044 chunks)
first CONTENT   chunk: 12.4s   (14 chunks)
total:                 12.5s
```

The model streams its *thinking* for 12.4 of 12.5 seconds and emits the answer in the last
0.1s. **Streaming cannot make the answer arrive sooner.** It only buys a progress signal.

Same reason `max_tokens` headroom doesn't help: the tier ceiling is 4096 for reasoning +
answer combined, and `reasoning_effort: "low"` is already applied.

## Why caching does not fix this either

- **TTS disk cache** already exists (SHA-256 of text). Real questions are unique per
  candidate, so it only helps repeat demo runs. Keep it; expect ~0 hit rate live.
- **Prompt caching**: `prompt_caching: true` returns 200, but this API silently accepts
  unknown fields (`thinking: false` and `chat_template_kwargs` were both ignored, not
  rejected), so a 200 is not evidence it works. And input tokens aren't the bottleneck —
  generated reasoning tokens are.

## The hard floor

Both available chat models are reasoning models with thinking permanently on. `sarvam-30b`
loops and never returns content; `sarvam-105b` thinks for 12–30s. So a true <2s
conversational turn is **not reachable** on this stack. The realistic target is
**~10–14s of turnaround with the dead air covered**, which reads as conversational even
though it isn't instant.

---

## Plan

### Phase 1 — perceived latency (biggest win per hour, no new API risk)

1. **Pre-cached acknowledgements.** Generate ~8 short interviewer noises once
   ("Right." / "Okay — one more on that." / "Got it, staying on that thread.") and commit
   the WAVs. Play one *immediately* on release of the talk button. Covers the first 2–3s of
   dead air at zero ongoing credit cost. Single highest-impact change.
2. **Text before audio.** `/api/answer` currently waits for TTS before responding. Return
   the question text as soon as it exists and fetch audio from a second endpoint
   (`/api/speak`), so the question appears ~3s earlier and audio starts when ready.
3. **Live thinking ticker.** Use `stream: true` and forward reasoning-chunk *counts* (not
   the text — it leaks the rubric) to drive a progress bar instead of a static spinner.

Effect: perceived wait drops from "30s of nothing" to "instant response, question on screen
in ~10s". No change to real latency.

### Phase 2 — real latency: split the critical path

The grill call currently does three jobs in one prompt (extract claims → score markers →
write question). The model reasons about *all* the rules before emitting anything.

- **Fast call (critical path):** transcript + previous question → `{sourceQuote,
  quoteForSpeech, question}`. Drop the marker taxonomy and selection rules from this prompt
  entirely. Target 8–12s.
- **Background call (not awaited):** claims + markers + grill scores for the UI. The
  "Asked because: vague ownership + unexplained tech" strip fills in a few seconds late.

Also trim the shared prompt prose — every rule listed is a rule the model verifies in its
trace. Measure trace length before/after; expect 20–40% off.

Cost: +1 chat call per turn (+2 per session). Latency: roughly halves the dominant stage.

### Phase 3 — answers longer than 25s, and overlapping STT

The 30s limit is per *request*, not per answer. Two options, and the obvious one is wrong:

- ~~Batch job API~~ — it does exist (`POST /speech-to-text/job/init` → returns a job_id and
  an Azure blob SAS URL → upload → `POST /speech-to-text/job` → poll). But it's an async
  bulk pipeline built for offline files. Wrong tool for a live turn.
- **Client-side chunking (recommended).** Stop and restart `MediaRecorder` every ~20s so
  each segment is a standalone valid file, POST each segment the moment it closes, and
  transcribe them in parallel. Join the transcripts in order.

This removes the cap entirely **and** hides STT latency: by the time they stop talking, every
chunk but the last is already transcribed. Answers become unlimited, STT effectively free.

Caveats to accept: a filler straddling a chunk boundary can be missed (negligible against a
per-100-word rate), and `durationMs` must stay client-tracked across segments so WPM stays
correct.

### Phase 4 — speculative work

1. **Warm the first question.** Fire the turn-1 call in the background as soon as the
   markdown parse lands, while the candidate is still reading their resume. "Start
   interview" then feels instant. Wasted call if they edit the resume afterwards — gate it
   on "no edits for 3s".
2. **Prefetch the report.** Run the content judge over turns 1–2 while they answer turn 3,
   then issue a smaller "revise with turn 3 + depth across turns" call. Cuts the end-of-
   session wait roughly in half.

---

## Expected outcome

| | Now | After |
| --- | --- | --- |
| Dead air after they stop talking | 25–38s | ~0s (ack plays instantly) |
| Question on screen | 25–38s | 8–12s |
| Answer length limit | 25s | unlimited |
| End-of-session report | 30–45s | 15–20s |
| Chat calls per session | 6 | 9–10 |

The credit cost goes up roughly 60% per session, which is the trade: background extraction
and speculative prefetch buy latency with calls. Worth checking the remaining balance before
switching Phase 2 and 4 on.

## Order of work

Phase 1 first — it is an hour of work and changes the demo more than anything else here.
Phase 3 next if long answers matter for the demo. Phase 2 is the only one that moves the
real number, and Phase 4 only pays off once Phases 1–3 are in.
