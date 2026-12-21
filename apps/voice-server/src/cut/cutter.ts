// The server cuts the blocks (docs/timeline.md, "Fragments and blocks"). The phone sends its kept
// speech as fragments of whole Pendant pages (`storeFragment`); a source's open fragments, in
// capture order, close into blocks on the server's own clock (`blockFrom`); a closed block passes
// the Mac's gate, the quiet ranges and what is bought already, is joined into one Ogg (audio.ts
// `joinOggOpus`) and admitted as one job (`admit`), the only way a job is made. The job
// worker's `claim` stays the one way to MAI and checks the Mac and the quiet ranges again: a
// range that comes late withdraws one fragment here, the whole job there. A page is in one
// fragment, and in one job that isn't failed. A fragment is open while it has audio, in a job
// once it has a job, and covered (its pages held, nothing sent) with neither. The rules the worker
// shares (`touchesQuiet`, `withdrawRows`) are here too, so jobs.ts calls the cutter and not back.

import { sha256Hex } from "@life/server/src/core/hash";
import { RECORDING_ENDS_ON_SILENCE_AFTER } from "@life/server/src/core/quiet";
import type { Db } from "@voice/db";
import type { JobMap, speechFragments } from "@voice/db/schema";
import { joinTouching } from "@voice/db/schema";

import { captureRange } from "../shared/index";
import type {
  AdmissionPrice,
  AudioStore,
  BlockIdentity,
  WakeMark,
} from "../store/index";
import {
  admit,
  blockKey,
  blockKeyterms,
  bought,
  coverFragment,
  fragmentFailures,
  fragmentKey,
  fragmentRow,
  fragmentWithObject,
  hasJobAudio,
  holderOf,
  insertFragment,
  inTransaction,
  openFragments,
  overlapsWake,
  pendingPressesForSource,
  record,
  reportError,
  settlePendingPresses,
  storeAudio,
  takeOpenFragment,
  touchesQuiet,
  withdrawRows,
} from "../store/index";
import { joinOggOpus, oggOpusSeconds } from "./audio";

type Fragment = typeof speechFragments.$inferSelect;

// A block closes at 2 minutes of kept speech, at its widest gap between fragments after 1.5.
const CAP_MS = 120_000;
const CUT_FROM_MS = 90_000;
// A pause the phone saw closes a block of a minute or more at 5 s.
const PAUSE_MS = 5000;
const LONG_MS = 60_000;
// Only after sentThrough proves a pause. Silence inferred from a stalled upload is unsafe here. Sooner when the phone
// heard his speech after the wake end (the mark's `speechEnd`): the block closes at the fragment that reaches it.
const WAKE_PAUSE_MS = 2000;
// Otherwise a block closes `RECORDING_ENDS_ON_SILENCE_AFTER` (30 s, core/quiet.ts: Life reads a recording as complete
// by it too) after its last speech: nothing came by the server's clock.

// A fragment as the close rules read it, in epoch ms: its first and last kept instants, and its
// kept length.
export interface Span {
  end: number;
  kept: number;
  start: number;
}

const spanOf = (map: JobMap): Span => ({
  ...(captureRange(map) ?? { end: 0, start: 0 }),
  kept: map.segments.reduce((sum, [from, to]) => sum + to - from, 0),
});

// At the cap: the fragment after which the gap is widest, once the block holds 1.5 minutes. A seam
// inside a long stretch is a gap of 0, so it is taken only when there is no pause; after the last
// fragment, the gap is what the phone saw.
const widestGap = (open: Span[], from: number, to: number, said: number) => {
  let best = to;
  let widest = Number.NEGATIVE_INFINITY;
  let kept = 0;
  for (let j: number = from; j <= to; j += 1) {
    const span = open[j] ?? { end: 0, kept: 0, start: 0 };
    kept += span.kept;
    const gap = (open[j + 1]?.start ?? said) - span.end;
    const isBest = kept >= CUT_FROM_MS && gap > widest;
    best = isBest ? j : best;
    widest = isBest ? gap : widest;
  }
  return best;
};

