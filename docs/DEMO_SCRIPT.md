# Demo script — Anish_Gupta.pdf

Three answers, scripted so that every capability in the build fires at least once. The
extraction, marker firing, question selection and delivery bands below were **run against
`lib/grill.ts` / `lib/templates.ts` / `lib/metrics.ts`**, not guessed — the transcripts
produce exactly the markers and follow-ups shown.

Speech-to-text won't reproduce your words character for character, so treat each expected
question as *the shape you should get*, and keep the contingency table at the bottom open.

---

## 0 · Before you start

| Check | Why |
| --- | --- |
| `MOCK=0` in `.env`, dev server restarted | Mock mode replays canned transcripts and ignores your voice entirely |
| `SARVAM_API_KEY` set | STT + TTS + the two report calls are real |
| Mic permission already granted in the browser | The first `getUserMedia` prompt eats ten seconds of stage time |
| **Do a full dry run once on the same machine** | `tts()` caches by `sha256(model:speaker:text)` under `.cache/tts/`. Turn 1's question is deterministic from the resume, so a rehearsal makes the opening voice instant |
| Do not refresh the tab mid-interview | There is no server-side session (`lib/store.ts`) — the page *is* the store |

Each answer must land between 0.7 s and 25 s. The scripted answers are 45–55 words ≈ 21–23 s
at a normal speaking pace. The recorder auto-submits at 25 s.

---

## 1 · Setup screen — the resume pipeline

Upload `Anish_Gupta.pdf`. Two things to say while it parses:

1. **`unpdf` extracts, `sarvam-105b` restructures.** The raw extraction drops `fi`/`fl`
   ligatures — this resume contains *first revenue*, *first-ever*, *specific*, *profiles*,
   *workflow*. The markdown prompt (`lib/prompts.ts:markdownPrompt`) has an explicit repair
   rule for exactly that. Toggle **Edit** and show the restored words.
2. **The preview is editable, and that is load-bearing.** Point at the caption under the
   Start button: the turn-1 request is already in flight, fired 3 s after you stopped
   editing. When it flips to *"First question is ready — this starts straight away"*, that's
   a prefetched Sarvam call, not a cached string.

### Do this one edit before starting

The PDF puts the company on one line and the title on the next, so the restructured
heading often comes out company-first. `roleFromResume()` reads the first `### ` heading,
so make it read:

```markdown
### Software Engineer II, **Kello.ai** (June 2025 – Present)
```

Then the opener names the role correctly even if the model call fails outright — worth
saying out loud, because that's the point of the fallback.

---

## 2 · Turn 1 — the opener

Turn 1 is **always** the same question shape, assembled in code by `openingQuestion()`. The
model only supplies four fields off the resume, and the quote is rejected unless
`quoteIsReal()` confirms it is a literal substring.

> **Expect:** *"Let's start with your most recent role, Software Engineer II at Kello.ai.
> Your resume says you **built GitHub Insights, a recruiter-facing tool** — walk me through
> what you actually owned there day to day, and the piece you'd call most yours."*

The bolded fragment will be one of the Kello bullets (`shipped sherpa.kello.ai…`,
`built GitHub Insights…`, `architected identity resolution…`). Any of them works; the
answer below stays valid because it names GitHub Insights *and* Elasticsearch.

Hit **Play again** once to show the question is spoken, not just printed.

### 🎤 Answer 1 — say this, stumbles included

> So umm, basically we, we built GitHub Insights, and we were, we were attributing commits
> to specific technologies. I was involved in the Elasticsearch layer that serves millions
> of profiles. **मुझे लगता है** the ranking part was, I think, the hardest bit, and we
> improved it quite a lot.

Say the Hindi (*mujhe lagta hai*) naturally, mid-sentence. Do not clean up the "we, we".

**What this is engineered to do** — four claims come out, and three markers fire on the one
that wins:

