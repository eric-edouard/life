import { existsSync } from "node:fs";

import { HOUR, iso } from "../core/clock";
import { sha256Hasher } from "../core/hash";
import type { LedgerEntry } from "../records/ledger-entry";
import {
  IS_COMPUTER,
  isCaughtUp,
  SHARED_DAYS,
  SHARES_HALF,
  readStore,
  requireCaughtUp,
  type Store,
  storeFiles,
} from "./voice-store";
import { dbOf } from "./voice-store-db";

// The recorded turns and conversations Life reads from its store of the voice server's feed, and the hearing's marks.

/** A recorded turn: where its words are (`readTranscript(jobId)[turnIndex]`), when, and who the voice server says spoke. */
export interface VoiceTurn {
  at: string;
  /** How the voice server attributed the speaker: owner answer (`owner`), automatic recognition (`recognized`), or unknown/legacy (`null`). */
  basis: "owner" | "recognized" | null;
  /** When it ended, and when the feed first brought it; null on a turn stored before 20 Oct. */
  end: string | null;
  /** Recorded by a computer call (`computer:*` source), never by a pendant. */
  isComputer?: boolean;
  jobId: string;
  name: string | null;
  /** The owner answered that it is no one they know (a stranger, a video): no guess is shown on it. */
  noOne?: boolean;
  /** The voice server says the owner spoke it. */
  owner: boolean;
  /** The voice server's person, when it named the speaker (a person with no name is still someone). */
  personId: string | null;
  seen: string | null;
  turnIndex: number;
}

/** A recorded conversation with its turns, each with the span of the ask that starts at it (the hearing's marks). */
export interface VoiceConversation {
  /** The voice server has settled it (the contract's `closed`): grouping adds nothing more to it. */
  closed: boolean;
  endedAt: string;
  id: string;
  startedAt: string;
  turns: (VoiceTurn & { marks: string[] })[];
}

/** A live conversation (`c`) of the kinds Life reads: not replaced or retired (see `successor`), not dictation or silence. */
export const LIVE =
  "c.successor is null and c.kind in ('conversation', 'imported')";
/** A live conversation (`c`) Life still reads something of: not one whose every turn a computer recorded too (`heard_turns`). */
export const HEARD = `${LIVE} and (not exists (select 1 from turns where conversation_id = c.id)
  or exists (select 1 from heard_turns where conversation_id = c.id))`;
/** A transcript turn's ref, the `<job>:<turn>@<instant>` every reader cites. */
export const turnRef = (job: string, turn: number, at: string) =>
  `${job}:${turn}@${at}`;
const TURN_REF = /^([^:\s]+):(\d+)@(\S+)$/;
/** A turn ref's recording and turn, or null for any other id. */
export const parseTurnRef = (ref: string) => {
  const [, jobId, turn] = TURN_REF.exec(ref) ?? [];
  return jobId ? { jobId, turnIndex: Number(turn) } : null;
};

/** A turn ref's recording, turn and instant (`<job>:<turn>@<at>`), or null for any other id. */
export const parseTurnRefAt = (ref: string) => {
  const [, jobId, turn, at] = TURN_REF.exec(ref) ?? [];
  return jobId !== undefined &&
    jobId !== "" &&
    at !== undefined &&
    Number.isFinite(Date.parse(at))
    ? { at, jobId, turnIndex: Number(turn) }
    : null;
};

/**
 * Whether ledger ask `a` is a voice-verification refusal (ordinary unverified wake or silent
 * `voiceUnknown` marked-wake end). Continuations are included here only when `includeContinuations` is true.
 */
export const isVoiceRefusalAsk = (
  a: LedgerEntry,
  { includeContinuations = false }: { includeContinuations?: boolean } = {}
): boolean => {
  if (a.kind !== "ask" || a.via !== "watch") {
    return false;
  }
  if (a.after.markedWakeEnd === "voiceUnknown") {
    return true;
  }
  if (a.why === "speaker not identified" && a.after.confidence === "low") {
    return (
      a.after.trigger === undefined ||
      (includeContinuations && a.after.trigger === "continuation")
    );
  }
  return false;
};

