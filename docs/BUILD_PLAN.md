# Umm — Barebones MVP Build Plan

*it counts the things you didn't mean to say*

**Handoff document for the building agent. Read the whole thing before writing code.**

Stack: Next.js 15 (App Router) + TypeScript + Tailwind. Sarvam APIs over plain `fetch`.
Target: working end-to-end in 70 minutes.
Hard constraint: **100 Sarvam API credits total.** Credit discipline is a first-class requirement of this build, not an afterthought.

---

## 1. What this is

A voice mock-interviewer for software engineers with 2–6 years of experience.

It reads your resume, asks you a question out loud, listens to your spoken answer, asks a follow-up **based on what you actually said**, and after 3 turns tells you where you were weak — on **content** and on **delivery**.

**The differentiator is delivery.** Every other interview-prep tool grades your answer. This one also measures *how you said it*: fillers, hedges, restarts, pace, and whether you switched out of English under pressure. That signal only exists because Sarvam's Saaras model has a `verbatim` mode that preserves the mess. Ordinary speech-to-text normalises stumbles away and destroys the data.

**Non-negotiable:** STT must run with `mode: "verbatim"`. If a refactor ever changes this to `"transcribe"`, the product has no differentiation left.

---

## 2. Scope

### In scope (v1)

1. Resume in — **PDF upload**, with a textarea as an always-available fallback
2. One question generated from a resume claim, spoken aloud
3. Hold-to-talk recording of the spoken answer
4. Verbatim transcript + 5 delivery metrics computed per answer
5. Two follow-up questions generated from the previous answer
6. Stop after 3 turns, show a report: per-topic content/delivery verdict + one thing to rehearse
7. Mock mode for credit-free development

### Explicitly out of scope (do not build)

- Real-time / streaming voice, barge-in, WebSockets
- Cross-session memory, retake flow, session comparison
- Auth, database, deployment
- Styling beyond plain Tailwind defaults

If you finish early, **stop and report** rather than adding features. Iteration order is decided separately.

---

## 3. Step 0 — Validate the API before writing any code

Do this first. Do not scaffold Next.js until all three curls return 200.

```bash
export SARVAM_API_KEY="..."
```

**Chat** (`POST https://api.sarvam.ai/v1/chat/completions`, OpenAI-compatible):

```bash
curl -s -X POST https://api.sarvam.ai/v1/chat/completions \
  -H "api-subscription-key: $SARVAM_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"model":"sarvam-30b","messages":[{"role":"user","content":"Say OK"}],"max_tokens":10}'
```

**TTS** (`POST https://api.sarvam.ai/text-to-speech`) — returns JSON with `audios: [base64 WAV]`, not binary:

```bash
curl -s -X POST https://api.sarvam.ai/text-to-speech \
  -H "api-subscription-key: $SARVAM_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"text":"Tell me about a system you designed.","target_language_code":"en-IN","model":"bulbul:v3","speaker":"shubh"}' \
  | python3 -c "import sys,json,base64;open('q.wav','wb').write(base64.b64decode(json.load(sys.stdin)['audios'][0]))"
```

**STT — THIS IS THE GATE:**

Record ~20 seconds answering *"why did you leave your last job"* **deliberately badly**. Stall before starting. Restart a sentence twice. Say "umm" and "basically". Switch into Hindi mid-sentence and come back.

```bash
curl -s -X POST https://api.sarvam.ai/speech-to-text \
  -H "api-subscription-key: $SARVAM_API_KEY" \
  -F file=@answer.webm \
  -F model="saaras:v3" \
  -F mode="verbatim"
```

**Read the transcript. Then decide:**

| Outcome | Action |
| --- | --- |
| Fillers, restarts and the language switch are visible in the text | Proceed. Build everything below. |
| Transcript is clean, tidy prose | **STOP and report to the human immediately.** Do not build. The delivery-scoring premise is dead and the product needs replanning. |

Save the recording as `fixtures/answer.webm` and the returned transcript into `lib/mock.ts`. Both are needed for mock mode.

If auth fails with `api-subscription-key`, retry with `Authorization: Bearer $SARVAM_API_KEY` — both are supported.

---

## 4. Credit budget — 100 total

