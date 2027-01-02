// The feed (docs/voice-source.md): what changed after a cursor, read from change_log by seq, for
// the phone and readers (GET /changes, routes/sync.ts).
// - A page is up to 500 log rows after the cursor; each (kind, ref) once, as its current row.
// - A row edited again is logged again, so it comes again under the same key with a newer seq.
// - What no longer exists (a turn a map moved off, a person merged away) is in `removed`.

import { clock } from "@life/server/src/core/clock";
import type { Db } from "@voice/db";
import { isOwnRecorder, isSettled, ownerEdits, people } from "@voice/db/schema";

import { latestSummary, latestValid, rendererFor } from "../intelligence/index";
import { placeName } from "../phone/index";
import { personRow } from "../speakers/index";
import type { ChangeKind } from "../store/index";
import {
  assignmentsByJob,
  changePage,
  ownRecorderJobs,
  conversationsByIds,
  feedOwner,
  feedTurns,
  holdersAroundInstants,
  latestSeq,
  liveOwnerEdits,
  loadAll,
  loadChapters,
  neighboursOf,
  pressesByIds,
  quietForTurns,
  quietRangesByIds,
  quietView,
  readJobsByIds,
  speakerOf,
  turnKey,
  vocabularyTerms,
  voicedIn,
  voiceId,
} from "../store/index";
import { loadTurns, personOf, shownWords } from "../transcribe/index";

// A cursor: the last seq read, then `.` and the seq a whole pull began at when the reader started from
// nothing. Every row such a reader holds was rendered after that seq, so renames up to it re-send nothing.

export const SEQ = /^\d+(\.\d+)?$/;

export function parseCursor(cursor = "0") {
  const [seq = "0", began] = cursor.split(".");
  return {
    began: began === undefined ? null : Number(began),
    seq: Number(seq),
  };
}
const PAGE = 500;

const iso = (d: Date | null) => d?.toISOString() ?? null;

// A long poll: true as soon as something is newer than `since`, false after `seconds`. Reads
// max(seq) about once a second. ponytail: polling; a wake-up from `logChange` if the second ever
// matters.
export async function waitForChange(
  db: Db,
  since: number,
  seconds: number,
  signal?: AbortSignal
) {
  const until = clock().getTime() + seconds * 1000;
  for (;;) {
    if (latestSeq(db) > since) {
      return true;
    }
    const left = until - clock().getTime();
    if (left <= 0 || signal?.aborted === true) {
      return false;
    }
    await Bun.sleep(Math.min(1000, left));
  }
}

// The page after `since`.
export function feed(
  db: Db,
  since: number,
  page = PAGE,
  began: number | null = null
) {
  const log = changePage(db, since, page);
  const refs = (kind: ChangeKind) => [
    ...new Set(log.filter((r) => r.kind === kind).map((r) => r.ref)),
  ];
  const owner = feedOwner(db);
  const ownerPersonId = owner?.id ?? null;
  // A voice named or a person renamed changes what its speakers are called: the conversations they
  // speak in come again, with their chapters (rendered as they read now) and turns.
  // Only renames after the pull began: a reader from nothing got every earlier row with today's names.
  const renamed = (kind: ChangeKind) => [
    ...new Set(
      log
        .filter((r) => r.kind === kind && r.seq > (began ?? -1))
        .map((r) => r.ref)
    ),
  ];
  const voiced = voicedIn(db, renamed("assignment"), renamed("person"));
  const conversationRefs = [...new Set([...refs("conversation"), ...voiced])];
  const conversationRows = loadConversations(db, conversationRefs);
  const turnRows = loadFeedTurns(db, refs("turn"), voiced, ownerPersonId);
  const chapterRows = loadChapters(db, refs("chapter"), voiced, (id) =>
    rendererFor(db, id)
  );
  const jobRows = readJobsByIds(db, refs("job"));
  const personRows = loadAll(db, people, refs("person"));
  const pressRows = pressesByIds(db, refs("press"));
  const quiet = quietRangesByIds(db, refs("quietRange"));
  const edits = loadAll(db, ownerEdits, refs("edit"));
  const gone = (kind: ChangeKind, found: { id: string }[]) =>
    refs(kind)
      .filter((ref) => !found.some((r) => r.id === ref))
      .map((ref) => ({ kind, ref }));
  // Withdrawn audio is a removed job with its first page: the phone sends those pages again.
  const withdrawn = refs("withdrawn").map((ref) => {
    const [id = "", first, ...source] = ref.split(":");
    const sourceId = source.join(":");
    return {
      firstPage: Number(first),
      kind: "job" as const,
      ref: id,
      sourceId,
    };
  });
  return {
    chapters: chapterRows,
    conversations: conversationRows,
    cursor: [log.at(-1)?.seq ?? since, ...(began === null ? [] : [began])].join(
      "."
    ),
    edits: edits.map((e) => ({
      at: iso(e.at),
      editedAt: e.editedAt.toISOString(),
      from: iso(e.from),
      id: e.id,
      kind: e.kind,
      source: e.source,
      target: e.target,
      to: iso(e.to),
      undoneAt: iso(e.undoneAt),
    })),
    jobs: jobRows.map((j) => ({
      captureEnd: iso(j.captureEnd),
      captureStart: iso(j.captureStart),
      durationSeconds: j.preparedDurationSeconds,
      endedOnSilence: j.endedOnSilence,
      id: j.id,
      pages: j.pages,
      sourceId: j.sourceId,
      state: j.state,
      wakeRange: j.settings.wake
        ? {
            closed: j.settings.wake.closed ?? false,
            end: new Date(j.settings.wake.end).toISOString(),
            speechEnd:
              j.settings.wake.speechEnd === undefined
                ? null
                : new Date(j.settings.wake.speechEnd).toISOString(),
            start: new Date(j.settings.wake.start).toISOString(),
          }
        : null,
    })),
    more: log.length === page,
    people: personRows.map(personRow),
    presses: pressRows.map((p) => ({
      id: p.id,
      pressedAt: p.pressedAt.toISOString(),
      readyAt: iso(p.readyAt),
      sourceId: p.sourceId,
    })),
    quietRanges: quiet.map(quietView),
    removed: [
      ...gone("conversation", conversationRows),
      ...gone("chapter", chapterRows),
      ...gone("job", jobRows),
      ...withdrawn,
      ...gone("person", personRows),
      ...gone("edit", edits),
      ...turnRows.removed.map((ref) => ({ kind: "turn" as const, ref })),
    ],
    turns: turnRows.turns,
    vocabulary: vocabularyTerms(db),
  };
}