/** Authoritative stored turns for one recording, read from the local voice store. */
export type TurnsOfJob = (jobId: string) => readonly VoiceTurn[];

const EMPTY_NAMES = new Map<string, string>();

/** A recording's turns as stored, each with its conversation. */
export const readTurnsOfJob = (
  store: Store,
  jobId: string
): (VoiceTurn & { conversation: string })[] =>
  dbOf(store)
    .query<VoiceTurnRow, [string]>(
      "select * from turns where job_id = ? order by start_at, turn_index"
    )
    .all(jobId)
    .map((row) => ({
      ...voiceTurnOf(row, EMPTY_NAMES),
      conversation: row.conversation_id,
    }));

/**
 * Runs `read` with a lazily-opened read-only voice-turn lookup, closing the store after.
 * Never opens or creates `voice.sqlite` when no historical lookup is needed or no store exists.
 */
export function withVoiceTurnLookup<T>(read: (turnsOfJob: TurnsOfJob) => T): T {
  const open: { store?: Store } = {};
  let tried = false;
  const cache = new Map<string, VoiceTurn[]>();
  const lookup: TurnsOfJob = (jobId) => {
    const hit = cache.get(jobId);
    if (hit) {
      return hit;
    }
    if (!tried) {
      tried = true;
      if (existsSync(storeFiles().file)) {
        open.store = readStore();
      }
    }
    const rows = open.store ? readTurnsOfJob(open.store, jobId) : [];
    cache.set(jobId, rows);
    return rows;
  };
  try {
    return read(lookup);
  } finally {
    open.store?.close();
  }
}

const isUnidentifiedAuthoritatively = (t: VoiceTurn): boolean =>
  whose(t) === "unknown" && t.basis === null;

const overlapsInstant = (t: VoiceTurn, instantMs: number): boolean => {
  const startMs = Date.parse(t.at);
  const endMs = t.end !== null ? Date.parse(t.end) : startMs;
  return (
    Number.isFinite(startMs) &&
    Number.isFinite(endMs) &&
    startMs <= instantMs &&
    instantMs <= endMs
  );
};

/**
 * Recovers `{ jobId, turnIndex, at }[]` from a voice-refusal ledger ask:
 * - On a silent `voiceUnknown` marked-wake end: uses explicit `after.wakeTurnRef` when recorded. On a historical
 *   end without `wakeTurnRef`, returns nothing unless authoritative speaker data shows exactly one turn overlapping
 *   `wakeStart` and that turn is unidentified (never falls back to the whole recording).
 * - On an ordinary refusal: prefers exact `after.turnRefs`, else recovers the first turn from `instruction.ref`
 *   (`span.ref`) via `parseTurnRef`.
 */
