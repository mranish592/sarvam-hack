"use client";

import { useEffect, useRef, useState } from "react";
import ReactMarkdown from "react-markdown";
import {
  CONTENT_PARAMS,
  deliveryMeasures,
  type ContentScores,
  type Metrics,
} from "@/lib/metrics";
import type { Citation, Claim } from "@/lib/store";

type Stage = "setup" | "asking" | "answering" | "thinking" | "report";

type Turn = {
  question: string;
  citation: Citation | null;
  transcript: string;
  metrics: Metrics;
  claims: Claim[];
};

type Report = {
  verdict: { name: string; line: string };
  content: ContentScores;
  contentTotal: number;
  contentBand: string;
  deliveryBand: string;
  instruction: string;
  turns: Turn[];
};

const TURNS = 3;

// Saaras rejects a single recording over 30 s, so stop well before it rather than
// letting the answer die at the API.
const MAX_ANSWER_MS = 25_000;

const MARKER_LABELS: Record<string, string> = {
  vague_ownership: "vague ownership",
  unquantified: "unquantified",
  unexplained_tech: "unexplained tech",
  unsupported_scale: "unsupported scale",
  hedged: "hedged",
};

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
    ? "Reading your resume and writing the first question"
    : turns.length >= TURNS - 1
      ? "Scoring content and delivery, writing your report"
      : "Listening back and picking the claim to push on";
  const turnJob = ["harvest the material", "test whether it's real", "test the tradeoff"];

  function play(base64: string) {
    if (!base64) return;
    const audio = new Audio(`data:audio/wav;base64,${base64}`);
    audio.play().catch(() => {}); // autoplay may be blocked; text is on screen anyway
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

  // Turn 1 is the one follow-up-shaped call the model still writes, and it only needs the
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
            ? "Parsed and structured — check it below, edit if anything's wrong."
            : "Text extracted, but structuring failed — check it below, edit if needed.",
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
      play(json.audioBase64);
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
      tickRef.current = setInterval(() => setElapsed((e) => e + 0.25), 250);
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
    playAck(); // covers the STT + TTS gap so the release is never met with silence
  }

  async function submitAnswer(blob: Blob, durationMs: number) {
    if (durationMs < 700 || blob.size < 500) {
      setError("That was too short — hold the button and speak for a few seconds.");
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
        {
          question,
          citation,
          transcript: json.transcript,
          metrics: json.metrics,
          claims: json.claims ?? [],
        },
      ]);

      if (json.done) {
        setReport(json.report);
        setStage("report");
      } else {
        setQuestion(json.question);
        setCitation(json.citation ?? null);
        setUsedQuotes(json.usedQuotes ?? usedQuotes);
        setStage("asking");
        play(json.audioBase64);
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

  return (
    <main className="mx-auto max-w-3xl px-6 py-12">
      <header className="mb-10 border-b border-neutral-300 pb-5">
        <h1 className="text-2xl font-semibold tracking-tight">Umm</h1>
        <p className="mt-0.5 text-sm text-neutral-500">
          it counts the things you didn&apos;t mean to say
        </p>
      </header>

      {error && (
        <p className="mb-6 border border-neutral-900 bg-neutral-100 px-3 py-2 text-sm">{error}</p>
      )}

      {stage === "setup" && (
        <section className="space-y-6">
          <div className="border border-neutral-300 p-4">
            <Label>Upload resume (PDF)</Label>
            <input
              type="file"
              accept="application/pdf"
              onChange={onUpload}
              disabled={parsing}
              className="mt-2 block w-full text-sm file:mr-3 file:border file:border-neutral-400 file:bg-white file:px-3 file:py-1.5 file:text-sm hover:file:bg-neutral-100"
            />
            <p className="mt-2 text-xs text-neutral-500">
              {note || "Sarvam restructures it into Markdown. A bad PDF degrades to a paste."}
            </p>
          </div>

          <div className="border border-neutral-300">
            <div className="flex items-center justify-between border-b border-neutral-300 bg-neutral-50 px-4 py-2">
              <Label>Resume</Label>
              <button
                onClick={() => setPreview((p) => !p)}
                className="border border-neutral-400 bg-white px-2 py-0.5 text-xs hover:bg-neutral-100"
              >
                {preview ? "Edit source" : "Preview"}
              </button>
            </div>
            {preview ? (
              <div className="md max-h-[28rem] overflow-y-auto p-5">
                <ReactMarkdown>{resumeText}</ReactMarkdown>
              </div>
            ) : (
              <textarea
                value={resumeText}
                onChange={(e) => setResumeText(e.target.value)}
                placeholder="Upload a PDF above, or paste your resume here."
                rows={18}
                className="block w-full resize-y p-4 font-mono text-xs leading-relaxed outline-none"
              />
            )}
          </div>

          <div>
            <button
              onClick={startInterview}
              disabled={parsing || resumeText.trim().length < 100}
              className="w-full border border-neutral-900 bg-neutral-900 px-4 py-3 text-sm font-medium text-white hover:bg-neutral-700 disabled:opacity-40"
            >
              Start interview
            </button>
            <p className="mt-2 text-center text-xs text-neutral-500">
              {warmedText && warmedText === resumeText.trim()
                ? "First question is ready — this will start straight away."
                : "The first question is written while you read this, so starting is quick."}
            </p>
          </div>
        </section>
      )}

      {(stage === "asking" || stage === "answering") && (
        <section className="space-y-6">
          <Funnel turn={turnNumber} />

          <div className="border border-neutral-300">
            <div className="border-b border-neutral-300 bg-neutral-50 px-4 py-2">
              <Label>
                Question {turnNumber} of {TURNS} — {turnJob[turnNumber - 1]}
              </Label>
            </div>
            <p className="px-4 py-5 text-lg leading-snug">{question}</p>
            <CitationStrip citation={citation} />
          </div>

          <button
            onMouseDown={startRecording}
            onMouseUp={stopRecording}
            onMouseLeave={stopRecording}
            onTouchStart={(e) => {
              e.preventDefault();
              void startRecording();
            }}
            onTouchEnd={(e) => {
              e.preventDefault();
              stopRecording();
            }}
            className={`w-full border px-4 py-7 text-sm font-medium ${
              recording
                ? "border-neutral-900 bg-white text-neutral-900"
                : "border-neutral-900 bg-neutral-900 text-white hover:bg-neutral-700"
            }`}
          >
            {recording
              ? `● Recording ${elapsed.toFixed(0)}s — release to submit`
              : "Hold to talk"}
          </button>
          <p className="-mt-4 text-center text-xs text-neutral-500">
            {recording
              ? `Auto-stops at ${MAX_ANSWER_MS / 1000}s — Sarvam transcribes 30s per recording`
              : `Hold the button while you answer. Keep it under ${MAX_ANSWER_MS / 1000} seconds.`}
          </p>

          <TurnStrip turns={turns} />
        </section>
      )}

      {stage === "thinking" && (
        <section className="space-y-6">
          <div className="border border-dashed border-neutral-400 px-4 py-8 text-center">
            <p className="text-sm">
              {waitingOn}… <span className="font-mono text-neutral-500">{waited}s</span>
            </p>
            <p className="mt-1.5 text-xs text-neutral-500">
              {modelWait
                ? "Usually 20–40 seconds. The model reasons before it answers."
                : "A few seconds — the follow-up is built in code, so only the voice is a round trip."}
            </p>
          </div>
          <TurnStrip turns={turns} />
        </section>
      )}

      {stage === "report" && report && (
        <section className="space-y-8">
          {/* 1 — the quadrant verdict */}
          <div className="border-2 border-neutral-900 p-5">
            <Label>The confidence gap</Label>
            <p className="mt-2 text-2xl font-semibold tracking-tight">{report.verdict.name}</p>
            <p className="mt-1 text-sm leading-relaxed">{report.verdict.line}</p>
            <p className="mt-3 border-t border-neutral-200 pt-3 text-xs text-neutral-500">
              content <strong className="font-semibold text-neutral-900">{report.contentBand}</strong>{" "}
              ({report.contentTotal}/12) · delivery{" "}
              <strong className="font-semibold text-neutral-900">{report.deliveryBand}</strong>
            </p>
          </div>

          {/* 4 — the one instruction, hoisted so it can't be missed */}
          <div className="border border-neutral-900 bg-neutral-50 p-5">
            <Label>Rehearse tonight</Label>
            <p className="mt-2 leading-relaxed">{report.instruction}</p>
          </div>

          {/* 3 — content scorecard */}
          <div>
            <SectionHead>Content — judged from the transcript only</SectionHead>
            <div className="border border-neutral-300">
              {CONTENT_PARAMS.map((p, i) => {
                const v = report.content[p.key];
                return (
                  <div
                    key={p.key}
                    className={`p-4 ${i > 0 ? "border-t border-neutral-200" : ""}`}
                  >
                    <div className="flex items-baseline justify-between gap-3">
                      <span className="text-sm font-medium">{p.label}</span>
                      <span className="shrink-0 font-mono text-sm">{v?.score ?? 0}/3</span>
                    </div>
                    <p className="mt-1 text-xs text-neutral-500">
                      {p.bands.map((b, n) => `${n}=${b}`).join(" · ")}
                    </p>
                    {v?.quote && (
                      <p className="mt-2 border-l-2 border-neutral-400 pl-3 font-mono text-xs text-neutral-700">
                        “{v.quote}”
                      </p>
                    )}
                    {v?.why && <p className="mt-1.5 text-sm text-neutral-600">{v.why}</p>}
                  </div>
                );
              })}
            </div>
          </div>

          {/* 2 — per-turn strip */}
          <div>
            <SectionHead>Turn by turn — delivery is computed, never LLM-judged</SectionHead>
            <TurnStrip turns={report.turns} full />
          </div>

          <button
            onClick={reset}
            className="w-full border border-neutral-900 px-4 py-3 text-sm hover:bg-neutral-100"
          >
            Start over
          </button>
        </section>
      )}
    </main>
  );
}

