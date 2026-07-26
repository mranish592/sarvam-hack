import { NextResponse } from "next/server";
import {
  computeMetrics,
  contentBand,
  contentTotal,
  deliveryBand,
  quadrant,
  type ContentScores,
} from "@/lib/metrics";
import { extractClaims, pickTurn3Hint, selectClaim } from "@/lib/grill";
import { contentPrompt, instructionPrompt, noQuoteFallback, weakestContent } from "@/lib/prompts";
import { turn2Question, turn3Question } from "@/lib/templates";
import { chatJSON, stt, tts } from "@/lib/sarvam";
import { sessions, TURN_LIMIT, type Citation } from "@/lib/store";

export const runtime = "nodejs";
export const maxDuration = 120;

export async function POST(req: Request) {
  try {
    const form = await req.formData();
    const sessionId = String(form.get("sessionId") ?? "");
    const audio = form.get("audio");
    const durationMs = Number(form.get("durationMs") ?? 0);

    const session = sessions.get(sessionId);
    if (!session) {
      return NextResponse.json({ error: "Session expired — start again." }, { status: 404 });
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
      });
    }

    /* ------------------------------ the report ------------------------------ */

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
    const dBand = deliveryBand(session.turns.map((t) => t.metrics));
    const verdict = quadrant(total, dBand);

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