export const voiceRefusalTurnRefsOf = (
  a: LedgerEntry,
  turnsOfJob?: TurnsOfJob
): { at: string; jobId: string; turnIndex: number }[] => {
  const fallbackAt = a.instruction?.at ?? a.at;
  const fromRef = (ref: string) => {
    const parsed = parseTurnRefAt(ref);
    if (parsed) {
      return parsed;
    }
    const bare = parseTurnRef(ref);
    return bare ? { ...bare, at: fallbackAt } : null;
  };
  if (a.after.markedWakeEnd !== undefined) {
    if (typeof a.after.wakeTurnRef === "string") {
      const wake = fromRef(a.after.wakeTurnRef);
      return wake ? [wake] : [];
    }
    const wakeStartMs =
      typeof a.after.wakeStart === "string"
        ? Date.parse(a.after.wakeStart)
        : Number.NaN;
    if (!(Number.isFinite(wakeStartMs) && Array.isArray(a.after.turnRefs))) {
      return [];
    }
    const exact = a.after.turnRefs.flatMap((ref) => {
      if (typeof ref !== "string") {
        return [];
      }
      const parsed = fromRef(ref);
      return parsed ? [parsed] : [];
    });
    const jobIds = new Set(exact.map((t) => t.jobId));
    if (jobIds.size !== 1) {
      return [];
    }
    const [jobId] = jobIds;
    if (jobId === undefined) {
      return [];
    }
    const stored = turnsOfJob
      ? turnsOfJob(jobId)
      : withVoiceTurnLookup((lookup) => lookup(jobId));
    const overlapping = stored.filter((t) => overlapsInstant(t, wakeStartMs));
    if (overlapping.length !== 1) {
      return [];
    }
    const only = overlapping[0];
    if (
      !(
        only &&
        isUnidentifiedAuthoritatively(only) &&
        exact.some(
          (ref) => ref.jobId === only.jobId && ref.turnIndex === only.turnIndex
        )
      )
    ) {
      return [];
    }
    return [{ at: only.at, jobId: only.jobId, turnIndex: only.turnIndex }];
  }
  if (Array.isArray(a.after.turnRefs)) {
    const exact = a.after.turnRefs.flatMap((ref) => {
      if (typeof ref !== "string") {
        return [];
      }
      const parsed = fromRef(ref);
      return parsed ? [parsed] : [];
    });
    if (exact.length > 0) {
      return exact;
    }
  }
  const first =
    typeof a.instruction?.ref === "string" ? fromRef(a.instruction.ref) : null;
  return first ? [first] : [];
};

/**
 * The single turn ref (`{ jobId, turnIndex }`) a refused spoken entry offers for "That was me":
 * explicit `after.wakeTurnRef` when recorded, else the first turn recovered by `voiceRefusalTurnRefsOf`.
 */
export const voiceRefusalWakeTurnOf = (
  a: LedgerEntry,
  turnsOfJob?: TurnsOfJob
): { jobId: string; turnIndex: number } | undefined => {
  if (typeof a.after.wakeTurnRef === "string") {
    const parsed = parseTurnRef(a.after.wakeTurnRef);
    if (parsed) {
      return parsed;
    }
  }
  const first = voiceRefusalTurnRefsOf(a, turnsOfJob)[0];
  return first ? { jobId: first.jobId, turnIndex: first.turnIndex } : undefined;
};

export const nameOf = (
  personId: string | null,
  personName: string | null,
  byId: Map<string, string>
) => (personId && byId.get(personId)) || personName;

export interface VoiceTurnRow {
  conversation_id: string;
  end_at: string | null;
  is_computer?: number | null;
  is_no_one?: number;
  is_owner: number;
  job_id: string;
  person_id: string | null;
  person_name: string | null;
  seen_at: string | null;
  speaker_basis?: string | null;
  start_at: string;
  turn_index: number;
}

/**
 * The live conversations still going at `since` or after it that have words (silent ones and the owner's dictation
 * have none), with their turns, oldest first, whatever their state (late audio can reopen one: its units stay). A
 * retired conversation is gone: its successor comes through the feed. `byId`: the voice server's person id -> the name in the directory.
 * `which`: `since`, or those with these ids whenever they were.
 */