| Claim | Score | Markers |
| --- | --- | --- |
| `I was involved in the Elasticsearch layer that serves millions of profiles` | **3** | `vague_ownership` · `unexplained_tech` · `unsupported_scale` |
| `we improved it quite a lot` | 3 | `vague_ownership` · `unquantified` · `hedged` |
| `we, we built GitHub Insights` | 1 | `vague_ownership` |

All five markers in the spec are visible in one answer. The winner is decided by score,
then `ownership > metric` — that tie-break is why the Elasticsearch fragment beats the
metric one. The stray `I think` sitting in the Devanagari clause gets attached forward to
`we improved it quite a lot`, which is worth calling out: the hedge is never dropped just
because it landed in an unquotable clause.

Also note the Devanagari fragment is **never quoted back** — `hasDevanagari()` blocks it,
because TTS is `en-IN` and reading it back would be mockery. It surfaces in the report
instead, as a pressure marker.

---

## 3 · Turn 2 — no model call at all

> **Expect:** *"You just said **you were involved in the Elasticsearch layer that serves
> millions of profiles**. If Elasticsearch had gone down for an hour, what would have
> broken first?"*

The three things to say while it lands:

- **This took ~4 s, and none of it was a model.** Extraction → template → TTS. The
  "thinking" caption even says so: *"A few seconds — only the voice is a round trip."*
  Turn 2 used to be a 20–33 s `sarvam-105b` call (`docs/SIMPLIFY_PLAN.md`).
- **`I` became `you`, and the stumbles are gone from the spoken quote.** `cleanForSpeech()`
  strips fillers and repeats and flips person — but the *verbatim* string is what gets
  scored. Clean for speech, verbatim for the record.
- **The template was chosen by the marker, and it knows the technology's name.**
  `unexplained_tech` outranks the other four, and `techIn()` fills `{tech}`.

### 🎤 Answer 2 — the answer that fails to answer

> Uh, yeah. Honestly I think we were, we were probably absorbing most of that in Redis, so
> maybe search stays up for a bit. Actually I'm not sure exactly, you know, it was
> basically pretty critical for us.

This is the deliberately weak turn. It produces exactly one claim —
`we were probably absorbing most of that in Redis`, score 3
(`vague_ownership` · `unexplained_tech` · `hedged`) — and its delivery is bad on purpose:
**10.5 fillers / 100 words (distracting)**, **7.9 hedges / 100 words (undermining)**,
**104 WPM (slow)**.

Do not say a number here. That's the whole point.

---

## 4 · Turn 3 — the shape comes from what turn 2 lacked

`pickTurn3Hint()` sees `hedged` on the selected claim and switches to the hedge shape.

> **Expect one of:** *"A minute ago you said **you were probably absorbing most of that in
> Redis** — what would convince you that's wrong?"* · *"…what would you check to be sure?"*
> · *"…how would you verify that today?"*

Two things worth naming:

- It reached **back** to turn 2's thread — `A minute ago you said`, not `You just said` —
  and it did not re-quote turn 1, because `usedQuotes` is carried through the client and
  `selectClaim()` skips anything already read aloud.
- It asked for a **judgment**, not a fact. If turn 2 had been unquantified rather than
  hedged, this would have been the `quantify` shape instead — *"where would that number
  have shown up, if I asked you to prove it?"*

### 🎤 Answer 3 — the one that lands

> Two things would settle it. I would pull the Redis hit rate for that window off Grafana,
> and replay a day of production queries against a Postgres copy to compare p95. I owned
> that query path. Before my change it served 12,000 profiles a minute, after, 100,000.
> Ingestion was not mine.

Clean delivery on every measure (**0 fillers, 0 hedges, 0 restarts, 139 WPM**), and it
supplies each thing the earlier answers withheld: the verification method, a named
mechanism, a before/after number, and an explicit *not mine* boundary. That last clause is
what moves ownership to the top band — "what they did **and didn't** do is clear".