/* ------------------------------ pieces ------------------------------ */

function Label({ children }: { children: React.ReactNode }) {
  return (
    <span className="text-[11px] font-semibold uppercase tracking-wider text-neutral-500">
      {children}
    </span>
  );
}

function SectionHead({ children }: { children: React.ReactNode }) {
  return <h2 className="mb-2 text-sm font-semibold">{children}</h2>;
}

/** The three-turn funnel, so the structure is visible rather than implied. */
function Funnel({ turn }: { turn: number }) {
  const steps = [
    ["Broad", "harvest"],
    ["Specific", "is it real"],
    ["Consequence", "the tradeoff"],
  ];
  return (
    <div className="flex gap-2">
      {steps.map(([name, job], i) => (
        <div
          key={name}
          className={`flex-1 border px-3 py-2 ${
            i + 1 === turn
              ? "border-neutral-900 bg-neutral-900 text-white"
              : i + 1 < turn
                ? "border-neutral-400 text-neutral-500"
                : "border-dashed border-neutral-300 text-neutral-400"
          }`}
        >
          <p className="text-xs font-semibold">{name}</p>
          <p className="text-[11px] opacity-80">{job}</p>
        </div>
      ))}
    </div>
  );
}

/** Shows where the question came from — the citation and why the claim was picked. */
function CitationStrip({ citation }: { citation: Citation | null }) {
  if (!citation) return null;
  if (!citation.quoted) {
    return (
      <div className="border-t border-neutral-200 bg-neutral-50 px-4 py-2.5">
        <p className="text-xs text-neutral-500">
          Anchored to your most recent role — nothing quotable was extracted, so no quote was
          invented.
        </p>
      </div>
    );
  }
  return (
    <div className="border-t border-neutral-200 bg-neutral-50 px-4 py-2.5">
      <p className="text-xs text-neutral-500">
        Quoted from {citation.source === "resume" ? "your resume" : "your last answer"}:{" "}
        <span className="bg-neutral-200 px-1 font-mono text-neutral-900">{citation.quote}</span>
      </p>
      {citation.markers.length > 0 && (
        <p className="mt-1 text-xs text-neutral-500">
          Asked because:{" "}
          <span className="text-neutral-900">
            {citation.markers.map((m) => MARKER_LABELS[m] ?? m).join(" + ")}
          </span>
        </p>
      )}
    </div>
  );
}