// The block that starts at fragment `from` of a source's open ones (in capture order): its last
// fragment once it closes, else when the server's clock may close it (null: only a fragment or the
// phone's word can), and whether it closed on rule 3 (`onSilence`, the job's `endedOnSilence`).
// `sent` is the phone's sentThrough, `heard` heard-through, `now` the wall clock.
// A block closes:
// 1. at the cap, 2 minutes of kept speech;
// 2. on a pause the phone saw (nothing kept between its end and the next fragment or `sent`) of 5 s,
//    once it holds a minute;
// 3. 30 s after its end by the server's clock, when nothing kept came in those 30 s: the next
//    fragment starts later, and the phone sent through them or had nothing left (`sent` reached
//    `heard`).
const closedDecisionOf = (
  splitAt: number | null,
  last: number,
  onSilence: boolean
) =>
  splitAt !== null
    ? { last: splitAt, onSilence: false, wakeAt: null }
    : { last, onSilence, wakeAt: null };

const hasPressClosingAt = (
  presses: readonly number[],
  fromStart: number,
  step: { end: number; next: number },
  cursor: { heard: number | null; idle: boolean; said: number }
): boolean =>
  presses.some(
    (p) =>
      (p <= step.end && p >= fromStart) ||
      (p > step.end &&
        step.next > p &&
        (cursor.said >= p ||
          (cursor.idle && cursor.heard !== null && cursor.heard >= p)))
  );

type Greeting = Pick<WakeMark, "end" | "speechEnd" | "start">;

const isGreetingHit = (
  span: Span | undefined,
  greeting: Greeting | undefined
): boolean =>
  greeting !== undefined &&
  span !== undefined &&
  overlapsWake(span.start, span.end, greeting);

const spanStepOf = (open: Span[], k: number, said: number, idle: boolean) => {
  const span = open[k];
  const end = span?.end ?? 0;
  const next = open[k + 1]?.start ?? Number.POSITIVE_INFINITY;
  const seen = Math.min(next, said) - end;
  return {
    end,
    kept: span?.kept ?? 0,
    next,
    seen,
    silent: idle ? next - end : seen,
    span,
  };
};

export const blockFrom = (
  open: Span[],
  from: number,
  sent: number | null,
  heard: number | null,
  now: number,
  presses: readonly number[] = [],
  greeting?: Greeting
): { last: number | null; onSilence: boolean; wakeAt: number | null } => {
  const said = sent ?? Number.NEGATIVE_INFINITY;
  const idle = sent !== null && heard !== null && sent >= heard;
  const cursor = { heard, idle, said };
  const fromStart = open[from]?.start ?? 0;
  let kept = 0;
  let wakeAt: number | null = null;
  let marked = false;
  let wakeStart: number | null = null;
  for (let k = from; k < open.length; k += 1) {
    const step = spanStepOf(open, k, said, idle);
    if (isGreetingHit(step.span, greeting)) {
      marked = true;
      wakeStart ??= k;
    }
    const splitAt =
      wakeStart !== null && wakeStart > from ? wakeStart - 1 : null;
    kept += step.kept;
    if (kept >= CAP_MS) {
      return {
        last: splitAt ?? widestGap(open, from, k, said),
        onSilence: false,
        wakeAt: null,
      };
    }
    const rule = closesNow(step.seen, step.silent, kept, now - step.end);
    if (rule !== null) {
      // Split pre-wake fragments off when closing so the wake job stays small and claims first.
      return closedDecisionOf(splitAt, k, rule === "silence");
    }
    // A short wake pause, his speech after the wake ending inside this fragment (the phone heard it end: never a
    // later fragment starting past it; in the wake's block, or one after it when he spoke on), or a pending button
    // press closes the block without proving endedOnSilence.
    if (
      (marked && step.seen >= WAKE_PAUSE_MS) ||
      (greeting?.speechEnd !== undefined &&
        (marked || fromStart >= greeting.end) &&
        step.end >= greeting.speechEnd &&
        (step.span?.start ?? Number.POSITIVE_INFINITY) <= greeting.speechEnd) ||
      hasPressClosingAt(presses, fromStart, step, cursor)
    ) {
      return closedDecisionOf(splitAt, k, false);
    }
    if (wakeAt === null && step.silent >= RECORDING_ENDS_ON_SILENCE_AFTER) {
      wakeAt = step.end + RECORDING_ENDS_ON_SILENCE_AFTER;
    }
  }
  return { last: null, onSilence: false, wakeAt };
};

