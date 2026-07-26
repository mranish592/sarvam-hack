// Raw PDF text → structured Markdown, in code.
//
// This used to be one `sarvam-105b` call, and it was the least reliable thing in the build.
// The reason is structural, not a tuning problem: the starter tier caps max_tokens at 4096
// for reasoning AND answer combined, the answer here is a copy of the whole resume
// (~1000 tokens), and the reasoning trace on this prompt measures 7500–16000 characters
// with no relation to the input size. Measured on a real two-page resume: `finish_reason:
// "length"` with the Markdown cut off mid-word, and on a re-run `content: ""` — which is
// the "structuring failed" the user sees. Splitting it into five parallel calls still lost
// one fragment and duplicated section headings.
//
// A resume is a layout, and layout is what heuristics are for. This is deterministic, runs
// in under a millisecond, costs nothing, and cannot fail — it can only be imperfect, and
// the candidate can edit the result before starting.

/* ----------------------------- ligature repair ---------------------------- */

// pdf.js drops "fi"/"fl" ligatures when the PDF's font has no ToUnicode entry for them,
// leaving either a gap ("speci c") or nothing at all ("rst"). There is no way to infer the
// missing letters without a dictionary, so this is the resume vocabulary it actually
// happens to, longest first so "signi cantly" wins before "signi cant".
const LIGATURES: [RegExp, string][] = (
  [
    ["signi cantly", "significantly"], ["signi cant", "significant"],
    ["speci cations", "specifications"], ["speci cation", "specification"],
    ["speci cally", "specifically"], ["speci c", "specific"],
    ["classi cation", "classification"], ["noti cations", "notifications"],
    ["noti cation", "notification"], ["veri cation", "verification"],
    ["identi cation", "identification"], ["quali cations", "qualifications"],
    ["con guration", "configuration"], ["con gurations", "configurations"],
    ["con dence", "confidence"], ["con dential", "confidential"],
    ["arti cial", "artificial"], ["certi cations", "certifications"],
    ["certi cation", "certification"], ["certi cate", "certificate"],
    ["ef ciency", "efficiency"], ["ef cient", "efficient"], ["ef ciently", "efficiently"],
    ["simpli ed", "simplified"], ["identi ed", "identified"], ["uni ed", "unified"],
    ["modi ed", "modified"], ["quali ed", "qualified"], ["veri ed", "verified"],
    ["noti ed", "notified"], ["speci ed", "specified"], ["ampli ed", "amplified"],
    ["bene ts", "benefits"], ["bene t", "benefit"],
    ["pro les", "profiles"], ["pro le", "profile"], ["pro ling", "profiling"],
    ["pro tability", "profitability"], ["pro table", "profitable"], ["pro t", "profit"],
    ["work ows", "workflows"], ["work ow", "workflow"],
    ["data ow", "dataflow"], ["over ow", "overflow"], ["over ows", "overflows"],
    // "In uxDB" has no word boundary after the fragment, so it needs its own entry.
    ["In uxDB", "InfluxDB"], ["In ux", "Influx"], ["in ux", "influx"],
    ["in uence", "influence"],
    ["con rmed", "confirmed"], ["con rm", "confirm"], ["con dent", "confident"],
    ["de ned", "defined"], ["de ne", "define"], ["de nition", "definition"],
    ["rede ned", "redefined"], ["prede ned", "predefined"],
    ["traf c", "traffic"], ["of ine", "offline"], ["of ce", "office"],
    ["exibility", "flexibility"], ["exible", "flexible"],
    ["uency", "fluency"], ["uent", "fluent"],
    ["nalised", "finalised"], ["nalized", "finalized"], ["nance", "finance"],
    ["nancial", "financial"], ["rst", "first"],
    ["ows", "flows"], ["ow", "flow"], ["ags", "flags"], ["ag", "flag"],
    ["eets", "fleets"], ["eet", "fleet"], ["oor", "floor"], ["uid", "fluid"],
  ] as [string, string][]
).map(([from, to]) => [new RegExp(`\\b${from.replace(/ /g, "\\s")}\\b`, "g"), to]);

/** Only ever applied to the extracted text, never to anything a person typed. */
export function repairLigatures(text: string): string {
  let out = text;
  for (const [re, to] of LIGATURES) out = out.replace(re, to);
  return out;
}

/* ------------------------------- line kinds ------------------------------- */

const SECTIONS = [
  "professional experience", "work experience", "experience", "employment",
  "education", "technical skills", "core skills", "skills", "projects",
  "personal projects", "side projects", "extracurriculars", "extra curricular",
  "extra-curricular", "achievements", "awards", "honors", "honours",
  "certifications", "certification", "publications", "summary", "profile",
  "objective", "about", "leadership", "activities", "interests", "volunteering",
  "positions of responsibility", "responsibilities", "coursework", "languages",
  "contact", "patents", "talks", "open source",
];

const MONTH = "jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec";
const DATE = `(?:(?:${MONTH})[a-z]*\\.?,?\\s*'?\\d{2,4}|\\d{1,2}/\\d{4}|\\d{4}|present|current|ongoing|now|till date)`;
const RANGE = new RegExp(`${DATE}\\s*(?:–|—|-|to|until|through)\\s*${DATE}`, "i");
const BULLET = /^[•▪◦●○·‣*•▪●]\s*|^[-–—]\s+/;
// Deliberately anchored to domains, not bare words: "GitHub Insights" is a project, and
// treating it as a contact line stopped its bullet from being unwrapped.
const CONTACT =
  /(?:\S+@\S+\.\w|https?:\/\/|www\.|linkedin\.com|github\.(?:com|io)|\+\d[\d\s()-]{7,}|\b\d{10}\b)/i;

