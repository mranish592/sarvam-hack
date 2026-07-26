"use client";

import { useEffect, useRef, useState } from "react";
import ReactMarkdown from "react-markdown";
import type { FocusArea } from "@/lib/feedback";
import {
  CONTENT_PARAMS,
  deliveryMeasures,
  type ContentScores,
  type Metrics,
} from "@/lib/metrics";
import type { Citation } from "@/lib/store";

type Stage = "setup" | "asking" | "answering" | "thinking" | "report";

type Turn = {
  question: string;
  citation: Citation | null;
  transcript: string;
  metrics: Metrics;
};

type Report = {
  verdict: { name: string; line: string };
  content: ContentScores;
  contentTotal: number;
  contentBand: string;
  deliveryBand: string;
  instruction: string;
  focus: FocusArea[];
  strengths: string[];
  pressure: string[];
  topic: string;
  turns: Turn[];
};

const TURNS = 3;

// Saaras rejects a single recording over 30 s, so stop well before it rather than
// letting the answer die at the API.
const MAX_ANSWER_MS = 25_000;

export default function Home() {
  const [stage, setStage] = useState<Stage>("setup");
  const [resumeText, setResumeText] = useState("");
  // Nothing is rendered as Markdown until a parse finishes or the text is edited by hand.
  const [preview, setPreview] = useState(false);
  const [parsing, setParsing] = useState(false);
  const [note, setNote] = useState("");
  const [error, setError] = useState("");

  const [sessionId, setSessionId] = useState("");
  const [question, setQuestion] = useState("");
  const [citation, setCitation] = useState<Citation | null>(null);
  const [turns, setTurns] = useState<Turn[]>([]);
  const [report, setReport] = useState<Report | null>(null);
  // The server keeps nothing between requests (see lib/store.ts), so this page is the
  // session store. Everything /api/answer needs lives in the state above plus this.
  const [usedQuotes, setUsedQuotes] = useState<string[]>([]);

  const [recording, setRecording] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const [warmedText, setWarmedText] = useState("");
  const recorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const startedAtRef = useRef(0);
  const tickRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const capRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Pre-synthesised interviewer noises, and the turn-1 request fired before it's needed.
  const acksRef = useRef<string[]>([]);
  const ackIdxRef = useRef(0);
  const warmRef = useRef<{ text: string; promise: Promise<Response | null> } | null>(null);
  // Kept so the question can be played again — a candidate who missed a word shouldn't
  // have to guess at it from the text alone.
  const questionAudioRef = useRef("");

  const turnNumber = turns.length + 1;

  // Only the first question and the report still wait on the model. Follow-ups are
  // generated in code, so they land in about the time TTS takes.
  const modelWait = !sessionId || turns.length >= TURNS - 1;

  const [waited, setWaited] = useState(0);
  useEffect(() => {
    if (stage !== "thinking") return;
    const start = Date.now();
    const id = setInterval(() => setWaited(Math.round((Date.now() - start) / 1000)), 1000);
    return () => clearInterval(id);
  }, [stage]);

  const waitingOn = !sessionId
    ? "Reading your resume"
    : turns.length >= TURNS - 1
      ? "Scoring what you said and how you said it"
      : "Listening back to that answer";

  function play(base64: string) {
    if (!base64) return;
    const audio = new Audio(`data:audio/wav;base64,${base64}`);
    audio.play().catch(() => {}); // autoplay may be blocked; text is on screen anyway
  }

  function playQuestion(base64: string) {
    questionAudioRef.current = base64 ?? "";
    play(base64);
  }

  // Fetch the acks while they're still uploading a resume, so the first release is
  // covered too. Failure is silent — they're cosmetic.
  useEffect(() => {
    fetch("/api/ack")
      .then((r) => r.json())
      .then((j) => {
        acksRef.current = Array.isArray(j.acks) ? j.acks : [];
      })
      .catch(() => {});
  }, []);

  /** Rotate rather than randomise, so the same noise never lands twice in a row. */
  function playAck() {
    const acks = acksRef.current;
    if (!acks.length) return;
    play(acks[ackIdxRef.current++ % acks.length]);
  }

  // Turn 1 is the one follow-up-shaped call the model still makes, and it only needs the
  // resume — so fire it while they're reading the parsed Markdown instead of after they
  // click. Gated on 3s of no edits so an in-progress paste doesn't burn a call.
  useEffect(() => {
    if (stage !== "setup") return;
    const text = resumeText.trim();
    if (text.length < 100 || warmRef.current?.text === text) return;
    const id = setTimeout(() => {
      const promise = fetch("/api/session", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ resumeText: text }),
      }).catch(() => null);
      warmRef.current = { text, promise };
      // Recorded as the text it belongs to, so an edit invalidates it without a flag.
      promise.then((r) => r?.ok && setWarmedText(text));
    }, 3000);
    return () => clearTimeout(id);
  }, [resumeText, stage]);

  /* ------------------------------ setup ------------------------------ */

  async function onUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setParsing(true);
    setNote("Reading the PDF and structuring it…");
    const fd = new FormData();
    fd.append("file", file);
    try {
      const res = await fetch("/api/resume", { method: "POST", body: fd });
      const json = await res.json();
      if (json.text) {
        setResumeText(json.text);
        setPreview(Boolean(json.structured));
        setNote(
          json.structured
            ? "Parsed — check it below and fix anything that came out wrong."
            : "Text extracted, but structuring failed — check it below and edit if needed.",
        );
      } else {
        setNote(json.error ?? "Couldn't read that PDF — paste the text instead.");
      }
    } catch {
      setNote("Couldn't read that PDF — paste the text instead.");
    } finally {
      setParsing(false);
    }
  }

  async function startInterview() {
    setError("");
    setStage("thinking");
    try {
      const text = resumeText.trim();
      // Claim the warmed request if it was built from exactly this text. A Response body
      // reads once, so the ref is cleared either way and a retry refetches.
      const warm = warmRef.current?.text === text ? warmRef.current.promise : null;
      warmRef.current = null;
      const res =
        (await warm) ??
        (await fetch("/api/session", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ resumeText: text }),
        }));
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? "Couldn't start the interview.");
      setSessionId(json.sessionId);
      setQuestion(json.question);
      setCitation(json.citation ?? null);
      setUsedQuotes(json.usedQuotes ?? []);
      setStage("asking");
      playQuestion(json.audioBase64);
    } catch (e) {
      setError((e as Error).message);
      setStage("setup");
    }
  }

  /* ---------------------------- recording ---------------------------- */

  async function startRecording() {
    if (recording) return;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mime = MediaRecorder.isTypeSupported("audio/webm") ? "audio/webm" : "audio/mp4";
      const rec = new MediaRecorder(stream, { mimeType: mime });
      chunksRef.current = [];
      rec.ondataavailable = (ev) => ev.data.size && chunksRef.current.push(ev.data);
      rec.onstop = () => {
        stream.getTracks().forEach((t) => t.stop());
        const durationMs = Date.now() - startedAtRef.current;
        const blob = new Blob(chunksRef.current, { type: mime });
        void submitAnswer(blob, durationMs);
      };
      recorderRef.current = rec;
      startedAtRef.current = Date.now();
      rec.start();
      setRecording(true);
      setElapsed(0);
      setStage("answering");

      // Count up, and cut the recording off before Saaras would refuse it.
      tickRef.current = setInterval(() => setElapsed((e) => e + 0.1), 100);
      capRef.current = setTimeout(stopRecording, MAX_ANSWER_MS);
    } catch {
      setError("Mic access denied — allow the microphone and try again.");
    }
  }

  function stopRecording() {
    if (tickRef.current) clearInterval(tickRef.current);
    if (capRef.current) clearTimeout(capRef.current);
    tickRef.current = null;
    capRef.current = null;
    if (!recorderRef.current) return;
    setRecording(false);
    recorderRef.current.stop();
    recorderRef.current = null;
    playAck(); // covers the STT + TTS gap so the answer is never met with silence
  }

  async function submitAnswer(blob: Blob, durationMs: number) {
    if (durationMs < 700 || blob.size < 500) {
      setError("That was too short — start the recording and speak for a few seconds.");
      setStage("asking");
      return;
    }
    if (durationMs > 30_000) {
      setError("That ran over 30 seconds, which Sarvam won't transcribe in one go. Try again, shorter.");
      setStage("asking");
      return;
    }
    setError("");
    setStage("thinking");

    const fd = new FormData();
    fd.append("audio", blob, "answer.webm");
    fd.append("durationMs", String(durationMs));
    // `turns` is the turns *before* this one, which is exactly what the route expects —
    // it appends the turn it's currently scoring itself.
    fd.append(
      "session",
      JSON.stringify({
        resumeText: resumeText.trim(),
        pendingQuestion: question,
        pendingCitation: citation,
        turns,
        usedQuotes,
      }),
    );

    try {
      const res = await fetch("/api/answer", { method: "POST", body: fd });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? "Something broke.");

      setTurns((prev) => [
        ...prev,
        { question, citation, transcript: json.transcript, metrics: json.metrics },
      ]);

      if (json.done) {
        setReport(json.report);
        setStage("report");
      } else {
        setQuestion(json.question);
        setCitation(json.citation ?? null);
        setUsedQuotes(json.usedQuotes ?? usedQuotes);
        setStage("asking");
        playQuestion(json.audioBase64);
      }
    } catch (e) {
      setError((e as Error).message);
      setStage("asking");
    }
  }

  function reset() {
    setStage("setup");
    setWarmedText(""); // the warmed request was spent on the session just finished
    setTurns([]);
    setReport(null);
    setQuestion("");
    setCitation(null);
    setSessionId("");
    setUsedQuotes([]);
    setError("");
  }

  /* ------------------------------- view ------------------------------ */

  const live = stage === "asking" || stage === "answering";

  return (
    <>
      <header className="sticky top-0 z-10 border-b border-line bg-surface/85 backdrop-blur">
        <div className="mx-auto flex h-14 max-w-3xl items-center justify-between px-5">
          <div className="flex items-baseline gap-2.5">
            <span className="text-[15px] font-semibold tracking-tight">Umm</span>
            <span className="hidden text-xs text-faint sm:inline">
              it counts the things you didn&apos;t mean to say
            </span>
          </div>
          {(live || stage === "thinking") && <Progress current={turnNumber} />}
          {stage === "report" && <span className="chip chip-good">Complete</span>}
        </div>
      </header>

      <main className="mx-auto w-full max-w-3xl px-5 pb-24 pt-8">
        {error && (
          <div className="mb-6 rounded-xl border border-high-line bg-high-bg px-4 py-3 text-sm text-high">
            {error}
          </div>
        )}

        {stage === "setup" && (
          <section className="space-y-5">
            <div className="mb-8">
              <span className="eyebrow">Mock screen · three questions · spoken answers</span>
              <h1 className="mt-2 text-3xl font-semibold tracking-tight">A screen that pushes back</h1>
              <p className="mt-2.5 max-w-xl text-[15px] leading-relaxed text-muted">
                The first question is about your most recent role — walk me through it. The next
                two dig into whatever you just claimed. At the end you get what was weak, what it
                costs you in a real interview, and what to rehearse tonight.
              </p>
            </div>

            <div className="card p-5">
              <span className="eyebrow">Step 1 — your resume</span>
              <input
                type="file"
                accept="application/pdf"
                onChange={onUpload}
                disabled={parsing}
                className="input-file mt-3 block w-full text-sm text-muted"
              />
              <p className="mt-2.5 text-xs text-faint">
                {note || "A PDF gets restructured into Markdown. Pasting the text works just as well."}
              </p>
            </div>

            <div className="card overflow-hidden">
              <div className="flex items-center justify-between border-b border-line bg-line-soft px-5 py-2.5">
                <span className="eyebrow">Step 2 — check it reads right</span>
                <div className="flex rounded-lg border border-line bg-surface p-0.5 text-xs font-medium">
                  <button
                    onClick={() => setPreview(false)}
                    className={`rounded-md px-2.5 py-1 ${!preview ? "bg-line-soft text-ink" : "text-muted"}`}
                  >
                    Edit
                  </button>
                  <button
                    onClick={() => setPreview(true)}
                    className={`rounded-md px-2.5 py-1 ${preview ? "bg-line-soft text-ink" : "text-muted"}`}
                  >
                    Preview
                  </button>
                </div>
              </div>
              {preview ? (
                <div className="md max-h-[26rem] overflow-y-auto p-6">
                  <ReactMarkdown>{resumeText}</ReactMarkdown>
                </div>
              ) : (
                <textarea
                  value={resumeText}
                  onChange={(e) => setResumeText(e.target.value)}
                  placeholder="Upload a PDF above, or paste your resume here."
                  rows={16}
                  className="block w-full resize-y bg-surface p-5 font-mono text-xs leading-relaxed outline-none"
                />
              )}
            </div>

            <div className="pt-1">
              <button
                onClick={startInterview}
                disabled={parsing || resumeText.trim().length < 100}
                className="btn btn-primary w-full py-3.5 text-[15px]"
              >
                Start the interview
              </button>
              <p className="mt-2.5 text-center text-xs text-faint">
                {warmedText && warmedText === resumeText.trim()
                  ? "First question is ready — this starts straight away."
                  : "The first question is written while you read this, so starting is quick."}
              </p>
            </div>
          </section>
        )}

        {live && (
          <section className="space-y-4">
            <QuestionCard
              question={question}
              turnNumber={turnNumber}
              onReplay={() => play(questionAudioRef.current)}
            />

            <div className="card p-6">
              {recording ? (
                <div className="space-y-4">
                  <div className="flex items-center justify-center gap-2.5">
                    <span className="blink h-2.5 w-2.5 rounded-full bg-[#d92d20]" />
                    <span className="font-mono text-2xl tabular-nums">
                      0:{String(Math.floor(elapsed)).padStart(2, "0")}
                    </span>
                  </div>
                  <div className="h-1 overflow-hidden rounded-full bg-line">
                    <div
                      className="h-full rounded-full bg-[#d92d20] transition-[width] duration-100 ease-linear"
                      style={{ width: `${Math.min(100, (elapsed * 1000 * 100) / MAX_ANSWER_MS)}%` }}
                    />
                  </div>
                  <button onClick={stopRecording} className="btn btn-stop pulse w-full py-3.5">
                    Stop and submit
                  </button>
                  <p className="text-center text-xs text-faint">
                    Submits automatically at {MAX_ANSWER_MS / 1000}s — Sarvam transcribes 30s per
                    recording
                  </p>
                </div>
              ) : (
                <div className="space-y-3">
                  <button onClick={startRecording} className="btn btn-record w-full py-3.5">
                    <MicIcon />
                    Answer out loud
                  </button>
                  <p className="text-center text-xs text-faint">
                    Aim for 20 to 25 seconds. Speak the way you would to a person, stumbles and all
                    — the stumbles are the measurement.
                  </p>
                </div>
              )}
            </div>

            {turns.length > 0 && (
              <p className="pt-1 text-center text-xs text-faint">
                {turns.length} of {TURNS} answered
              </p>
            )}
          </section>
        )}

        {stage === "thinking" && (
          <section>
            <div className="card p-6">
              <div className="flex items-center gap-3">
                <Avatar />
                <div>
                  <p className="text-sm font-medium">
                    {waitingOn}
                    <span className="dots ml-1 font-mono text-faint">
                      <span>.</span>
                      <span>.</span>
                      <span>.</span>
                    </span>
                  </p>
                  <p className="mt-0.5 text-xs text-faint">
                    {modelWait
                      ? "Usually 20 to 40 seconds — the model reasons before it answers."
                      : "A few seconds — only the voice is a round trip."}{" "}
                    <span className="font-mono">{waited}s</span>
                  </p>
                </div>
              </div>
            </div>
          </section>
        )}

        {stage === "report" && report && <ReportView report={report} onReset={reset} />}
      </main>
    </>
  );
}

