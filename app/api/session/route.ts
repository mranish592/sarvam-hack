import { randomUUID } from "crypto";
import { NextResponse } from "next/server";
import { fixQuoteCase, noQuoteFallback, turn1Prompt } from "@/lib/prompts";
import { chatJSON, tts } from "@/lib/sarvam";
import { quoteIsReal, type Citation } from "@/lib/store";

export const runtime = "nodejs";
export const maxDuration = 120;

type Q1 = { sourceQuote: string; quoteForSpeech: string; question: string };

export async function POST(req: Request) {
  try {
    const { resumeText } = await req.json();
    if (typeof resumeText !== "string" || resumeText.trim().length < 100) {
      return NextResponse.json(
        { error: "Resume text is too short — paste a bit more." },
        { status: 400 },
      );
    }

    // 4096 is the tier ceiling and covers reasoning + answer combined. It is not
    // generous — `reasoning_effort: "low"` in sarvam.ts is what makes it fit.
    const ask = () =>
      chatJSON<Q1>(
        turn1Prompt(resumeText),
        4096,
        "session",
        (v) => typeof (v as Q1)?.question === "string",
      );

    // Validate the quote against the resume; regenerate once; then fall back to the
    // no-quote form rather than ever speaking a paraphrase as a quote.
    let gen = await ask();
    let quoted = quoteIsReal(gen.sourceQuote ?? "", resumeText);
    if (!quoted) {
      gen = await ask();
      quoted = quoteIsReal(gen.sourceQuote ?? "", resumeText);
    }

    const raw = quoted ? gen.question?.trim() : noQuoteFallback(resumeText);
    if (!raw) throw new Error("no question generated");
    const question = quoted ? fixQuoteCase(raw, gen.sourceQuote) : raw;

    const citation: Citation = {
      source: "resume",
      quote: quoted ? gen.sourceQuote : "",
      markers: [],
      quoted,
    };

    const audioBase64 = await tts(question);

    // Nothing is stored server-side (see lib/store.ts). The id is just an opaque token
    // the UI uses to tell "interview started" from "still on the setup screen".
    return NextResponse.json({
      sessionId: randomUUID(),
      question,
      citation,
      audioBase64,
      usedQuotes: quoted ? [gen.sourceQuote] : [],
    });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }
}