function TurnStrip({ turns, full = false }: { turns: Turn[]; full?: boolean }) {
  if (!turns.length) return null;
  return (
    <div className="space-y-4">
      {turns.map((t, i) => (
        <div key={i} className="border border-neutral-300">
          <div className="border-b border-neutral-300 bg-neutral-50 px-4 py-2">
            <Label>Turn {i + 1}</Label>
            {full && <p className="mt-1 text-sm">{t.question}</p>}
          </div>

          <div className="p-4">
            <Label>Verbatim — stumbles left in on purpose</Label>
            <p className="mt-1.5 whitespace-pre-wrap font-mono text-xs leading-relaxed">
              {t.transcript}
            </p>
          </div>

          <div className="border-t border-neutral-200">
            {deliveryMeasures(t.metrics).map((m) => (
              <div
                key={m.key}
                className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 border-b border-neutral-100 px-4 py-2 last:border-b-0"
              >
                <span className="text-xs font-medium">{m.label}</span>
                <span className="font-mono text-xs">
                  {m.value}
                  {m.verdict && (
                    <>
                      {" — "}
                      <span className={m.band === "best" ? "" : "font-semibold underline"}>
                        {m.verdict}
                      </span>
                    </>
                  )}
                </span>
                <span className="w-full text-[11px] text-neutral-400">{m.thresholds}</span>
              </div>
            ))}
          </div>

          {t.claims?.length > 0 && (
            <div className="border-t border-neutral-200 bg-neutral-50 px-4 py-3">
              <Label>Claims extracted from this answer</Label>
              <ul className="mt-1.5 space-y-1">
                {t.claims.map((c, n) => (
                  <li key={n} className="text-xs text-neutral-600">
                    <span className="font-mono text-neutral-900">“{c.sourceQuote}”</span>{" "}
                    <span className="text-neutral-400">·</span> {c.kind}{" "}
                    <span className="text-neutral-400">·</span> grill {c.grillScore}
                    {c.markers?.length ? (
                      <> · {c.markers.map((m) => MARKER_LABELS[m] ?? m).join(", ")}</>
                    ) : null}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      ))}
    </div>
  );
}