/* ------------------------------ interview ------------------------------ */

function Progress({ current }: { current: number }) {
  return (
    <div className="flex items-center gap-2.5">
      <span className="text-xs font-medium text-muted">
        Question {Math.min(current, TURNS)} of {TURNS}
      </span>
      <div className="flex gap-1.5">
        {Array.from({ length: TURNS }, (_, i) => (
          <span
            key={i}
            className={`h-1.5 w-5 rounded-full ${
              i + 1 < current ? "bg-ink" : i + 1 === current ? "bg-accent" : "bg-line"
            }`}
          />
        ))}
      </div>
    </div>
  );
}

function Avatar() {
  return (
    <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-accent-soft text-[11px] font-semibold text-accent">
      IN
    </span>
  );
}

function MicIcon() {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
      <path d="M12 2a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z" />
      <path d="M5 10v1a7 7 0 0 0 14 0v-1M12 19v3" />
    </svg>
  );
}

function QuestionCard({
  question,
  turnNumber,
  onReplay,
}: {
  question: string;
  turnNumber: number;
  onReplay: () => void;
}) {
  return (
    <article className="card rise p-6 sm:p-7">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-3">
          <Avatar />
          <div className="leading-tight">
            <p className="text-sm font-medium">Interviewer</p>
            <p className="text-xs text-faint">
              {turnNumber === 1 ? "Opening question" : "Following up on your last answer"}
            </p>
          </div>
        </div>
        <button onClick={onReplay} className="btn px-3 py-1.5 text-xs">
          Play again
        </button>
      </div>
      <p className="mt-5 text-[21px] font-medium leading-[1.4] tracking-[-0.01em]">{question}</p>
    </article>
  );
}