Assume nothing about per-call cost. **After the first successful end-to-end session, check the Sarvam dashboard and report the actual credits consumed by one 3-turn session.** Everything downstream depends on that number.

Rules, in priority order:

1. **`MOCK=1` is the default in `.env.local`.** All development happens with zero credits. Real calls only when the human explicitly flips it.
2. **Cache all TTS to disk**, keyed by SHA-256 of the text. A repeated question must never regenerate. Cache dir: `.cache/tts/`.
3. **Use `sarvam-30b` everywhere during development.** Switch the final-report call to `sarvam-105b` only for real demo runs. Model name lives in one constant.
4. **Cap `max_tokens`** — 200 for question generation, 600 for the report.
5. **Keep test answers under 15 seconds.** Audio length drives STT cost.
6. Rough reserve: ~20 credits dev, ~60 for demo runs and data collection, ~20 buffer. Adjust once the real per-session number is known.

---

## 5. Architecture

```
Browser (app/page.tsx, one client component)
   │  MediaRecorder → webm Blob + durationMs
   ▼
Next.js route handlers  (runtime = "nodejs", NOT edge)
   │
   ├── lib/sarvam.ts    chat() · tts() · stt()   ← the only place fetch touches Sarvam
   ├── lib/metrics.ts   5 delivery numbers from the transcript
   ├── lib/prompts.ts   3 prompt strings
   └── lib/store.ts     in-memory session Map
```

**No database.** Sessions live in a `Map` on `globalThis`:

```ts
// lib/store.ts
type Session = {
  claims: string[];
  turns: { question: string; transcript: string; metrics: Metrics }[];
};
const g = globalThis as unknown as { __sessions?: Map<string, Session> };
export const sessions = (g.__sessions ??= new Map<string, Session>());
```

Attaching to `globalThis` matters: Next's dev server hot-reloads modules and a plain module-level `Map` will silently reset mid-session.

### Files (9 total — do not create more)

| Path | Purpose |
| --- | --- |
| `app/page.tsx` | Entire UI. One client component. |
| `app/api/resume/route.ts` | PDF in → plain text out. Zero API calls. |
| `app/api/session/route.ts` | Resume text in → claims + Q1 + audio out |
| `app/api/answer/route.ts` | Audio in → transcript, metrics, next question or report |
| `lib/sarvam.ts` | `chat()`, `tts()`, `stt()` + mock switch + TTS cache |
| `lib/metrics.ts` | Delivery metric computation |
| `lib/prompts.ts` | The three prompts |
| `lib/store.ts` | Session Map |
| `lib/mock.ts` | Canned transcript, canned LLM responses, 1-byte silent WAV |

---

## 6. API contracts

### `POST /api/resume`

Request: `multipart/form-data` — `file` (PDF)

Extraction only. **Makes no Sarvam calls and costs no credits**, which is why it is safe to build before going live.

```ts
import { extractText, getDocumentProxy } from "unpdf";

const buf = new Uint8Array(await file.arrayBuffer());
const pdf = await getDocumentProxy(buf);
const { text } = await extractText(pdf, { mergePages: true });
```

Guards — all required:
- Reject anything that is not `application/pdf`, and anything over 5 MB
- Wrap extraction in `try/catch` **and** a 15-second timeout
- If extraction yields under 200 characters, treat it as a failure (likely a scanned/image-only PDF)

Response: `{ text: string }` on success, or `{ error: string }` on any failure.

**On failure the UI must not block.** Show a short message — "couldn't read that PDF, paste the text instead" — and leave the textarea usable. A bad PDF must never be able to prevent an interview from starting.

### `POST /api/session`

Request: `{ resumeText: string }`

One `chat()` call. Prompt returns strict JSON:

```json
{ "claims": ["...", "..."], "firstQuestion": "..." }
```

Then `tts(firstQuestion)`.

Response: `{ sessionId, question, audioBase64 }`

### `POST /api/answer`

Request: `multipart/form-data` — `sessionId`, `audio` (webm Blob), `durationMs`

