// The only place fetch touches Sarvam.
import { createHash } from "crypto";
import { mkdir, readFile, writeFile } from "fs/promises";
import { tmpdir } from "os";
import path from "path";
import {
  MOCK_CONTENT,
  MOCK_INSTRUCTION,
  MOCK_MARKDOWN,
  MOCK_TRANSCRIPTS,
  MOCK_TURN1,
  MOCK_WAV_BASE64,
} from "./mock";

// No "followup" kind any more: turns 2 and 3 are generated in code, not by the model.
export type ChatKind = "session" | "report" | "instruction";

const BASE = "https://api.sarvam.ai";

// Model names live here and nowhere else.
// sarvam-105b, NOT 30b: both are reasoning models with thinking permanently on, and
// 30b loops on these prompts — it derives the answer inside its reasoning trace, doubts
// it, re-derives it, and never emits `content` (verified null at 4000 tokens / 51 s).
// 105b terminates cleanly with finish_reason "stop". Cost is controlled by MOCK=1.
export const CHAT_MODEL = process.env.SARVAM_CHAT_MODEL ?? "sarvam-105b";
// Starter tier ceiling for max_tokens (reasoning + answer combined). Raising a cap
// above this is not a bigger budget, it is a 400.
export const MAX_TOKENS_LIMIT = 4096;

const STT_MODEL = "saaras:v3";
const TTS_MODEL = "bulbul:v3";
// If Sarvam rejects this speaker, override SARVAM_TTS_SPEAKER in .env (e.g. "anushka").
const TTS_SPEAKER = process.env.SARVAM_TTS_SPEAKER ?? "shubh";

export const isMock = () => process.env.MOCK !== "0";

function key() {
  const k = process.env.SARVAM_API_KEY;
  if (!k) throw new Error("SARVAM_API_KEY missing — set it in .env or run with MOCK=1");
  return k;
}

/* ------------------------------- chat ------------------------------- */

// Both Sarvam chat models are reasoning models and thinking CANNOT be disabled
// (`reasoning_effort` only accepts low|medium|high; /no_think, chat_template_kwargs
// and thinking:false are all ignored). max_tokens covers the reasoning trace too.
//
// The starter tier caps max_tokens at 4096 TOTAL, so headroom cannot be bought — the
// trace has to be made shorter instead. `reasoning_effort: "low"` does that: on these
// prompts it is the difference between finish_reason "stop" with a complete answer and
// "length" with the answer cut off (or `content` null entirely).
//
// Two nets remain for when a trace still overruns: fall back to `reasoning_content`
// when `content` is empty, and let chatJSON() repair a truncated JSON tail.
export async function chat(
  prompt: string,
  maxTokens: number,
  kind: ChatKind = "session",
): Promise<string> {
  if (isMock()) return mockChat(kind);

  const res = await fetch(`${BASE}/v1/chat/completions`, {
    method: "POST",
    headers: {
      "api-subscription-key": key(),
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model: CHAT_MODEL,
      messages: [{ role: "user", content: prompt }],
      // Hard clamp: over the tier limit the API 400s outright, which shows up as an
      // instant unexplained failure rather than a slow one.
      max_tokens: Math.min(maxTokens, MAX_TOKENS_LIMIT),
      temperature: 0.2,
      reasoning_effort: "low",
    }),
  });
  if (!res.ok) throw new Error(`chat ${res.status}: ${await res.text()}`);
  const json = await res.json();
  const msg = json.choices?.[0]?.message ?? {};
  return msg.content || msg.reasoning_content || "";
}

function mockChat(kind: ChatKind) {
  if (kind === "report") return JSON.stringify(MOCK_CONTENT);
  if (kind === "instruction") return JSON.stringify({ instruction: MOCK_INSTRUCTION });
  return JSON.stringify(MOCK_TURN1);
}

/** Free-text (non-JSON) completion. Returns "" rather than throwing — callers degrade. */
export async function chatText(prompt: string, maxTokens: number): Promise<string> {
  if (isMock()) return MOCK_MARKDOWN;
  try {
    const raw = await chat(prompt, maxTokens, "session");
    return raw.replace(/^```(?:markdown|md)?\n?/i, "").replace(/```\s*$/, "").trim();
  } catch {
    return "";
  }
}

/* -------------------------------- tts -------------------------------- */

// Locally the cache lives in the repo so it survives restarts and the demo stays free.
// On Vercel the deployment filesystem is read-only, so /tmp is the only writable path —
// it is per-instance and evicted freely, which downgrades the cache to a warm-lambda
// optimisation rather than a persistent one.
const CACHE_DIR = process.env.VERCEL
  ? path.join(tmpdir(), "tts")
  : path.join(process.cwd(), ".cache", "tts");

export async function tts(text: string): Promise<string> {
  if (isMock()) return MOCK_WAV_BASE64;

  const hash = createHash("sha256").update(`${TTS_MODEL}:${TTS_SPEAKER}:${text}`).digest("hex");
  const file = path.join(CACHE_DIR, `${hash}.b64`);

  try {
    return await readFile(file, "utf8");
  } catch {
    // cache miss — fall through
  }

  const res = await fetch(`${BASE}/text-to-speech`, {
    method: "POST",
    headers: {
      "api-subscription-key": key(),
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      text: text.slice(0, 2500),
      target_language_code: "en-IN",
      model: TTS_MODEL,
      speaker: TTS_SPEAKER,
    }),
  });
  if (!res.ok) throw new Error(`tts ${res.status}: ${await res.text()}`);
  const json = await res.json();
  const audio: string = json.audios?.[0] ?? "";

  // Caching is an optimisation, never a reason to fail a request we already paid for.
  try {
    await mkdir(CACHE_DIR, { recursive: true });
    await writeFile(file, audio, "utf8");
  } catch {
    // read-only or full disk — serve the audio anyway
  }
  return audio;
}

