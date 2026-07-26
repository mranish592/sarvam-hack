import { NextResponse } from "next/server";
import {
  computeMetrics,
  contentBand,
  contentTotal,
  deliveryBand,
  quadrant,
  type ContentScores,
} from "@/lib/metrics";
import { focusAreas, pressurePoints, strengths, topicOf } from "@/lib/feedback";
import { extractClaims, pickTurn3Hint, selectClaim } from "@/lib/grill";
import { contentPrompt, instructionPrompt, noQuoteFallback, weakestContent } from "@/lib/prompts";
import { turn2Question, turn3Question } from "@/lib/templates";
import { chatJSON, stt, tts } from "@/lib/sarvam";
import { parseSession, TURN_LIMIT, type Citation } from "@/lib/store";

export const runtime = "nodejs";
export const maxDuration = 120;

export async function POST(req: Request) {
  try {
    const form = await req.formData();
    const audio = form.get("audio");
    const durationMs = Number(form.get("durationMs") ?? 0);

    // The client carries the session; see the note in lib/store.ts.
    const session = parseSession(form.get("session"));
    if (!session) {
      return NextResponse.json({ error: "Session was lost — start again." }, { status: 400 });
    }
    if (!(audio instanceof Blob)) {
      return NextResponse.json({ error: "No audio received." }, { status: 400 });
    }

    const transcript = await stt(audio, session.turns.length);
    const metrics = computeMetrics(transcript, durationMs);

    const turnIndex = session.turns.length; // 0-based
    session.turns.push({
      question: session.pendingQuestion,
      citation: session.pendingCitation,
      transcript,
      metrics,
      claims: [],
    });

    if (session.turns.length < TURN_LIMIT) {
      const turnNumber = session.turns.length + 1; // 2 or 3
      const prev = session.turns[turnIndex];

      // No model call on this path. Extraction, scoring, selection and the question are
      // all code — the whole step is sub-millisecond, and the quote is an exact substring
      // by construction rather than by validation.
      const claims = extractClaims(transcript);
      prev.claims = claims;

      // Same topic, deeper — but don't read the same words back to them twice.
      const picked = selectClaim(claims, session.usedQuotes);
      if (picked) session.usedQuotes.push(picked.sourceQuote);

      // Turn 3's shape comes from what turn 2's answer actually looked like.
      const question = !picked
        ? noQuoteFallback(session.resumeText)
        : turnNumber === 2
          ? turn2Question(picked)
          : turn3Question(picked, pickTurn3Hint(claims, picked));

      const citation: Citation = {
        source: "spoken",
        quote: picked ? picked.quoteForSpeech || picked.sourceQuote : "",
        markers: picked?.markers ?? [],
        quoted: !!picked,
      };

      session.pendingQuestion = question;
      session.pendingCitation = citation;
      const audioBase64 = await tts(question);

      return NextResponse.json({
        transcript,
        metrics,
        done: false,
        question,
        citation,
        claims,
        audioBase64,
        turn: turnNumber,
        // Handed back because the client is the store: without it turn 3 forgets what
        // turn 2 already quoted and reads the same fragment out twice.
        usedQuotes: session.usedQuotes,
      });
    }

    /* ------------------------------ the report ------------------------------ */

    // Earlier turns arrive from the client without their claims (the browser is the session
    // store, and it has no use for them), so re-extract here. It is a local pass over three
    // transcripts, and without it the report has no spoken quote to name the topic with —
    // every drill degrades to "your most recent project".
    for (const t of session.turns) {
      if (!t.claims?.length) t.claims = extractClaims(t.transcript);
    }

    // Two calls, deliberately separate: the content judge never sees the metrics, and
    // the instruction is the only place the two axes are allowed to meet.
    const content = await chatJSON<ContentScores>(
      contentPrompt(session.turns.map((t) => ({ question: t.question, transcript: t.transcript }))),
      4096,
      "report",
      (v) => typeof (v as ContentScores)?.specificity?.score === "number",
    );

    const total = contentTotal(content);
    const cBand = contentBand(total);
    const allMetrics = session.turns.map((t) => t.metrics);
    const dBand = deliveryBand(allMetrics);
    const verdict = quadrant(total, dBand);

    // The actionable half of the report, computed rather than generated: what's weak, what
    // it costs, and the drill for each. See lib/feedback.ts.
    const focus = focusAreas(content, allMetrics, session.turns);

    // Where they switched out of English — a pressure marker pointing at the topic
    // to rehearse, never a fault.
    const switchTopics = session.turns
      .filter((t) => t.metrics.languageSwitch)
      .map((t) => t.citation?.quote || t.question)
      .filter(Boolean) as string[];

    const { instruction } = await chatJSON<{ instruction: string }>(
      instructionPrompt({
        content,
        contentBand: cBand,
        deliveryBand: dBand,
        weakest: weakestContent(content),
        // Keeps the headline instruction pointed at the same thing the focus list ranks
        // first, instead of at a fifth unrelated problem.
        focus: focus[0] ? `${focus[0].title} — ${focus[0].cost}` : weakestContent(content),
        switchTopics,
        topic: session.turns[0]?.citation?.quote || session.turns[0]?.question || "",
      }),
      2000,
      "instruction",
      (v) => typeof (v as { instruction?: unknown })?.instruction === "string",
    );

    return NextResponse.json({
      transcript,
      metrics,
      done: true,
      report: {
        verdict,
        content,
        contentTotal: total,
        contentBand: cBand,
        deliveryBand: dBand,
        instruction,
        focus,
        strengths: strengths(content, allMetrics),
        pressure: pressurePoints(session.turns),
        topic: topicOf(session.turns),
        turns: session.turns.map((t) => ({
          question: t.question,
          citation: t.citation,
          transcript: t.transcript,
          metrics: t.metrics,
          claims: t.claims,
        })),
      },
    });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }
}