export function readConversations(
  store: Store,
  which: Date | { ids: readonly string[] },
  byId = new Map<string, string>()
): VoiceConversation[] {
  const db = dbOf(store);
  const live = `from conversations c where ${LIVE} and ${which instanceof Date ? "c.end_at >= ?" : "c.id in (select value from json_each(?))"}`;
  const from =
    which instanceof Date ? which.toISOString() : JSON.stringify(which.ids);
  const turns = Map.groupBy(
    db
      .query<VoiceTurnRow, [string]>(
        `select t.* from heard_turns t where t.conversation_id in (select c.id ${live}) order by t.start_at, t.job_id, t.turn_index`
      )
      .all(from),
    (t) => t.conversation_id
  );
  // His spans ("hey Life") by wake turn, kept while that turn is not someone else's (the voice server may name its speaker later).
  const marks = new Map(
    db
      .query<{ job_id: string; refs: string; turn_index: number }, []>(
        "select * from marks"
      )
      .all()
      .map((m) => [
        `${m.job_id}:${m.turn_index}`,
        JSON.parse(m.refs) as string[],
      ])
  );
  return db
    .query<
      {
        closed: number | null;
        end_at: string;
        id: string;
        start_at: string;
      },
      [string]
    >(`select c.* ${live} order by c.start_at`)
    .all(from)
    .flatMap((c) => {
      const said = (turns.get(c.id) ?? []).map((t) => {
        const turn = voiceTurnOf(t, byId);
        const refs = marks.get(`${t.job_id}:${t.turn_index}`) ?? [];
        // A turn the voice server gave someone else, or a recording transcribed again (its wake ref no longer this turn's): no mark.
        const marked =
          whose(turn) !== "other" &&
          refs[0] === turnRef(t.job_id, t.turn_index, t.start_at);
        return { ...turn, marks: marked ? refs : [] };
      });
      return said.length > 0
        ? [
            {
              closed: c.closed === 1,
              endedAt: c.end_at,
              id: c.id,
              startedAt: c.start_at,
              turns: said,
            },
          ]
        : [];
    });
}

/** The ids of the live conversations: a stored chapter unit stays only while its conversation is one (`frozenUnits`). */
export const liveConversations = (store: Store) =>
  new Set(
    dbOf(store)
      .query<{ id: string }, []>(
        `select c.id from conversations c where ${HEARD}`
      )
      .all()
      .map((c) => c.id)
  );

/** Whether `id` is a live conversation with at least one turn Life reads. */
export const hasLiveConversation = (store: Store, id: string) =>
  dbOf(store)
    .query(
      `select 1 from conversations c join heard_turns t on t.conversation_id = c.id where ${LIVE} and c.id = ? limit 1`
    )
    .get(id) !== null;

/** A closed conversation with its turns, in order. */
export interface ClosedConversation {
  endAt: string;
  id: string;
  startAt: string;
  turns: VoiceTurn[];
}

/** The live conversations the voice server closed that ended in `[from, to]`, each with its turns; none without turns. */
export function readClosedConversations(
  store: Store,
  from: string,
  to: string
): ClosedConversation[] {
  return dbOf(store)
    .query<{ end_at: string; id: string; start_at: string }, [string, string]>(
      `select c.id, c.start_at, c.end_at from conversations c where ${LIVE} and c.closed = 1 and c.end_at >= ? and c.end_at <= ? order by c.end_at`
    )
    .all(from, to)
    .flatMap((c) => {
      const turns = turnsBetween(store, c.id);
      return turns.length > 0
        ? [{ endAt: c.end_at, id: c.id, startAt: c.start_at, turns }]
        : [];
    });
}

/** The turns of live conversations begun from `from` until `to` (ISO, exclusive), each with its conversation. */
export const turnsBegun = (store: Store, from: string, to: string) =>
  dbOf(store)
    .query<
      Pick<
        VoiceTurnRow,
        "conversation_id" | "end_at" | "job_id" | "start_at" | "turn_index"
      >,
      [string, string]
    >(
      `select t.conversation_id, t.end_at, t.job_id, t.start_at, t.turn_index from heard_turns t
       join conversations c on c.id = t.conversation_id
       where ${LIVE} and t.start_at >= ? and t.start_at < ?`
    )
    .all(from, to);

/** How many live conversations the store holds and when the first began: what the pendant has saved. */
export const conversationsHeldIn = (store: Store) =>
  dbOf(store)
    .query<{ count: number; earliest: string | null }, []>(
      `select count(*) as count, min(c.start_at) as earliest from conversations c where ${LIVE}`
    )
    .get() ?? { count: 0, earliest: null };

