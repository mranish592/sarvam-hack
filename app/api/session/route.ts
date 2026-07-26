import { randomUUID } from "crypto";
import { NextResponse } from "next/server";
import { openingQuestion, roleFromResume, turn1Prompt, type RoleAnchor } from "@/lib/prompts";
import { chatJSON, tts } from "@/lib/sarvam";
import { quoteIsReal, type Citation } from "@/lib/store";

export const runtime = "nodejs";
export const maxDuration = 120;

export async function POST(req: Request) {
  try {
    const { resumeText } = await req.json();
    if (typeof resumeText !== "string" || resumeText.trim().length < 100) {
      return NextResponse.json(
        { error: "Resume text is too short — paste a bit more." },
        { status: 400 },
      );
    }

    // Role and company are readable straight out of the structured Markdown, so the
    // question survives the model call failing entirely — it just loses the quote.
    const fromText = roleFromResume(resumeText);

    // 4096 is the tier ceiling and covers reasoning + answer combined. It is not
    // generous — `reasoning_effort: "low"` in sarvam.ts is what makes it fit.
    let anchor: Partial<RoleAnchor> = {};
    try {
      anchor = await chatJSON<RoleAnchor>(
        turn1Prompt(resumeText),
        4096,
        "session",
        (v) => typeof (v as RoleAnchor)?.role === "string",
      );
    } catch {
      // The opener doesn't depend on the model — degrade instead of failing the session.
    }

    // A quote is spoken only once it is confirmed to be a real substring. There's no
    // regenerate-and-hope loop any more: the question shape is ours, so a missing quote
    // costs specificity, not the question.
    const quoted = quoteIsReal(anchor.sourceQuote ?? "", resumeText);
    const question = openingQuestion(
      { role: anchor.role || fromText.role, company: anchor.company || fromText.company },
      quoted ? anchor.quoteForSpeech || anchor.sourceQuote || "" : "",
    );

    const citation: Citation = {
      source: "resume",
      quote: quoted ? (anchor.sourceQuote as string) : "",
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
      usedQuotes: quoted ? [anchor.sourceQuote as string] : [],
    });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }
}