/* -------------------------------- stt -------------------------------- */

// NON-NEGOTIABLE: mode must stay "verbatim". "transcribe" normalises away the
// fillers, restarts and language switches that the entire product measures.
export async function stt(audio: Blob, turnIndex = 0): Promise<string> {
  if (isMock()) return MOCK_TRANSCRIPTS[turnIndex % MOCK_TRANSCRIPTS.length];

  const fd = new FormData();
  fd.append("file", audio, "answer.webm");
  fd.append("model", STT_MODEL);
  fd.append("mode", "verbatim");

  const res = await fetch(`${BASE}/speech-to-text`, {
    method: "POST",
    headers: { "api-subscription-key": key() }, // no Content-Type — fetch sets the boundary
    body: fd,
  });
  if (!res.ok) {
    const body = await res.text();
    // Saaras caps a single file at 30 s. The UI auto-stops before that, so this is a
    // backstop — say something the candidate can act on, not a raw API error.
    if (/30 seconds|duration exceeds/i.test(body)) {
      throw new Error(
        "That answer ran past 30 seconds, which is Sarvam's limit for one recording. Keep answers under 25 seconds and try that question again.",
      );
    }
    throw new Error(`stt ${res.status}: ${body}`);
  }
  const json = await res.json();
  return json.transcript ?? "";
}

/* --------------------------- JSON parsing ---------------------------- */

/**
 * Pull the answer out of a reasoning model's output. The raw text may contain
 * several JSON blocks (the model re-derives its answer as it second-guesses),
 * possibly fenced, with the last complete one being its latest thinking.
 * `hasShape` rejects blocks that parse but aren't the object we asked for.
 */
export async function chatJSON<T>(
  prompt: string,
  maxTokens: number,
  kind: ChatKind,
  hasShape: (v: unknown) => boolean = () => true,
): Promise<T> {
  const raw = await chat(prompt, maxTokens, kind);
  const found = extractJSON<T>(raw, hasShape);
  if (found) return found;

  // One retry with a blunter nudge before giving up.
  const raw2 = await chat(
    `${prompt}\n\nOutput the JSON immediately. Do not explain, do not re-check your work.`,
    maxTokens,
    kind,
  );
  const found2 = extractJSON<T>(raw2, hasShape);
  if (found2) return found2;

  throw new Error(
    `model did not return parseable JSON (got ${raw.length} chars, no valid block)`,
  );
}

export function extractJSON<T>(raw: string, hasShape: (v: unknown) => boolean): T | null {
  const candidates: string[] = [];

  // Collect every balanced {...} / [...] span, string-aware so braces inside
  // quoted text don't throw the depth count off.
  for (let i = 0; i < raw.length; i++) {
    const open = raw[i];
    if (open !== "{" && open !== "[") continue;
    const close = open === "{" ? "}" : "]";
    let depth = 0;
    let inStr = false;
    let esc = false;
    for (let j = i; j < raw.length; j++) {
      const ch = raw[j];
      if (inStr) {
        if (esc) esc = false;
        else if (ch === "\\") esc = true;
        else if (ch === '"') inStr = false;
        continue;
      }
      if (ch === '"') inStr = true;
      else if (ch === open) depth++;
      else if (ch === close && --depth === 0) {
        candidates.push(raw.slice(i, j + 1));
        break;
      }
    }
  }

  // Last valid block of the right shape wins — it's the model's latest answer.
  for (let k = candidates.length - 1; k >= 0; k--) {
    try {
      const v = JSON.parse(candidates[k]);
      if (hasShape(v)) return v as T;
    } catch {
      // not JSON, keep looking
    }
  }

  // Nothing balanced: the output was cut off mid-object. Close it and try again —
  // a question truncated by a few words still beats a 500.
  return repairTruncated<T>(raw, hasShape);
}

function repairTruncated<T>(raw: string, hasShape: (v: unknown) => boolean): T | null {
  const starts: number[] = [];
  for (let i = 0; i < raw.length; i++) if (raw[i] === "{" || raw[i] === "[") starts.push(i);

  for (let k = starts.length - 1; k >= 0; k--) {
    const tail = raw.slice(starts[k]);
    // Two attempts: close it as-is, then again having dropped a key that was cut
    // before its value ({"a":"b","quoteFor → {"a":"b"}).
    for (const variant of [tail, tail.replace(/,\s*"[^"]*$/, "")]) {
      const fixed = closeJSON(variant);
      if (!fixed) continue;
      try {
        const v = JSON.parse(fixed);
        if (hasShape(v)) return v as T;
      } catch {
        // repair didn't produce valid JSON — try the next variant / an earlier start
      }
    }
  }
  return null;
}

/** Balance an unterminated JSON fragment, or null if it was already balanced. */
function closeJSON(s: string): string | null {
  const stack: string[] = [];
  let inStr = false;
  let esc = false;

  for (const ch of s) {
    if (inStr) {
      if (esc) esc = false;
      else if (ch === "\\") esc = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') inStr = true;
    else if (ch === "{") stack.push("}");
    else if (ch === "[") stack.push("]");
    else if (ch === "}" || ch === "]") stack.pop();
  }

  if (!stack.length && !inStr) return null; // already balanced; nothing to repair

  let out = s;
  if (inStr) {
    out += '"'; // close the string that was cut mid-word
  } else {
    // drop a dangling comma, or a key with no value yet
    out = out.replace(/,\s*"[^"]*"\s*:?\s*$/, "").replace(/[,:]\s*$/, "");
  }
  while (stack.length) out += stack.pop();
  return out;
}
