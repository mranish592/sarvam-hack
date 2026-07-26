import { NextResponse } from "next/server";
import { tts } from "@/lib/sarvam";

export const runtime = "nodejs";
export const maxDuration = 60;

// Short interviewer noises, played the instant the talk button is released so the
// candidate never hears silence while STT and TTS run. Nothing here depends on what they
// said, so they can be synthesised once and reused forever — `tts()` writes them to the
// disk cache, which makes every run after the first free and instant.
//
// Deliberately content-free: an ack that reacted to the answer would be a judgement the
// pipeline hasn't made yet.
const ACKS = [
  "Right.",
  "Okay.",
  "Got it.",
  "Mm-hm.",
  "Okay — one more on that.",
  "Right, staying on that thread.",
];

export async function GET() {
  // A failed ack is cosmetic: the interview works without it, so never surface an error.
  const audio = await Promise.all(ACKS.map((t) => tts(t).catch(() => "")));
  return NextResponse.json({ acks: audio.filter(Boolean) });
}