/** The turns of a conversation between two instants (a unit's range; the whole conversation by default), in order (`heard_turns`). */
export const turnsBetween = (
  store: Store,
  conversationId: string,
  start?: string,
  end?: string,
  byId?: Map<string, string>
) => turnsFrom("heard_turns", store, conversationId, start, end, byId);

/** `turnsBetween` as stored, a Pendant's that a computer recorded too included: for a press or a marked wake, the Pendant's own. */
export const storedTurnsBetween = (
  store: Store,
  conversationId: string,
  start?: string,
  end?: string
) => turnsFrom("turns", store, conversationId, start, end);

function turnsFrom(
  from: "heard_turns" | "turns",
  store: Store,
  conversationId: string,
  start = "",
  end = "9999",
  byId = new Map<string, string>()
): VoiceTurn[] {
  return dbOf(store)
    .query<VoiceTurnRow, [string, string, string]>(
      `select t.*, (${IS_COMPUTER("j.source_id")}) as is_computer
       from ${from} t
       left join transcription_jobs j on j.id = t.job_id
       where t.conversation_id = ? and t.start_at >= ? and t.start_at < ?
       order by t.start_at, t.job_id, t.turn_index`
    )
    .all(conversationId, start, end)
    .map((t) => voiceTurnOf(t, byId));
}

/**
 * Whether turn `t` overlaps the span from `?1` to `?2` (ISO, `?2` exclusive): begun before its end, and begun inside it
 * or still going at its start. `?3` is the earliest start read (`overlapArgs`), so the start index bounds the scan. The
 * one test of a call's turns: the agent service's (`recordingsOf`) and `fetch`'s (`turnsOverlapping`).
 */
export const OVERLAPS =
  "t.start_at >= ?3 and t.start_at < ?2 and (t.start_at >= ?1 or coalesce(t.end_at, t.start_at) >= ?1)";

/** ponytail: a turn is taken to run at most an hour; one begun earlier is not read as crossing a span's start. */
const LONGEST_TURN = HOUR;

/** `OVERLAPS`' arguments for the span `from`..`to` (`from` "" for an open start). */
export const overlapArgs = (
  from: string,
  to: string
): [string, string, string] => [
  from,
  to,
  from ? iso(Date.parse(from) - LONGEST_TURN) : "",
];

/** The turns of a conversation that overlap `from`..`to` (`OVERLAPS`; "" and "9999" leave a side open), in order. */
export function turnsOverlapping(
  store: Store,
  conversationId: string,
  from: string,
  to: string,
  byId = new Map<string, string>()
): VoiceTurn[] {
  return dbOf(store)
    .query<VoiceTurnRow, [string, string, string, string]>(
      `select t.* from heard_turns t where ${OVERLAPS} and t.conversation_id = ?4 order by t.start_at, t.job_id, t.turn_index`
    )
    .all(...overlapArgs(from, to), conversationId)
    .map((t) => voiceTurnOf(t, byId));
}

/** Who spoke a turn, as the voice server names them: its person id (the directory may move it later), else its name; null for him or nobody. */
export const authorOf = (t: VoiceTurn) =>
  t.owner ? null : (t.personId ?? t.name);

/** Whose a turn is, as the voice server has it: his, someone the voice server named (by id or name), or nobody's. */
export function whose(t: VoiceTurn): "me" | "unknown" | "other" {
  if (t.owner) {
    return "me";
  }
  return t.personId || t.name ? "other" : "unknown";
}

export const voiceTurnOf = (
  t: VoiceTurnRow,
  byId: Map<string, string>
): VoiceTurn => ({
  at: t.start_at,
  basis:
    t.speaker_basis === "owner" || t.speaker_basis === "recognized"
      ? t.speaker_basis
      : null,
  end: t.end_at,
  ...(t.is_computer === 1 ? { isComputer: true } : {}),
  jobId: t.job_id,
  name: nameOf(t.person_id, t.person_name, byId),
  noOne: t.is_no_one === 1,
  owner: t.is_owner === 1,
  personId: t.person_id,
  seen: t.seen_at,
  turnIndex: t.turn_index,
});