---

## 5 · The report

Two model calls now run, deliberately separate — the caption says *"Scoring what you said
and how you said it"* and it is a genuine 20–40 s wait. Fill it by explaining the split:
the content judge **never sees the delivery metrics**, so a fluent-but-empty answer can't
buy a content point, and the instruction call is the only place the two axes meet.

Walk the report top to bottom:

1. **The quadrant.** Delivery computes to **`shaky`** for this session (verified: more than
   one measured signal outside its best band, averaged across answers). Content is
   LLM-judged, so it's the one number you can't pre-commit — with these three answers it
   should land ≥ 7/12 (depth is the strongest: pushed twice, went a level deeper each
   time), which gives **Rehearse — "You know this, you don't sound like you know it."**
   That line is the product thesis; land on it.
   *If content comes back below 7 you'll get **Rebuild** instead. Still an honest read —
   two of three answers were vague — so say that rather than reaching for the slide.*
2. **"Do this tonight."** One sentence, one physical action, naming the actual topic. This
   is the only prompt that sees both axes, and it's pinned to whatever `focus[0]` is so it
   can't contradict the list underneath it.
3. **"What to work on."** Capped at four, worst first, content before delivery at equal
   severity. Every card is *what happened → what it costs you → what to do tonight*, and
   the evidence is either a quote the judge had to justify its score with or a counted
   number carrying its published threshold. Point at a **Measured** card and a
   **Your words** card side by side — nothing here is generated copy dressed up as data.
4. **"Where the pressure showed."** The Hindi switch from answer 1, reported and never
   scored. Read the wording out loud: *"that's usually the spot where the answer felt
   least settled."* It is excluded from the delivery band by design and can never become a
   focus area.
5. **Scorecard** — each parameter shows its band, the quote behind the score, and an
   explicit *"To reach 3:"* line. No score is shown without the evidence that produced it.
6. **Answer-by-answer record** — expand it. Verbatim transcripts, stumbles left in, every
   measurement next to the threshold it was judged against.

---

## 6 · Contingency table

STT drift can change which claim wins. If the follow-up isn't the one above:

| If turn 2 asks | Say |
| --- | --- |
| *"…improved from what to what?"* / *"how did you measure that?"* | "Umm, honestly I don't have the exact numbers in front of me. It was, I think, a lot better after — the recruiter side felt basically instant compared to before." *(withholds the number → turn 3 becomes the `quantify` shape)* |
| *"…what was your specific piece of that?"* | "So the, the Elasticsearch part was mine mostly. I mean I was involved in the query tuning and, uh, someone else did the ingestion I think." |
| *"…what was the actual volume going through it?"* | "It was, umm, millions of profiles overall. I don't remember the per-minute number, honestly it was just a lot." |
| *"Staying with Software Engineer II at Kello.ai — what's the one piece…"* (no-quote fallback) | Nothing quotable survived the filters. Say that out loud — it never invents a quote — then answer with **Answer 1** and continue |

| If turn 3 asks | Say |
| --- | --- |
| hedge shape — *"what would you check to be sure?"* | **Answer 3** as written |
| `quantify` — *"where would that number have shown up?"* | "It would be in the Grafana dashboard for that service — p95 on the profile endpoint. Before my change it served 12,000 profiles a minute, after, 100,000." |
| `narrow` — *"what did you write yourself in that path?"* | "I wrote the aggregation query and the Redis cache layer in front of it. Before my change the endpoint served 12,000 profiles a minute, after, 100,000. Ingestion was not mine." |
| `tradeoff` — *"what did you give up by going that way?"* | "I gave up write latency — the Elasticsearch index goes stale for about a minute, so a recruiter can see a profile that's sixty seconds old. We took that trade because reads outnumbered writes forty to one." |

Any of the turn-3 answers keeps the report shape intact: clean delivery, a number, a
mechanism, and an ownership boundary.