// Rule 3, nothing kept (`silent`) for 30 s by the server's clock (`waited`); rule 2, a pause the
// phone saw (`seen`) once the block holds a minute. Null: it stays open.
const closesNow = (
  seen: number,
  silent: number,
  kept: number,
  waited: number
): "pause" | "silence" | null => {
  if (
    silent >= RECORDING_ENDS_ON_SILENCE_AFTER &&
    waited >= RECORDING_ENDS_ON_SILENCE_AFTER
  ) {
    return "silence";
  }
  return seen >= PAUSE_MS && kept >= LONG_MS ? "pause" : null;
};

// Closes every block that is due into a job, oldest first, and says when the server's clock may
// close the next. A block ending past what the Mac vouches for waits, with those after it: every
// state the Mac sends runs the worker again. It is read again once a block's audio is read and
// stored, just before its job is admitted. A block that fails is recorded and the next goes on;
// its third failure withdraws its fragments, so the phone sends their pages again.
export const cut = async (
  db: Db,
  audio: AudioStore,
  vouched: () => Date,
  now: number,
  price: AdmissionPrice,
  wake?: WakeMark
): Promise<number | null> => {
  const wakes: number[] = [];
  let heldSource: string | undefined;
  for (const group of fragmentBlocks(db, now, wake)) {
    const result = await (group.block[0]?.sourceId === heldSource
      ? undefined
      : cutSource(db, audio, group, vouched, price));
    if (result?.isHeld === true) {
      heldSource = group.block[0]?.sourceId;
    }
    if (typeof result?.wakeAt === "number") {
      wakes.push(result.wakeAt);
    }
  }
  // Settle any pending button presses whose audio and Mac ordered proof are now complete.
  settlePendingPresses(db, vouched(), new Date(now));
  return wakes.length > 0 ? Math.min(...wakes) : null;
};

interface FragmentRow {
  fragment: Fragment;
  heard: Date | null;
  sent: Date | null;
}
interface FragmentBlock {
  block: Fragment[];
  decision: ReturnType<typeof blockFrom>;
}

// Decide with lookahead once; admission keeps that decision after the lookahead leaves.
const decidedBlocks = function* decidedBlocks(
  group: FragmentRow[],
  now: number,
  isComplete: boolean,
  presses: readonly number[],
  greeting?: Greeting
): Generator<FragmentBlock> {
  while (group.length > 0) {
    const decision = blockFrom(
      group.map((r) => spanOf(r.fragment.map)),
      0,
      group[0]?.sent?.getTime() ?? null,
      group[0]?.heard?.getTime() ?? null,
      now,
      presses,
      greeting
    );
    if (
      !isComplete &&
      (decision.last === null || decision.last === group.length - 1)
    ) {
      return;
    }
    yield {
      block: group
        .splice(0, decision.last === null ? group.length : decision.last + 1)
        .map((r) => r.fragment),
      decision,
    };
  }
};

const fragmentBlocks = function* fragmentBlocks(
  db: Db,
  now: number,
  wake?: WakeMark
): Generator<FragmentBlock> {
  const group: FragmentRow[] = [];
  let presses: number[] = [];
  let greeting: Greeting | undefined;
  for (const row of openFragments(db)) {
    if (
      group[0] !== undefined &&
      group[0].fragment.sourceId !== row.fragment.sourceId
    ) {
      yield* decidedBlocks(group, now, true, presses, greeting);
    }
    if (group.length === 0) {
      greeting = wake?.sourceId === row.fragment.sourceId ? wake : undefined;
      presses = pendingPressesForSource(db, row.fragment.sourceId);
    }
    group.push(row);
    yield* decidedBlocks(group, now, false, presses, greeting);
  }
  yield* decidedBlocks(group, now, true, presses, greeting);
};