function loadConversations(db: Db, ids: string[]) {
  if (ids.length === 0) {
    return [];
  }
  const rows = conversationsByIds(db, ids);
  const edits = liveOwnerEdits(db);
  const neighbours = neighboursOf(db, ids);
  // ponytail: a run and a place read per conversation; batch them if a page of 500 ever gets slow.
  return rows.map((c) => {
    const [start, end] = [
      c.captureStartedAt.getTime(),
      c.captureEndedAt.getTime(),
    ];
    const run = latestValid(db, c.id);
    const summary = latestSummary(db, c.id);
    const place = placeName(db, start, end);
    const edges = c.retiredAt
      ? NO_EDGES
      : edgesOf(edits, start, end, neighbours.get(c.id));
    return {
      closed: isSettled(c),
      endAt: c.captureEndedAt.toISOString(),
      endEdit: edges.end,
      id: c.id,
      kind: c.kind,
      ownerTitle: c.ownerTitle,
      ownerTitleAt: iso(c.ownerTitleAt),
      place,
      retired: c.retiredAt ? { successorId: c.successorId } : null,
      // The run shown: the latest valid run.
      runId: run?.id ?? null,
      // No run suggests splits any more.
      startAt: c.captureStartedAt.toISOString(),
      startEdit: edges.start,
      state: c.state,
      title: summary?.result.title?.text ?? null,
      tldr: summary?.result.tldr
        ? rendererFor(db, c.id)(summary.result.tldr.text)
        : null,
      waiting: c.waitingReason
        ? { reason: c.waitingReason, since: iso(c.waitingSince) }
        : null,
    };
  });
}

const NO_EDGES = { end: null, start: null };

// The live edits that made a conversation's edges, so Undo names the right one: `start`, the
// split its start comes from (one in the gap before it, or at its start), else the latest merge
// that joined it; `end`, the split its end comes from. Grouping cuts at a split's instant and
// starts the next conversation at its first speech, so a split may lie a little before the start.
function edgesOf(
  edits: (typeof ownerEdits.$inferSelect)[],
  start: number,
  end: number,
  around: { after: number | null; before: number | null } | undefined
) {
  const splitIn = (from: number, to: number) =>
    edits.findLast((e) => {
      const at = e.kind === "split" ? e.at?.getTime() : undefined;
      return at !== undefined && from <= at && at <= to;
    })?.id ?? null;
  const merge = edits.findLast(
    (e) =>
      e.kind === "merge" &&
      e.from !== null &&
      e.to !== null &&
      e.from.getTime() < end &&
      e.to.getTime() > start
  )?.id;
  return {
    end: splitIn(end, around?.after ?? end),
    start: splitIn(around?.before ?? start, start) ?? merge ?? null,
  };
}