Flow:
1. `stt(audio)` with `mode: "verbatim"` → transcript
2. `computeMetrics(transcript, durationMs)`
3. Store the turn
4. If `turns.length < 3`: one `chat()` call for the follow-up, then `tts()`
5. If `turns.length === 3`: one `chat()` call for the report — **no TTS on the report**

Response:

```ts
{
  transcript: string;
  metrics: Metrics;
  done: boolean;
  question?: string;         // when done === false
  audioBase64?: string;      // when done === false
  report?: Report;           // when done === true
}
```

### Forwarding audio to Sarvam from a route handler

```ts
const fd = new FormData();
fd.append("file", audioBlob, "answer.webm");   // filename is required
fd.append("model", "saaras:v3");
fd.append("mode", "verbatim");
// no Content-Type header — let fetch set the multipart boundary
```

Saaras accepts WebM directly. **No ffmpeg or transcoding step.**

---

## 7. Delivery metrics — `lib/metrics.ts`

Pure function. No API calls. Input: verbatim transcript + `durationMs`.

```ts
export type Metrics = {
  fillers: number;
  hedges: number;
  restarts: number;
  wpm: number;
  languageSwitch: boolean;
};
```

- **fillers** — `umm, uh, er, matlab, basically, actually, you know, like` (word-boundary matched, case-insensitive)
- **hedges** — `i think, maybe, sort of, kind of, probably, i guess, i believe`
- **restarts** — immediately repeated word (`the the`), or an interrupted clause followed by a restart of the same opening word
- **wpm** — word count ÷ (durationMs / 60000)
- **languageSwitch** — any Devanagari codepoint present (`/[\u0900-\u097F]/`)

**Time-to-first-word is NOT in v1.** It needs word-level timestamps from the STT response. Deferred.

---

## 8. Prompts — `lib/prompts.ts`