/** Who the voice server says spoke a live turn, found by its ref's recording, turn and instant. */
export function turnNamingOf(store: Store) {
  const query = dbOf(store).query<
    {
      conversation: string;
      label: string | null;
      noOne: number;
      owner: number;
      personId: string | null;
      personName: string | null;
    },
    [string, number, string]
  >(
    `select t.conversation_id as conversation, t.speaker_label as label, t.is_no_one as noOne, t.is_owner as owner,
      t.person_id as personId, t.person_name as personName from turns t join conversations c on c.id = t.conversation_id
      where t.job_id = ? and t.turn_index = ? and julianday(t.start_at) = julianday(?) and ${LIVE}`
  );
  return (jobId: string, turnIndex: number, at: string) =>
    query.get(jobId, turnIndex, at) ?? undefined;
}

/**
 * Where one turn is now: when it starts, its conversation (the voice server may have moved it since it was cited) and how
 * many turns come before it there, for `fetch --from-turn`; null once the voice server dropped it.
 */
export function turnPlace(store: Store, jobId: string, turnIndex: number) {
  return dbOf(store)
    .query<
      { at: string; conversation: string; offset: number },
      [string, number]
    >(
      `select t.start_at as at, t.conversation_id as conversation, (select count(*) from heard_turns o where o.conversation_id = t.conversation_id
        and (o.start_at, o.job_id, o.turn_index) < (t.start_at, t.job_id, t.turn_index)) as offset
        from turns t where t.job_id = ?1 and t.turn_index = ?2`
    )
    .get(jobId, turnIndex);
}

/** Whether Life reads this turn: false for a Pendant's that a computer recorded too (`heard_turns`). */
export const isHeardTurn = (store: Store, jobId: string, turnIndex: number) =>
  dbOf(store)
    .query<unknown, [string, number]>(
      "select 1 from heard_turns where job_id = ? and turn_index = ?"
    )
    .get(jobId, turnIndex) !== null;

/** How far two sources may place the same words apart (their clocks). */
const SAME_ASK_S = 2;

/** Turns `o` another source recorded at the same time as turns `t` of recording `j`, within `SAME_ASK_S`: the same words, heard twice. */
const TWINS = `turns t
        join transcription_jobs j on j.id = t.job_id
        join turns o on o.start_at >= strftime('%Y-%m-%dT%H:%M:%fZ', t.start_at, '-1 hour')
          and o.start_at <= strftime('%Y-%m-%dT%H:%M:%fZ', coalesce(t.end_at, t.start_at), '+${SAME_ASK_S} seconds')
          and julianday(coalesce(o.end_at, o.start_at)) >= julianday(t.start_at) - ${SAME_ASK_S} / 86400.0
        join transcription_jobs k on k.id = o.job_id and k.source_id <> j.source_id`;

/** The refs of one turn's twins (`TWINS`). */
export const twinTurnRefs = (store: Store, jobId: string, turnIndex: number) =>
  dbOf(store)
    .query<
      { job_id: string; start_at: string; turn_index: number },
      [string, number]
    >(
      `select o.job_id, o.turn_index, o.start_at from ${TWINS}
        where t.job_id = ? and t.turn_index = ?`
    )
    .all(jobId, turnIndex)
    .map((o) => turnRef(o.job_id, o.turn_index, o.start_at));