const cutSource = async (
  db: Db,
  audio: AudioStore,
  { block, decision }: FragmentBlock,
  vouched: () => Date,
  price: AdmissionPrice
): Promise<{ isHeld: boolean; wakeAt: number | null }> => {
  if (decision.last === null) {
    return { isHeld: false, wakeAt: decision.wakeAt };
  }
  const end = Math.max(...block.map((f) => spanOf(f.map).end));
  const isPastVouched = () => end > vouched().getTime();
  const held = isPastVouched()
    ? "held"
    : await close(
        db,
        audio,
        block,
        decision.onSilence,
        isPastVouched,
        price
      ).catch((error: unknown) => failed(db, audio, block, error));
  return { isHeld: held === "held", wakeAt: decision.wakeAt };
};

const MAX_FAILURES = 3;
const MAX_ERROR_LEN = 120;
const failed = async (
  db: Db,
  audio: AudioStore,
  block: Fragment[],
  error: unknown
): Promise<void> => {
  const fragment = block[0]?.id ?? "";
  record(db, "block.failed", {
    error: String(error).slice(0, MAX_ERROR_LEN),
    fragment,
  });
  const [tries] = fragmentFailures(db, fragment);
  const toWithdraw = (tries?.n ?? 0) >= MAX_FAILURES ? block : [];
  for (const f of toWithdraw) {
    await withdraw(db, audio, f, "failed");
  }
};

// A closed block: the fragments bought already are covered and those a quiet range touches
// withdrawn; the rest are joined and admitted as one job that takes them, in one transaction.
// "held" when, meanwhile, the Mac's watermark moved before its end or a quiet range came on one of
// its fragments: nothing admitted.
const close = async (
  db: Db,
  audio: AudioStore,
  block: Fragment[],
  endedOnSilence: boolean,
  isPastVouched: () => boolean,
  price: AdmissionPrice
): Promise<"held" | undefined> => {
  const parts = await readable(db, audio, block);
  const own = parts.map((p) => p.fragment);
  const [first] = own;
  if (first === undefined) {
    return undefined;
  }
  // Each fragment was checked to join at upload.
  const joined = joinOggOpus(parts);
  if (!joined) {
    throw new Error(`fragments from ${first.id} don't join`);
  }
  const pages = joinTouching(
    own.flatMap((f) => f.pages).sort(([a], [b]) => a - b)
  );
  const sha = sha256Hex(joined.audio);
  const key = blockKey(first.sourceId, pages.at(0)?.[0] ?? 0, sha);
  await audio.put(key, joined.audio);
  // The Mac's watermark moved back, or a quiet range came, while its audio was read and stored: no
  // job, and its fragments wait (one a range touches is withdrawn at the next close).
  if (isPastVouched() || own.some((f) => touchesQuiet(db, f.map))) {
    await audio.delete(key);
    return "held" as const;
  }
  // Its pages are its fragments' alone, and each was judged bought on its own.
  let admitted = false;
  let job: ReturnType<typeof admit>;
  try {
    job = admit(
      db,
      {
        audioSha256: sha,
        endedOnSilence,
        map: joined.map,
        objectKey: key,
        pages,
        preparedDurationSeconds: oggOpusSeconds(joined.audio) ?? 0,
        settings: {
          keyterms: blockKeyterms(db),
          languageCode: null,
          numSpeakers: null,
        },
        sourceId: first.sourceId,
      },
      own.map((f) => f.id),
      price
    );
    admitted = true;
  } finally {
    // An admission rollback leaves the fragments retryable, but must not leak a block object.
    if (!(admitted || hasJobAudio(db, key))) {
      await audio
        .delete(key)
        .catch((error: unknown) => reportError(db, "orphan block", error));
    }
  }
  await Promise.all(own.map((f) => dropAudio(db, audio, f)));
  record(db, "block.closed", { fragments: own.length, job: job.id });
  return undefined;
};