All three demand raw JSON. Parse defensively: strip ``` fences, `JSON.parse` in a `try/catch`, retry once with a "return only valid JSON" nudge, then fail with a readable error. Do not rely on a `response_format` parameter being supported.

**1. Claims + first question.** Given resume text, find 5 *soft* claims — quantified-sounding but unverifiable, vague ownership ("led a team" with no size), unexplained gaps, short stints. Return the claims plus one question that attacks the softest one. One question, under 30 words, phrased like a real interviewer speaking.

**2. Follow-up.** Given the resume claims, the previous question, and the verbatim transcript: generate a follow-up that pulls a thread from what they actually said. If they named a technology, go at that technology. If they hedged, push on the hedged thing. One question, under 30 words. Do not change topic.

**3. Report.** Given claims, all 3 questions, all 3 verbatim transcripts, and all 3 metrics objects, return:

```json
{
  "topics": [
    { "name": "...", "content": "solid|thin", "delivery": "steady|shaky", "why": "one sentence" }
  ],
  "rehearseTonight": "one sentence, one concrete instruction"
}
```

Judge **content** from the transcript. Judge **delivery** from the metrics only — never infer delivery from content. Where content is solid but delivery is shaky, say so explicitly: that combination is the product's main insight.

---

## 9. Resume input — two paths, one of which cannot fail

**Path A — PDF upload.** Primary path, and what gets demoed. `npm i unpdf`. Extracted text lands *in the textarea*, editable, so the person can see and fix what was parsed before starting.

**Path B — textarea.** Always visible, never hidden behind the upload. Pre-filled with a realistic sample SWE resume so testing needs zero typing and the demo can start in one click if the upload misbehaves.

The reason PDF flows through the textarea rather than straight into `/api/session`: a parse failure then degrades into a paste, instead of killing session creation. Build it in that order and the upload can never be on the critical path.

**Build order matters here.** Get the full mock loop working first (§11 minutes 15–40), then add PDF. It costs no credits, so it slots in before the switch to live calls.

Known Next.js gotcha: if the bundler complains about `unpdf`, add it to `serverExternalPackages` in `next.config.ts`. The route must be `runtime = "nodejs"`.

---

## 10. UI — `app/page.tsx`

One client component, one column, plain Tailwind. Four states: `setup → asking → answering → report`.

- Setup screen: "Upload resume (PDF)" file input, textarea below it, "Start interview" button. Upload fills the textarea; the textarea stays editable.
- Question text on screen **and** auto-played: `new Audio("data:audio/wav;base64," + audioBase64)`
- Hold-to-talk button (`mousedown`/`mouseup`, plus `touchstart`/`touchend`). `MediaRecorder` on the mic stream. Track `durationMs` client-side.
- After each answer: show the verbatim transcript and the 5 metrics as plain text. **Show the raw transcript with the stumbles in it** — that visible mess is the demo's most convincing artifact.
- Turn counter: "Question 2 of 3"
- Report screen: topic list + the one rehearse instruction

No animations, no charts, no polish. Function only.

---

## 11. Build order and timing

| Min | Step | Done when |
| --- | --- | --- |
| 0–10 | **Step 0 curls, including the verbatim gate** | 3× 200 responses; verbatim confirmed preserving the mess |
| 10–15 | `create-next-app` (ts, tailwind, app router). `lib/sarvam.ts` with mock mode and TTS cache. `lib/mock.ts`, `lib/store.ts` | `MOCK=1` returns canned data |
| 15–25 | Both route handlers, wired to mock | `curl` to `/api/session` returns a question |
| 25–40 | `app/page.tsx` — full 4-state loop against mock | 3 turns and a report, zero credits spent |
| 40–48 | `app/api/resume/route.ts` + upload control. Test on your own real resume PDF. | PDF text lands in the textarea |
| 48–53 | `lib/metrics.ts` + prompts finalised | Metrics correct on the saved fixture transcript |
| 53–63 | Flip `MOCK=0`. One real end-to-end session. **Report actual credits used.** | Real 3-turn session completes |
| 63–70 | Second real run. Commit. Screen-record the working flow. | Recording saved |

**Minute 10 is a hard gate.** Do not proceed past it on a failed verbatim test — stop and report.

**Have the screen recording done before touching anything else.** A recorded working run is worth more than any additional feature.

---

## 12. Definition of done

- [ ] Verbatim mode confirmed to preserve fillers, restarts and language switches
- [ ] PDF upload extracts text from a real resume into the textarea
- [ ] A corrupt or image-only PDF degrades to "paste instead" without blocking the flow
- [ ] Resume in → spoken question → spoken answer → **contextual** follow-up → 3 turns → report
- [ ] Verbatim transcript with visible stumbles shown on screen for every turn
- [ ] All 5 delivery metrics computed and displayed
- [ ] Report separates content from delivery and ends with one instruction
- [ ] `MOCK=1` runs the entire flow with zero API calls
- [ ] TTS disk cache working — repeated question makes no second call
- [ ] Actual credits per session measured and reported
- [ ] Screen recording of a full successful run saved

---

## 13. Reference — verified API details

Base URL: `https://api.sarvam.ai`
Auth header: `api-subscription-key: <KEY>` (or `Authorization: Bearer <KEY>`)

| Purpose | Endpoint | Key params | Returns |
| --- | --- | --- | --- |
| Chat | `POST /v1/chat/completions` | `model: sarvam-30b` \| `sarvam-105b`, `messages`, `max_tokens` | `choices[0].message.content` |
| STT | `POST /speech-to-text` (multipart) | `file`, `model: saaras:v3`, `mode: verbatim` | `transcript` |
| TTS | `POST /text-to-speech` (JSON) | `text`, `target_language_code: en-IN`, `model: bulbul:v3`, `speaker: shubh` | `audios[0]` — base64 **WAV** |

Notes:
- Saaras `mode` options: `transcribe`, `translate`, `verbatim`, `translit`, `codemix`. We use `verbatim`; `codemix` is an iteration option for cleaner Hinglish rendering.
- Bulbul v3: 2500 char limit, `pace` 0.5–2.0, 30+ voices. Verify `speaker: "shubh"` in Step 0; swap from the voices list if rejected.
- PDF extraction uses `unpdf` (`npm i unpdf`) — ESM-friendly and no native dependencies, unlike `pdf-parse`. Add to `serverExternalPackages` in `next.config.ts` if bundling complains.
- Route handlers must be `runtime = "nodejs"`. Buffers and FormData file handling will not behave on edge.
- An `npm install sarvamai` SDK exists. **Use plain `fetch` anyway** — fewer moving parts and one file owns all API contact.