// The live conversation each turn starts in ([start, end), of its own recorder or of none: `holdsTurn`), from one read
// of those around them.
function holdersOf(db: Db, turns: { jobId: string; startAt: Date }[]) {
  const instants = turns.map((t) => t.startAt.getTime());
  // In epoch ms: comparing dates, thousands of conversations for each turn, took a third of a long page.
  const rows = holdersAroundInstants(db, maxOf(instants), minOf(instants)).map(
    (r) => ({
      end: r.end.getTime(),
      id: r.id,
      recorder: isOwnRecorder(r.sourceId) ? r.sourceId : undefined,
      start: r.start.getTime(),
    })
  );
  const recorders = ownRecorderJobs(
    db,
    turns.map((t) => t.jobId)
  );
  return (t: { jobId: string; startAt: Date }) => {
    const at = t.startAt.getTime();
    const recorder = recorders.get(t.jobId);
    return (
      rows.find((r) => r.start <= at && at < r.end && r.recorder === recorder)
        ?.id ?? null
    );
  };
}

// The turns asked for, and every turn of the conversations whose speakers changed names. Text as
// every reader shows it (transcript.ts `keptWords`): empty when a quiet range or a media speaker
// hides it all. Each carries the live conversation it starts in (the server places words, the one
// rule) and its speaker's name as that conversation's transcript gives it. A turn is final when
// it lands (blocks are complete jobs); a changed one comes again under its key.
// No spread: a person's turns run past the engine's argument limit.
const minOf = (xs: number[]) =>
  xs.reduce((a, b) => Math.min(a, b), Number.POSITIVE_INFINITY);
const maxOf = (xs: number[]) =>
  xs.reduce((a, b) => Math.max(a, b), Number.NEGATIVE_INFINITY);

function loadFeedTurns(
  db: Db,
  refs: string[],
  conversationIds: string[],
  ownerPersonId: string | null
) {
  const rows = feedTurns(db, refs, conversationIds);
  const found = new Set(rows.map((t) => turnKey(t.jobId, t.turnIndex)));
  const removed = refs.filter((r) => !found.has(r));
  if (rows.length === 0) {
    return { removed, turns: [] };
  }
  const byJob = assignmentsByJob(
    db,
    rows.map((t) => t.jobId)
  );
  const quiet = quietForTurns(db, rows);
  const holder = holdersOf(db, rows);
  const names = namesIn(db, rows.map(holder));
  return {
    removed,
    turns: rows.map((t) => {
      const speaker = speakerOf(
        byJob.get(t.jobId),
        t.speakerLabel,
        t.turnIndex
      );
      const person = personOf(speaker);
      // A split voice has its own rows, so an answer on the whole voice is read from the label's row too.
      // The label's sound match says nothing of a split turn; only the owner's answer on the label does.
      const isNoOne =
        !person &&
        (speaker?.status === "stranger" ||
          [speaker, speakerOf(byJob.get(t.jobId), t.speakerLabel, null)].some(
            isOwnersNoOne
          ));
      const conversationId = holder(t);
      const voices = names.get(conversationId ?? "");
      return {
        conversationId,
        endAt: t.endAt.toISOString(),
        jobId: t.jobId,
        language: t.language,
        speaker: {
          basis: person ? (speaker?.source ?? null) : null,
          displayName: displayName(person, voices, t),
          isNoOne,
          isOwner: person?.id === ownerPersonId,
          label: t.speakerLabel,
          personId: person?.id ?? null,
          personName: person?.name ?? null,
        },
        startAt: t.startAt.toISOString(),
        turnIndex: t.turnIndex,
        ...shownWords(t, speaker?.status === "media", quiet(t)),
      };
    }),
  };
}

// The owner's answer that names no one: a stranger, media, not relevant, several people.
const isOwnersNoOne = (a?: { source: string; status: string }) =>
  a?.source === "owner" && a.status !== "person";

// The turn's speaker as its conversation's transcript names it: the person, else its voice there.
const displayName = (
  person: { name: string } | null,
  voices: Map<string, string> | undefined,
  t: { jobId: string; speakerLabel: string | null }
) => person?.name ?? voices?.get(voiceId(t.jobId, t.speakerLabel)) ?? "Speaker";

// What each conversation's transcript calls each voice (transcript.ts `speakerNames`).
// ponytail: one transcript read per conversation on the page; a voice-order query if it gets slow.
function namesIn(db: Db, ids: (string | null)[]) {
  const unique = [
    ...new Set(ids.flatMap((id) => (id !== null && id !== "" ? [id] : []))),
  ];
  return new Map(
    unique.map((id) => {
      const voices = new Map<string, string>();
      const loaded = loadTurns(db, id);
      for (const t of loaded?.turns ?? []) {
        if (!t.person) {
          voices.set(voiceId(t.ref.jobId, t.speakerLabel), t.speaker);
        }
      }
      return [id, voices] as const;
    })
  );
}