/* -------------------------------- report -------------------------------- */

const BAND_TONE: Record<string, "high" | "mid" | "good"> = {
  thin: "high",
  workable: "mid",
  solid: "good",
  shaky: "mid",
  steady: "good",
};

function ReportView({ report, onReset }: { report: Report; onReset: () => void }) {
  const tone = BAND_TONE[report.contentBand] ?? "mid";
  const dTone = BAND_TONE[report.deliveryBand] ?? "mid";

  return (
    <section className="space-y-8">
      {/* 1 — the quadrant verdict */}
      <div className="card rise overflow-hidden">
        <div className="p-6 sm:p-7">
          <span className="eyebrow">The confidence gap</span>
          <h1 className="mt-2.5 text-[32px] font-semibold leading-none tracking-tight">
            {report.verdict.name}
          </h1>
          <p className="mt-3 max-w-xl text-[15px] leading-relaxed text-muted">
            {report.verdict.line}
          </p>
        </div>
        <div className="grid border-t border-line sm:grid-cols-2">
          <div className="border-b border-line p-5 sm:border-b-0 sm:border-r">
            <div className="flex items-baseline justify-between">
              <span className="eyebrow">What you said</span>
              <span className={`chip chip-${tone}`}>{report.contentBand}</span>
            </div>
            <p className="mt-2 font-mono text-sm text-muted">{report.contentTotal} of 12</p>
            <div className="mt-2.5 flex gap-1">
              {Array.from({ length: 12 }, (_, i) => (
                <span
                  key={i}
                  className="h-1.5 flex-1 rounded-full"
                  style={{
                    background: i < report.contentTotal ? `var(--${tone})` : "var(--line)",
                  }}
                />
              ))}
            </div>
          </div>
          <div className="p-5">
            <div className="flex items-baseline justify-between">
              <span className="eyebrow">How you said it</span>
              <span className={`chip chip-${dTone}`}>{report.deliveryBand}</span>
            </div>
            <p className="mt-2 text-sm leading-relaxed text-muted">
              {report.deliveryBand === "steady"
                ? "At most one measured signal outside its best band."
                : "More than one measured signal outside its best band."}
            </p>
          </div>
        </div>
      </div>

      {/* 2 — the one instruction, hoisted so it can't be missed */}
      <div className="rounded-xl border border-accent-line bg-accent-soft p-5">
        <span className="eyebrow text-accent">Do this tonight</span>
        <p className="mt-2 text-[15px] leading-relaxed">{report.instruction}</p>
      </div>

      {/* 3 — the actionable diagnosis */}
      {report.focus.length > 0 && (
        <div>
          <SectionHead
            title="What to work on"
            note="Ranked worst first. The top one is worth more than the rest put together."
          />
          <div className="space-y-3">
            {report.focus.map((f, i) => (
              <FocusCard key={f.id} n={i + 1} f={f} />
            ))}
          </div>
        </div>
      )}

      {report.strengths.length > 0 && (
        <div>
          <SectionHead title="What held up" note="Only what the evidence supports." />
          <ul className="card divide-y divide-line-soft">
            {report.strengths.map((s) => (
              <li key={s} className="flex items-start gap-2.5 px-5 py-3 text-sm">
                <span className="mt-0.5 text-good">
                  <CheckIcon />
                </span>
                <span className="leading-relaxed">{s}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {report.pressure.length > 0 && (
        <div>
          <SectionHead
            title="Where the pressure showed"
            note="Reported, never scored — it points at the topic, not at a fault."
          />
          <div className="card space-y-2 p-5">
            {report.pressure.map((p) => (
              <p key={p} className="text-sm leading-relaxed text-muted">
                {p}
              </p>
            ))}
          </div>
        </div>
      )}

      {/* 4 — the scorecard, with the gap to the next band spelled out */}
      <div>
        <SectionHead
          title="Content scorecard"
          note="Judged from the transcripts only. Delivery never touches these scores."
        />
        <div className="card divide-y divide-line-soft">
          {CONTENT_PARAMS.map((p) => {
            const v = report.content[p.key];
            const score = v?.score ?? 0;
            return (
              <div key={p.key} className="p-5">
                <div className="flex items-baseline justify-between gap-3">
                  <span className="text-sm font-medium">{p.label}</span>
                  <Dots score={score} />
                </div>
                <p className="mt-1.5 text-sm text-muted">{p.bands[score]}</p>
                {v?.quote && (
                  <p className="mt-3 border-l-2 border-line pl-3 font-mono text-xs leading-relaxed text-muted">
                    “{v.quote}”
                  </p>
                )}
                {v?.why && <p className="mt-2 text-sm leading-relaxed">{v.why}</p>}
                {score < 3 && (
                  <p className="mt-3 text-xs text-faint">
                    <span className="font-medium text-muted">To reach {score + 1}:</span>{" "}
                    {p.bands[score + 1]}
                  </p>
                )}
              </div>
            );
          })}
        </div>
      </div>

      {/* 5 — the raw record, tucked away but complete */}
      <details className="card px-5 py-4">
        <summary className="flex items-center justify-between text-sm font-medium">
          <span>Answer-by-answer record</span>
          <span className="caret text-faint">›</span>
        </summary>
        <p className="mt-1 text-xs text-faint">
          Verbatim, stumbles left in. Every number carries the threshold it was judged against.
        </p>
        <div className="mt-4 space-y-4">
          {report.turns.map((t, i) => (
            <div key={i} className="overflow-hidden rounded-xl border border-line">
              <div className="border-b border-line bg-line-soft px-4 py-3">
                <span className="eyebrow">Question {i + 1}</span>
                <p className="mt-1 text-sm leading-relaxed">{t.question}</p>
              </div>
              <p className="whitespace-pre-wrap px-4 py-3.5 font-mono text-xs leading-relaxed text-muted">
                {t.transcript}
              </p>
              <div className="grid gap-x-6 border-t border-line-soft px-4 py-3 sm:grid-cols-2">
                {deliveryMeasures(t.metrics).map((m) => (
                  <div key={m.key} className="py-1.5">
                    <div className="flex items-baseline justify-between gap-3">
                      <span className="text-xs font-medium">{m.label}</span>
                      <span className="font-mono text-xs text-muted">
                        {m.value}
                        {m.verdict && (
                          <>
                            {" · "}
                            <span
                              className="font-semibold"
                              style={{
                                color:
                                  m.band === "best"
                                    ? "var(--good)"
                                    : m.band === "mid"
                                      ? "var(--mid)"
                                      : "var(--high)",
                              }}
                            >
                              {m.verdict}
                            </span>
                          </>
                        )}
                      </span>
                    </div>
                    <p className="text-[11px] text-faint">{m.thresholds}</p>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
      </details>

      <button onClick={onReset} className="btn w-full py-3">
        Run another interview
      </button>
    </section>
  );
}

function SectionHead({ title, note }: { title: string; note?: string }) {
  return (
    <div className="mb-3">
      <h2 className="text-base font-semibold tracking-tight">{title}</h2>
      {note && <p className="mt-0.5 text-xs text-faint">{note}</p>}
    </div>
  );
}

function FocusCard({ n, f }: { n: number; f: FocusArea }) {
  const tone = f.severity === "high" ? "high" : "mid";
  return (
    <article className="card p-5">
      <div className="flex gap-4">
        <span
          className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-xs font-semibold"
          style={{ background: `var(--${tone}-bg)`, color: `var(--${tone})` }}
        >
          {n}
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className={`chip chip-${tone}`}>
              {f.severity === "high" ? "Biggest gap" : "Worth fixing"}
            </span>
            <span className="chip">
              {f.axis === "content" ? "What you said" : "How you said it"}
            </span>
          </div>

          <h3 className="mt-3 text-[15px] font-semibold leading-snug">{f.title}</h3>

          {f.evidence && (
            <div className="mt-3 rounded-lg bg-line-soft px-3.5 py-2.5">
              <span className="eyebrow">{f.evidenceLabel}</span>
              <p className="mt-1 font-mono text-xs leading-relaxed">
                {f.evidenceLabel === "Your words" ? `“${f.evidence}”` : f.evidence}
              </p>
              {f.evidenceNote && <p className="mt-1 text-[11px] text-faint">{f.evidenceNote}</p>}
            </div>
          )}

          <p className="mt-3 text-sm leading-relaxed text-muted">{f.cost}</p>

          <div className="mt-3 rounded-lg border border-accent-line bg-accent-soft px-3.5 py-3">
            <span className="eyebrow text-accent">Tonight</span>
            <p className="mt-1 text-sm leading-relaxed">{f.drill}</p>
          </div>
        </div>
      </div>
    </article>
  );
}

/** 0–3 as filled dots — a score out of three reads faster than "1/3" in a list of four. */
function Dots({ score }: { score: number }) {
  return (
    <span className="flex shrink-0 items-center gap-1.5">
      {[0, 1, 2].map((i) => (
        <span
          key={i}
          className="h-2 w-2 rounded-full"
          style={{ background: i < score ? "var(--ink)" : "var(--line)" }}
        />
      ))}
      <span className="ml-1 font-mono text-xs text-faint">{score}/3</span>
    </span>
  );
}

function CheckIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
      <path d="M20 6 9 17l-5-5" />
    </svg>
  );
}