/** Throws while the feed replays and one of these recordings is a computer's or unknown: it can't be told apart from one with no twin. */
export const requireKnownRecordings = (store: Store, jobIds: string[]) => {
  if (isCaughtUp(store)) {
    return;
  }
  const isUnsure =
    dbOf(store)
      .query(
        `select 1 from json_each(?) w left join transcription_jobs j on j.id = w.value
        where j.id is null or ${IS_COMPUTER("j.source_id")} limit 1`
      )
      .get(JSON.stringify([...new Set(jobIds)])) !== null;
  if (isUnsure) {
    requireCaughtUp(store);
  }
};

/** Whether any computer ever recorded a call: with none, no turn has a twin of one. */
export const hasComputerRecordings = (store: Store) =>
  dbOf(store)
    .query(
      `select 1 from transcription_jobs where ${IS_COMPUTER("source_id")} limit 1`
    )
    .get() !== null;

/** Whether `o` holds words of a deleted turn `t`: a line merged from several shares less than half of each, but whole seconds. */
const IS_COPY = (t: string, o: string) =>
  `(${SHARES_HALF(t, o, "shorter")} or ${SHARED_DAYS(t, o)} > ${SAME_ASK_S} / 86400.0)`;

/**
 * The twins between a computer and another source of every turn of these recordings, each with its conversation, whoever
 * is said to speak and whichever of the two is hidden: those of the same moment (`IS_COPY`) or, when the other
 * source has none, those within `SAME_ASK_S`.
 */
export const computerTwinsOf = (store: Store, jobIds: string[]) =>
  dbOf(store)
    .query<
      {
        at: string;
        conversation: string;
        job: string;
        turn: number;
        twinAt: string;
        twinConversation: string;
        twinJob: string;
        twinTurn: number;
      },
      [string]
    >(
      `select t.job_id as job, t.turn_index as turn, t.start_at as at, t.conversation_id as conversation,
          o.job_id as twinJob, o.turn_index as twinTurn, o.start_at as twinAt, o.conversation_id as twinConversation
        from ${TWINS}
        where t.job_id in (select value from json_each(?))
          and (${IS_COMPUTER("j.source_id")} or ${IS_COMPUTER("k.source_id")})
          and (${IS_COPY("t", "o")} or not exists (select 1 from turns x
            join transcription_jobs y on y.id = x.job_id and y.source_id = k.source_id
            where x.start_at >= strftime('%Y-%m-%dT%H:%M:%fZ', t.start_at, '-1 hour')
              and x.start_at <= coalesce(t.end_at, t.start_at) and ${IS_COPY("t", "x")}))`
    )
    .all(JSON.stringify([...new Set(jobIds)]));

/** The conversations a computer recorded some of, or was recording beside: the only ones with twins. */
export const readConversationsNearComputer = (store: Store) =>
  dbOf(store)
    .query<{ endAt: string; id: string; startAt: string }, []>(
      `select c.id, c.start_at as startAt, c.end_at as endAt from conversations c
        where exists (select 1 from transcription_jobs k where ${IS_COMPUTER("k.source_id")}
          and k.capture_start >= strftime('%Y-%m-%dT%H:%M:%fZ', c.start_at, '-1 hour')
          and k.capture_start <= strftime('%Y-%m-%dT%H:%M:%fZ', c.end_at, '+${SAME_ASK_S} seconds'))`
    )
    .all();

/** Every recording with a turn in this conversation, hidden ones too. */
export const readRecordingIds = (store: Store, conversation: string) =>
  dbOf(store)
    .query<{ id: string }, [string]>(
      "select distinct job_id as id from turns where conversation_id = ?"
    )
    .all(conversation)
    .map((r) => r.id);

/** The people the voice server names in the store's turns: its person id and the name it gave. */
export function speakers(store: Store) {
  return dbOf(store)
    .query<{ id: string; name: string }, []>(
      "select distinct person_id as id, person_name as name from turns where person_id is not null and person_name is not null"
    )
    .all();
}

const DIGEST_COLUMNS =
  "t.job_id || char(31) || t.turn_index || char(31) || t.conversation_id || char(31) || t.start_at || char(31) || coalesce(t.end_at, '') || char(31) || coalesce(t.person_id, '') || char(31) || coalesce(t.person_name, '') || char(31) || t.is_owner";