// The block's fragments with their audio. Those bought already are covered and those a quiet range
// touches, or whose audio the audio store lost, withdrawn: none is read.
const readable = async (
  db: Db,
  audio: AudioStore,
  block: Fragment[]
): Promise<{ audio: Uint8Array; fragment: Fragment; map: JobMap }[]> => {
  const parts: { audio: Uint8Array; fragment: Fragment; map: JobMap }[] = [];
  for (const fragment of block) {
    if (bought(db, fragment.map, fragment.sourceId)) {
      await cover(db, audio, fragment);
    } else {
      const bytes =
        !touchesQuiet(db, fragment.map) &&
        (await audio.get(fragment.objectKey ?? ""));
      if (bytes) {
        parts.push({ audio: bytes, fragment, map: fragment.map });
      } else {
        await withdraw(
          db,
          audio,
          fragment,
          bytes === false ? "quiet" : "no_audio"
        );
      }
    }
  }
  return parts;
};

const dropAudio = (
  db: Db,
  audio: AudioStore,
  fragment: Fragment
): Promise<void> =>
  audio
    .delete(fragment.objectKey ?? "")
    .catch((error: unknown) => reportError(db, "fragment delete", error));

// Audio bought already, or from before the quiet ranges: it leaves the audio store unread, and its pages
// stay held.
const cover = async (
  db: Db,
  audio: AudioStore,
  fragment: Fragment
): Promise<void> => {
  const row = coverFragment(db, fragment);
  if (row !== undefined) {
    await dropAudio(db, audio, fragment);
    record(db, "fragment.covered", { fragment: fragment.id });
  }
};

// A fragment a quiet range touches, or whose audio the audio store lost, goes: its row and its audio.
// The feed lists its id as a removed job with its first page, so the phone sends its pages again
// (without the range).
const withdraw = async (
  db: Db,
  audio: AudioStore,
  fragment: Fragment,
  why: string
): Promise<void> => {
  const gone = await withdrawRows(db, audio, (tx) => {
    const row = takeOpenFragment(tx, fragment);
    return row === undefined ? undefined : { ...row, ids: [fragment.id] };
  });
  if (gone) {
    record(db, "fragment.withdrawn", { fragment: fragment.id, why });
  }
};

// The same fragment (an upload sent again), "held" when a job or another fragment holds any of
// these pages, else null.
const holding = (db: Db, upload: BlockIdentity): Fragment | "held" | null => {
  const holder = holderOf(db, upload);
  if (holder?.kind === "fragment" && holder.same) {
    const row = fragmentRow(db, holder);
    return row ?? ("held" as const);
  }
  return holder === null ? null : ("held" as const);
};

// Stores a fragment, or says what holds its pages; idempotent. "unavailable": the audio store failed
// and nothing was kept.
export const storeFragment = async (
  db: Db,
  audio: AudioStore,
  upload: BlockIdentity,
  bytes: Uint8Array
): Promise<Fragment | "held" | "unavailable"> => {
  const known = holding(db, upload);
  if (known !== null) {
    return known;
  }
  const key = fragmentKey(
    upload.sourceId,
    upload.pages.at(0)?.[0] ?? 0,
    upload.audioSha256
  );
  if (!(await storeAudio(audio, key, bytes))) {
    return "unavailable";
  }
  const range = captureRange(upload.map) ?? { end: 0, start: 0 };
  try {
    return inTransaction(db, (tx) => {
      const holder = holding(tx, upload);
      if (holder !== null) {
        return holder;
      }
      const row = insertFragment(tx, upload, range, key);
      if (row === undefined) {
        throw new Error("fragment write lost");
      }
      return row;
    });
  } finally {
    const owned = fragmentWithObject(db, key);
    if (owned === undefined) {
      await audio
        .delete(key)
        .catch((error: unknown) => reportError(db, "orphan fragment", error));
    }
  }
};
