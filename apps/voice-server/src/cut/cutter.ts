// The server cuts the blocks (docs/timeline.md, "Fragments and blocks"). The phone sends its kept
// speech as fragments of whole Pendant pages (`storeFragment`); a source's open fragments, in
// capture order, close into blocks on the server's own clock (`blockFrom`); a closed block passes
// the Mac's gate, the quiet ranges and what is bought already, is joined into one Ogg (audio.ts
// `joinOggOpus`) and admitted as one job (`admit`), the only way a job is made. The job
// worker's `claim` stays the one way to ElevenLabs and checks the Mac and the quiet ranges again: a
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
import type { AdmissionPrice, AudioStore, BlockIdentity } from "../store/index";
import {
  admit,
  blockKey,
  blockKeyterms,
  bought,
  commitFragment,
  coverFragment,
  fragmentFailures,
  fragmentKey,
  fragmentRow,
  fragmentWithObject,
  hasJobAudio,
  holderOf,
  insertFragment,
  openFragments,
  record,
  reportError,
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
  for (let j = from; j <= to; j += 1) {
    const span = open[j] ?? { end: 0, kept: 0, start: 0 };
    kept += span.kept;
    const gap = (open[j + 1]?.start ?? said) - span.end;
    if (kept >= CUT_FROM_MS && gap > widest) {
      best = j;
      widest = gap;
    }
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
export function blockFrom(
  open: Span[],
  from: number,
  sent: number | null,
  heard: number | null,
  now: number
) {
  const said = sent ?? Number.NEGATIVE_INFINITY;
  const idle = sent !== null && heard !== null && sent >= heard;
  let kept = 0;
  let wakeAt: number | null = null;
  for (let k = from; k < open.length; k += 1) {
    const { end, kept: length } = open[k] ?? { end: 0, kept: 0 };
    kept += length;
    if (kept >= CAP_MS) {
      return {
        last: widestGap(open, from, k, said),
        onSilence: false,
        wakeAt: null,
      };
    }
    const next = open[k + 1]?.start ?? Number.POSITIVE_INFINITY;
    const seen = Math.min(next, said) - end;
    const silent = idle ? next - end : seen;
    const rule = closesNow(seen, silent, kept, now - end);
    if (rule) {
      return { last: k, onSilence: rule === "silence", wakeAt: null };
    }
    wakeAt ??=
      silent >= RECORDING_ENDS_ON_SILENCE_AFTER
        ? end + RECORDING_ENDS_ON_SILENCE_AFTER
        : null;
  }
  return { last: null, onSilence: false, wakeAt };
}

// Rule 3, nothing kept (`silent`) for 30 s by the server's clock (`waited`); rule 2, a pause the
// phone saw (`seen`) once the block holds a minute. Null: it stays open.
function closesNow(seen: number, silent: number, kept: number, waited: number) {
  if (
    silent >= RECORDING_ENDS_ON_SILENCE_AFTER &&
    waited >= RECORDING_ENDS_ON_SILENCE_AFTER
  ) {
    return "silence";
  }
  return seen >= PAUSE_MS && kept >= LONG_MS ? "pause" : null;
}

// Closes every block that is due into a job, oldest first, and says when the server's clock may
// close the next. A block ending past what the Mac vouches for waits, with those after it: every
// state the Mac sends runs the worker again. It is read again once a block's audio is read and
// stored, just before its job is admitted. A block that fails is recorded and the next goes on;
// its third failure withdraws its fragments, so the phone sends their pages again.
export async function cut(
  db: Db,
  audio: AudioStore,
  vouched: () => Date,
  now: number,
  price: AdmissionPrice
) {
  const wakes: number[] = [];
  let heldSource: string | undefined;
  for (const group of fragmentBlocks(db, now)) {
    // biome-ignore lint/performance/noAwaitInLoops: blocks in source order
    const result = await (group[0]?.fragment.sourceId === heldSource
      ? undefined
      : cutSource(db, audio, group, vouched, now, price));
    if (result?.isHeld === true) {
      heldSource = group[0]?.fragment.sourceId;
    }
    if (typeof result?.wakeAt === "number") {
      wakes.push(result.wakeAt);
    }
  }
  return wakes.length > 0 ? Math.min(...wakes) : null;
}

// One fragment of lookahead keeps a SQL page seam from becoming a silence or widest gap.
function* fragmentBlocks(
  db: Db,
  now: number
): Generator<{ fragment: Fragment; heard: Date | null; sent: Date | null }[]> {
  const group: { fragment: Fragment; heard: Date | null; sent: Date | null }[] =
    [];
  for (const row of openFragments(db)) {
    if (group[0] && group[0].fragment.sourceId !== row.fragment.sourceId) {
      yield group.splice(0);
    }
    group.push(row);
    const { last } = blockFrom(
      group.map((r) => spanOf(r.fragment.map)),
      0,
      row.sent?.getTime() ?? null,
      row.heard?.getTime() ?? null,
      now
    );
    if (last !== null && last < group.length - 1) {
      yield group.splice(0, last + 1);
    }
  }
  if (group.length > 0) {
    yield group;
  }
}

// One source's open fragments, in capture order, with what the phone last said.
const cutSource = async (
  db: Db,
  audio: AudioStore,
  group: { fragment: Fragment; heard: Date | null; sent: Date | null }[],
  vouched: () => Date,
  now: number,
  price: AdmissionPrice
) => {
  const stopped = { isHeld: true, wakeAt: null };
  const fragments = group.map((r) => r.fragment);
  const spans = fragments.map((f) => spanOf(f.map));
  const sent = group[0]?.sent?.getTime() ?? null;
  const heard = group[0]?.heard?.getTime() ?? null;
  for (let from = 0; from < spans.length; ) {
    const { last, onSilence, wakeAt } = blockFrom(
      spans,
      from,
      sent,
      heard,
      now
    );
    if (typeof last !== "number") {
      return {
        isHeld: false,
        wakeAt,
      };
    }
    const block = fragments.slice(from, last + 1);
    const end = Math.max(...spans.slice(from, last + 1).map((s) => s.end));
    const isPastVouched = () => end > vouched().getTime();
    if (isPastVouched()) {
      return stopped;
    }
    // biome-ignore lint/performance/noAwaitInLoops: blocks in order
    const held = await close(
      db,
      audio,
      block,
      onSilence,
      isPastVouched,
      price
    ).catch((error: unknown) => failed(db, audio, block, error));
    if (held === "held") {
      return stopped;
    }
    from = last + 1;
  }
  return { isHeld: false, wakeAt: stopped.wakeAt };
};

const MAX_FAILURES = 3;
async function failed(
  db: Db,
  audio: AudioStore,
  block: Fragment[],
  error: unknown
) {
  const fragment = block[0]?.id ?? "";
  record(db, "block.failed", {
    error: String(error).slice(0, 120),
    fragment,
  });
  const [tries] = fragmentFailures(db, fragment);
  for (const f of (tries?.n ?? 0) >= MAX_FAILURES ? block : []) {
    // biome-ignore lint/performance/noAwaitInLoops: one after the other
    await withdraw(db, audio, f, "failed");
  }
}

// A closed block: the fragments bought already are covered and those a quiet range touches
// withdrawn; the rest are joined and admitted as one job that takes them, in one transaction.
// "held" when, meanwhile, the Mac's watermark moved before its end or a quiet range came on one of
// its fragments: nothing admitted.
async function close(
  db: Db,
  audio: AudioStore,
  block: Fragment[],
  endedOnSilence: boolean,
  isPastVouched: () => boolean,
  price: AdmissionPrice
): Promise<"held" | undefined> {
  const parts = await readable(db, audio, block);
  const own = parts.map((p) => p.fragment);
  const [first] = own;
  if (!first) {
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
        .catch((error) => reportError(db, "orphan block", error));
    }
  }
  await Promise.all(own.map((f) => dropAudio(db, audio, f)));
  record(db, "block.closed", { fragments: own.length, job: job.id });
  return undefined;
}

// The block's fragments with their audio. Those bought already are covered and those a quiet range
// touches, or whose audio the audio store lost, withdrawn: none is read.
async function readable(db: Db, audio: AudioStore, block: Fragment[]) {
  const parts: { audio: Uint8Array; fragment: Fragment; map: JobMap }[] = [];
  for (const fragment of block) {
    if (bought(db, fragment.map, fragment.sourceId)) {
      // biome-ignore lint/performance/noAwaitInLoops: a few fragments, in order
      await cover(db, audio, fragment);
      continue;
    }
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
  return parts;
}

const dropAudio = (db: Db, audio: AudioStore, fragment: Fragment) =>
  audio
    .delete(fragment.objectKey ?? "")
    .catch((error: unknown) => reportError(db, "fragment delete", error));

// Audio bought already, or from before the quiet ranges: it leaves the audio store unread, and its pages
// stay held.
async function cover(db: Db, audio: AudioStore, fragment: Fragment) {
  const row = coverFragment(db, fragment);
  if (row) {
    await dropAudio(db, audio, fragment);
    record(db, "fragment.covered", { fragment: fragment.id });
  }
}

// A fragment a quiet range touches, or whose audio the audio store lost, goes: its row and its audio.
// The feed lists its id as a removed job with its first page, so the phone sends its pages again
// (without the range).
async function withdraw(
  db: Db,
  audio: AudioStore,
  fragment: Fragment,
  why: string
) {
  const gone = await withdrawRows(db, audio, (tx) => {
    const row = takeOpenFragment(tx, fragment);
    return row && { ...row, ids: [fragment.id] };
  });
  if (gone) {
    record(db, "fragment.withdrawn", { fragment: fragment.id, why });
  }
}

// The same fragment (an upload sent again), "held" when a job or another fragment holds any of
// these pages, else null.
function holding(db: Db, upload: BlockIdentity) {
  const holder = holderOf(db, upload);
  if (holder?.kind === "fragment" && holder.same) {
    const row = fragmentRow(db, holder);
    return row ?? ("held" as const);
  }
  return holder && ("held" as const);
}

// Stores a fragment, or says what holds its pages; idempotent. "unavailable": the audio store failed
// and nothing was kept.
export async function storeFragment(
  db: Db,
  audio: AudioStore,
  upload: BlockIdentity,
  bytes: Uint8Array
): Promise<Fragment | "held" | "unavailable"> {
  const known = holding(db, upload);
  if (known) {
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
    return commitFragment(db, (tx) => {
      const holder = holding(tx, upload);
      if (holder) {
        return holder;
      }
      const row = insertFragment(tx, upload, range, key);
      if (!row) {
        throw new Error("fragment write lost");
      }
      return row;
    });
  } finally {
    const owned = fragmentWithObject(db, key);
    if (!owned) {
      await audio
        .delete(key)
        .catch((error) => reportError(db, "orphan fragment", error));
    }
  }
}