const DIGEST_HEX = 16;

/** One digest of the live turns up to `maxAt` (all without it), streamed, in one snapshot; "refolding" while the feed replays. */
export const digestTurnsUpTo = (
  store: Store,
  maxAt: string | undefined
): string =>
  store.transaction(() => {
    const db = dbOf(store);
    const refolding =
      db
        .query<{ refolding: number }, []>(
          "select refolding from feed_state where id = 1"
        )
        .get()?.refolding ?? 0;
    if (refolding !== 0) {
      return "refolding";
    }
    const hash = sha256Hasher();
    const sql = `select ${DIGEST_COLUMNS} as row from heard_turns t join conversations c on c.id = t.conversation_id where ${LIVE}${maxAt === undefined ? "" : " and t.start_at <= ?"} order by t.start_at, t.job_id, t.turn_index`;
    const rows =
      maxAt === undefined
        ? db.query<{ row: string }, []>(sql).iterate()
        : db.query<{ row: string }, [string]>(sql).iterate(maxAt);
    for (const { row } of rows) {
      hash.update(`${row}\n`);
    }
    return hash.digest("hex").slice(0, DIGEST_HEX);
  });

/** Whether the hearing marked a turn of this recording, as a wake or inside a span. */
export const hasMark = (store: Store, jobId: string) =>
  dbOf(store)
    .query<{ one: number }, [string, string]>(
      "select 1 as one from marks where job_id = ?1 or refs like ?2 limit 1"
    )
    .get(jobId, `%"${jobId}:%`) !== null;

/** A turn ref's job and index, without its instant. */
const turnKeyOf = (ref: string) => {
  const t = parseTurnRef(ref);
  return t ? `${t.jobId}:${t.turnIndex}` : ref;
};

/**
 * Replaces the spans (marks) the hearing found in a conversation from `from` on (a span grows as he goes on): each
 * the refs of its turns, its wake first. Only refs are kept: where and whose a wake is stays the turn's row. With
 * `wakeTurns` (the turns that hold a wake the hearing knows, by ref), only their marks are replaced: a mark of a wake
 * no longer heard (a "hey <agent>" before 21 Nov 2026) stays.
 */
export function writeMarks(
  store: Store,
  conversation: string,
  from: string,
  marks: string[][],
  wakeTurns?: readonly string[]
) {
  const now = () =>
    dbOf(store)
      .query<{ refs: string }, [string, string]>(
        `select m.refs from marks m join turns t using (job_id, turn_index)
          where t.conversation_id = ? and t.start_at >= ? order by m.refs`
      )
      .all(conversation, from)
      .map((m) => m.refs)
      .join("\n");
  const before = now();
  store.transaction(() => {
    const replaced = wakeTurns && new Set(wakeTurns.map(turnKeyOf));
    for (const m of dbOf(store)
      .query<{ job_id: string; turn_index: number }, [string, string]>(
        `select m.job_id, m.turn_index from marks m join turns t using (job_id, turn_index)
          where t.conversation_id = ? and t.start_at >= ?`
      )
      .all(conversation, from)) {
      if (!replaced || replaced.has(`${m.job_id}:${m.turn_index}`)) {
        dbOf(store).run(
          "delete from marks where job_id = ? and turn_index = ?",
          [m.job_id, m.turn_index]
        );
      }
    }
    for (const refs of marks) {
      const wake = parseTurnRef(refs[0] ?? "");
      if (wake) {
        dbOf(store).run(
          "insert or replace into marks (job_id, turn_index, refs) values (?, ?, ?)",
          [wake.jobId, wake.turnIndex, JSON.stringify(refs)]
        );
      }
    }
  });
  // Whether they changed: the units on disk carry marks, so only then do they need building again.
  return now() !== before;
}
