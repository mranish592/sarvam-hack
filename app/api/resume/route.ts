import { NextResponse } from "next/server";
import { markdownPrompt } from "@/lib/prompts";
import { chatText } from "@/lib/sarvam";

export const runtime = "nodejs";
export const maxDuration = 120;

// Two stages: local text extraction (free), then one Sarvam pass to turn that raw
// text into structured Markdown — better context for the interviewer than a wall of
// broken line-wraps, and it's what we render back to the candidate.
//
// The markdown pass is best-effort by design: if it fails or times out we return the
// raw extracted text instead. A resume must never be able to block an interview.
export async function POST(req: Request) {
  try {
    const form = await req.formData();
    const file = form.get("file");

    if (!(file instanceof Blob)) {
      return NextResponse.json({ error: "No file uploaded." }, { status: 400 });
    }
    if (file.type !== "application/pdf") {
      return NextResponse.json({ error: "That's not a PDF — paste the text instead." }, { status: 400 });
    }
    if (file.size > 5 * 1024 * 1024) {
      return NextResponse.json({ error: "PDF is over 5 MB — paste the text instead." }, { status: 400 });
    }

    const raw = await withTimeout(extract(file), 15_000);

    if (!raw || raw.trim().length < 200) {
      return NextResponse.json(
        { error: "Couldn't read that PDF (probably a scan) — paste the text instead." },
        { status: 422 },
      );
    }

    const cleaned = raw.replace(/\n{3,}/g, "\n\n").trim();
    const markdown = toMarkdown(
      await withTimeout(chatText(markdownPrompt(cleaned), 4096), 90_000).catch(() => ""),
    );

    // Sanity-check the markdown pass: it must look like markdown and must not have
    // dropped most of the resume. Otherwise fall back to the raw text.
    const usable = markdown.length > cleaned.length * 0.5 && /(^|\n)#{1,3} /.test(markdown);

    return NextResponse.json({
      text: usable ? markdown : cleaned,
      structured: usable,
    });
  } catch {
    return NextResponse.json(
      { error: "Couldn't read that PDF — paste the text instead." },
      { status: 422 },
    );
  }
}

/**
 * The model sometimes reaches for HTML tags despite being told not to (<h1>, <li>, <b>).
 * react-markdown renders those as literal text, so fold them back into Markdown and
 * strip anything left over.
 */
function toMarkdown(s: string): string {
  return s
    .replace(/<\/?(?:html|body|div|span)[^>]*>/gi, "")
    .replace(/<h1[^>]*>([\s\S]*?)<\/h1>/gi, "\n# $1\n")
    .replace(/<h2[^>]*>([\s\S]*?)<\/h2>/gi, "\n## $1\n")
    .replace(/<h(?:3|4|5|6)[^>]*>([\s\S]*?)<\/h(?:3|4|5|6)>/gi, "\n### $1\n")
    .replace(/<li[^>]*>([\s\S]*?)<\/li>/gi, "\n- $1")
    .replace(/<\/?(?:ul|ol)[^>]*>/gi, "\n")
    .replace(/<(?:strong|b)[^>]*>([\s\S]*?)<\/(?:strong|b)>/gi, "**$1**")
    .replace(/<(?:em|i)[^>]*>([\s\S]*?)<\/(?:em|i)>/gi, "*$1*")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/p>/gi, "\n\n")
    .replace(/<[^>]+>/g, "")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

async function extract(file: Blob): Promise<string> {
  const { extractText, getDocumentProxy } = await import("unpdf");
  const buf = new Uint8Array(await file.arrayBuffer());
  const pdf = await getDocumentProxy(buf);
  const { text } = await extractText(pdf, { mergePages: true });
  return Array.isArray(text) ? text.join("\n") : text;
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return Promise.race([
    p,
    new Promise<T>((_, reject) => setTimeout(() => reject(new Error("timeout")), ms)),
  ]);
}