// "Technologies:", "AI & LLMs:" — a skills label starts a new line however long the
// previous one was, so it must never be swallowed as a wrap.
const LABEL = /^[A-Z][A-Za-z&/ .+-]{1,30}:\s/;

// A line ending on one of these is visibly unfinished, whatever the next line starts with.
const CONNECTOR =
  /\b(?:and|or|the|a|an|of|to|in|on|at|for|with|from|by|as|into|over|across|using|that|which|through|per|via|about|between|under|while|when|than)$/i;

const isSection = (line: string) => {
  const l = line.replace(/[:•]+$/, "").trim().toLowerCase();
  return l.length <= 40 && SECTIONS.includes(l);
};

/** A role line is the one carrying the dates — company, title, or both. */
const isRole = (line: string) => line.length <= 150 && RANGE.test(line);

/* -------------------------------- assembly -------------------------------- */

/**
 * Rejoin lines the PDF broke mid-sentence. Extraction wraps at the column width, so a
 * bullet arrives as two or three lines and rendering them separately would make the resume
 * look like a list of fragments.
 */
function unwrap(lines: string[]): string[] {
  const out: string[] = [];
  for (const line of lines) {
    const prev = out[out.length - 1];
    const joinable =
      prev &&
      !isSection(prev) &&
      !isRole(prev) &&
      !isSection(line) &&
      !isRole(line) &&
      !BULLET.test(line) &&
      !LABEL.test(line) &&
      !CONTACT.test(line) &&
      !CONTACT.test(prev) &&
      // A finished sentence starts something new.
      !/[.!?;:]$/.test(prev) &&
      // Either the previous line is long enough to be a wrapped body line — those are the
      // ones extraction breaks — or it visibly stops mid-phrase. A SHORT unpunctuated line
      // is a label ("Software Engineer II Bengaluru, India") and must not swallow the next.
      (prev.length >= 60 || /[,\-–&]$/.test(prev) || CONNECTOR.test(prev) || /^[a-z(,&]/.test(line));

    if (joinable) {
      out[out.length - 1] = prev.endsWith("-")
        ? prev.slice(0, -1) + line // hyphenated word split across the wrap
        : `${prev} ${line}`;
      continue;
    }
    out.push(line);
  }
  return out;
}

const titleCase = (s: string) =>
  s.toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase());

/** Pull the date range out of a role line so it can be parenthesised, which is what
 *  `roleFromResume` expects and what reads as a heading rather than a run-on. */
function splitRole(line: string): { head: string; dates: string } {
  const m = line.match(RANGE);
  if (!m) return { head: line, dates: "" };
  const head = (line.slice(0, m.index) + line.slice((m.index ?? 0) + m[0].length))
    .replace(/[,|·•\s]+$/, "")
    .replace(/^[,|·•\s]+/, "")
    .replace(/\s{2,}/g, " ")
    .trim();
  return { head: head || line, dates: m[0].trim() };
}

/**
 * The whole pass. Blocks are separated by blank lines so react-markdown treats each as its
 * own paragraph instead of running them together.
 */
export function structureResume(raw: string): string {
  const lines = repairLigatures(raw)
    .replace(/\r/g, "")
    .split("\n")
    .map((l) => l.replace(/\s+/g, " ").trim())
    .filter(Boolean);

  if (!lines.length) return "";

  const blocks: string[] = [];
  let seenName = false;
  // Everything above the first section heading is the letterhead — name, tagline, contact
  // details. None of it is a bullet, however long the line is.
  let inSection = false;

  for (const line of unwrap(lines)) {
    if (!seenName && !isSection(line) && !isRole(line) && !BULLET.test(line) && line.length <= 60) {
      blocks.push(`# ${line}`);
      seenName = true;
      continue;
    }
    seenName = true; // whatever came first stands in for the name; only one # is emitted

    if (isSection(line)) {
      blocks.push(`## ${titleCase(line.replace(/[:•]+$/, "").trim())}`);
      inSection = true;
      continue;
    }
    if (isRole(line)) {
      const { head, dates } = splitRole(line);
      blocks.push(dates ? `### ${head} (${dates})` : `### ${head}`);
      continue;
    }
    if (BULLET.test(line)) {
      blocks.push(`- ${line.replace(BULLET, "").trim()}`);
      continue;
    }
    // No glyph, but long enough to be an achievement rather than a label — extraction
    // strips bullet glyphs from plenty of PDFs, and a wall of paragraphs hides the content.
    // A skills label is a list item however short it is — "Languages: Go, Kotlin" belongs
    // in the same list as the three lines under it.
    if (inSection && (line.length >= 80 || LABEL.test(line))) {
      blocks.push(`- ${line}`);
      continue;
    }
    // The title-and-location line directly under a role reads as its subtitle.
    if (blocks[blocks.length - 1]?.startsWith("### ") && line.length <= 80) {
      blocks.push(`*${line}*`);
      continue;
    }
    blocks.push(line);
  }

  // Consecutive bullets belong to one list, so they get single newlines; everything else is
  // its own block.
  let md = "";
  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i];
    const prev = blocks[i - 1];
    const tight = i > 0 && b.startsWith("- ") && prev?.startsWith("- ");
    md += (i === 0 ? "" : tight ? "\n" : "\n\n") + b;
  }
  return md.trim();
}
