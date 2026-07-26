import { NextResponse } from "next/server";
import { structureResume } from "@/lib/resume";

export const runtime = "nodejs";
export const maxDuration = 120;

// Two stages, both local: text extraction, then layout heuristics that turn it into
// Markdown. No model call — see the header of lib/resume.ts for why the Sarvam pass was
// removed. It failed on real two-page resumes because the tier's 4096-token budget covers
// the reasoning trace and the answer together, and the answer here is the whole resume.
//
// A resume must never be able to block an interview, and now it can't: this path has no
// network call in it at all.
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
    const markdown = structureResume(cleaned);

    // The heuristics can't fail, but they can produce something that isn't recognisably a
    // resume (a slide deck saved as a PDF, say), and the raw text is more useful than a
    // wrong structure.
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
