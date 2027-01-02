import { iso } from "../../core/clock";
import { redactVoiceMemoryTurns, SECRET_LINE_REMOVED } from "../../core/redact";
import type { Unit } from "../../records/unit";
import type { TranscriptTurn } from "../../voice-server/voice-server-transcript";
import type { VoiceTurn } from "../../voice-server/voice-turns";
import { turnRef } from "../../voice-server/voice-turns";
import type { Deletions } from "../corrections/deletions";
import { deletedWordsOf, isCut, isGone } from "../corrections/deletions";

// A recording read cut to a span of instants, such as a call's exact one (`fetch`'s `at` and `until`, life#875): the
// turns that overlap it (`turnsOverlapping`), kept to visible capture words wholly inside.

/** A span of instants (ISO, `until` exclusive) a recording is cut to: a call's `at` and `until`. */
export interface Within {
  at?: string;
  until?: string;
}

export const WITHIN_REFUSED =
  "at and until cut a recording only (a conversation, a voice unit or a turn ref)";

/** A page's head: the unit or conversation, and the span it is cut to. */
export const headOf = (
  id: string,
  unit: Unit | undefined,
  span: Within | null
) =>
  `${
    unit
      ? `${unit.source} ${unit.date} "${unit.title}" (${unit.id})`
      : `Conversation ${id}`
  }${span ? `, cut to ${span.at ?? "its start"} until ${span.until ?? "its end"}` : ""}`;

/** What a page on fetches: the id and the span it is cut to, so a page on keeps it. */
export const moreOf = (id: string, span: Within | null) =>
  [
    id,
    ...(span !== null && typeof span.at === "string" && span.at !== ""
      ? [`--at ${span.at}`]
      : []),
    ...(span !== null && typeof span.until === "string" && span.until !== ""
      ? [`--until ${span.until}`]
      : []),
  ].join(" ");

/** The later and the earlier of instants as `iso` writes them, the absent ones left out. */
const given = (...t: (string | undefined)[]) =>
  t.filter((x): x is string => Boolean(x)).sort();

/**
 * The span a recording is cut to, inside a unit's own bounds (the later start, the earlier end), its instants as `iso`
 * writes them: the store's are compared as text. A side not given stays open.
 */
export function spanOf(within: Within, unit?: Unit): Within {
  const [at, until] = [within.at, within.until].map((t) =>
    typeof t === "string" && t !== "" ? iso(Date.parse(t)) : undefined
  );
  return {
    at: given(unit?.start, at).at(-1),
    until: given(unit?.end, until)[0],
  };
}

/** Whether a span holds no instant: its start at or after its end. */
export const isEmptySpan = ({ at, until }: Within) =>
  Boolean(
    typeof at === "string" &&
    at !== "" &&
    typeof until === "string" &&
    until !== "" &&
    at >= until
  );

/** Mask over complete visible turns before clipping. Only page rows go to the renderer. */
export function pageTranscript(
  shown: VoiceTurn[],
  jobs: Map<string, TranscriptTurn[]>,
  span: Within | null,
  deletions: Deletions,
  lead: VoiceTurn[],
  hasOlder: boolean
) {
  const prompts = new Map<number, string>();
  const full = [...lead, ...shown].map((t, i) => {
    const turn = jobs.get(t.jobId)?.[t.turnIndex];
    const ref = turnRef(t.jobId, t.turnIndex, t.at);
    if (!turn || isGone(ref, deletions)) return "";
    if (!span) return deletedWordsOf(ref, turn.text, deletions);
    const timing = turn.captureTiming;
    if (timing?.text === "") return "";
    if (
      !isCut(ref, deletions) &&
      timing !== null &&
      timing !== undefined &&
      timing.at !== "" &&
      timing.words.length > 0
    )
      return timing.text;
    const visible = deletedWordsOf(ref, turn.text, deletions);
    if (visible.trim()) prompts.set(i, visible);
    return "";
  });
  const safe = redactVoiceMemoryTurns(full);
  // Omitted turns can supply prompts but must never absorb a pending mask or supply output.
  if (prompts.size) {
    const extra = redactVoiceMemoryTurns(
      safe.map((text, i) => prompts.get(i) ?? text)
    );
    for (const [i, text] of full.entries()) {
      if (text) safe[i] = extra[i] ?? SECRET_LINE_REMOVED;
    }
  }
  // A prompt could precede the entire silent lead. Never fetch unbounded history.
  const first = hasOlder ? full.findIndex((text) => text.trim() !== "") : -1;
  if (first >= lead.length) safe[first] = SECRET_LINE_REMOVED;

  const page = new Map<string, TranscriptTurn[]>();
  for (const [i, t] of shown.entries()) {
    const turn = jobs.get(t.jobId)?.[t.turnIndex];
    if (!turn) continue;
    const index = i + lead.length;
    const original = full[index] ?? "";
    let text = safe[index] ?? "";
    if (span) {
      const timing = turn.captureTiming;
      if (
        isCut(turnRef(t.jobId, t.turnIndex, t.at), deletions) ||
        timing?.text === ""
      )
        continue;
      if (!timing || original === "") text = NOT_TIMED;
      else {
        const clip = wordsWithin(timing, span);
        // Offsets belong to the capture, never to the shorter redacted string.
        if (!clip || text === original) text = clip;
        else if (clip !== original.trim()) text = SECRET_LINE_REMOVED;
      }
    }
    const rows = page.get(t.jobId) ?? [];
    rows[t.turnIndex] = { speakerId: turn.speakerId, text };
    page.set(t.jobId, rows);
  }
  return page;
}

interface Timed {
  at: string | null;
  text: string;
  words: number[][];
}

export const NOT_TIMED = "(turn omitted because capture timing is unavailable)";

/** A clip's words that lie wholly inside `span`, as its text spells them; "" with no timings. */
export function wordsWithin(timed: Timed | null, span: Within) {
  if (timed === null || timed.at === null || timed.at === "") {
    return "";
  }
  const start = Date.parse(timed.at);
  const from =
    typeof span.at === "string" && span.at !== ""
      ? Date.parse(span.at)
      : Number.NEGATIVE_INFINITY;
  const until =
    typeof span.until === "string" && span.until !== ""
      ? Date.parse(span.until)
      : Number.POSITIVE_INFINITY;
  let offset = 0;
  let kept = "";
  for (const [begins = 0, ends = 0, length = 0] of timed.words) {
    const word = timed.text.slice(offset, offset + length);
    offset += length;
    if (
      start + begins >= from &&
      start + begins < until &&
      start + ends <= until
    ) {
      kept += word;
    }
  }
  return kept.trim();
}
