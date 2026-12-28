import type { Database } from "bun:sqlite";
import { existsSync } from "node:fs";

import { z } from "zod";

import { clock, DAY } from "../core/clock";
import { readJson, writeJson } from "../core/files";
import { call } from "./voice-server-call";
import type { Store } from "./voice-store";
import { readStore, storeFiles } from "./voice-store";
import { dbOf } from "./voice-store-db";
import { parseTurnRef, turnRef } from "./voice-turns";

// Recorded conversations from the voice server's change feed (GET /changes), read with the owner's device token
// (VOICE_TOKEN in .env). Reads through `call` (reads by POST: /search, /voice-notes/transcript); every write through `writeVoiceServer`, the closed list `VOICE_SERVER_WRITES`. The feed is a gap-free cursor (a seq, maybe marked `.<seq>`, kept as given): `since=0` is the whole archive, then each
// page's `cursor`. Life folds every page into a small local store (derived/watch/voice.sqlite: the conversations, and
// for every turn only who spoke, when, and when the feed brought it, never its text; plus the hearing's marks) and builds
// units from that store.
// Only the watcher (apps/server/src/host/watcher/watch.ts) calls `poll`: a page folded in anywhere else would never be heard (eric-edouard/life#5).

const WAIT_MARGIN_S = 30;

// The shapes Life reads from the voice server's API, each field as nullable or optional as the voice server's contract says
// (`apps/server/openapi.json` in the voice server; voice-server-contract.test.ts checks it). Fields Life doesn't read (its chapters and
// summaries among them) are left out and ignored.
export const Page = z.object({
  conversations: z.array(
    z.object({
      // Settled (the contract's `closed`): grouping adds nothing more to it; late audio or an edit can reopen it.
      closed: z.boolean().nullish(),
      endAt: z.string(),
      id: z.string(),
      kind: z.string(),
      // A retired conversation has a successor, or none (the voice server dropped it, e.g. playback it transcribed by mistake).
      retired: z.object({ successorId: z.string().nullable() }).nullable(),
      startAt: z.string(),
      state: z.string(),
    })
  ),
  cursor: z.string(),
  // Each recording: `endedOnSilence` (null on older ones), its `state`, and the phone source and Pendant pages it is of.
  jobs: z.array(
    z.object({
      captureEnd: z.string().nullish(),
      captureStart: z.string().nullish(),
      endedOnSilence: z.boolean().nullish(),
      id: z.string(),
      pages: z.array(z.array(z.number())).nullish(),
      sourceId: z.string().nullish(),
      state: z.string().nullish(),
      wakeRange: z
        .object({
          closed: z.boolean().nullish(),
          end: z.string(),
          speechEnd: z.string().nullish(),
          start: z.string(),
        })
        .nullish(),
    })
  ),
  more: z.boolean(),
  presses: z
    .array(
      z.object({
        id: z.string(),
        pressedAt: z.string(),
        readyAt: z.string().nullable(),
        sourceId: z.string(),
      })
    )
    .optional(),
  removed: z.array(
    z.object({
      firstPage: z.number().optional(),
      kind: z.string(),
      ref: z.string(),
      sourceId: z.string().optional(),
    })
  ),
  turns: z
    .array(
      z.object({
        // null while the voice server has not yet grouped the turn into a conversation; it is sent again once it has.
        conversationId: z.string().nullable(),
        endAt: z.string(),
        jobId: z.string(),
        // Who spoke, as the server resolves it: a name given to one turn beats the voice's name.
        speaker: z.object({
          basis: z.string().nullish(),
          // Required, with `label`: a voice server not yet restarted must fail the poll, not store "no answer".
          isNoOne: z.boolean(),
          isOwner: z.boolean().default(false),
          label: z.string().nullable(),
          personId: z.string().nullable(),
          personName: z.string().nullable(),
        }),
        startAt: z.string(),
        turnIndex: z.number(),
      })
    )
    .transform((ts) =>
      ts.filter(
        (t): t is typeof t & { conversationId: string } =>
          t.conversationId !== null
      )
    ),
});
type Page = z.infer<typeof Page>;

const DIGITS = /^\d+(\.\d+)?$/;

const readCursor = (store: Store): string => {
  const cursor = readJson<{ cursor?: string }>(store.cursor)?.cursor;
  return typeof cursor === "string" && DIGITS.test(cursor) ? cursor : "0";
};

/** A stored turn's owner flag, by recording and turn. */
const ownerRow = (store: Store) =>
  dbOf(store).query<{ is_owner: number }, [string, number]>(
    "select is_owner from turns where job_id = ? and turn_index = ?"
  );

/** Whether the voice server credits this turn (a turn ref) to the owner now, as the feed last sent it. */
export const ownerSpoke = (store: Store, ref: string): boolean => {
  const t = parseTurnRef(ref);
  return Boolean(t && ownerRow(store).get(t.jobId, t.turnIndex)?.is_owner);
};

/** The stored successor: null while live; "" when retired with none (the voice server dropped it), so `successor is null` stays "live". */
const successor = (c: { retired: { successorId: string | null } | null }) =>
  c.retired ? (c.retired.successorId ?? "") : null;

/** A stored conversation's or turn's start: where the units built from it begin. */
const storedStartOf = (db: Database) => ({
  conversation: (id: string) =>
    db
      .query<{ at: string }, [string]>(
        "select start_at as at from conversations where id = ?"
      )
      .get(id)?.at,
  turn: (job: string, index: number) =>
    db
      .query<{ at: string }, [string, number]>(
        "select start_at as at from turns where job_id = ? and turn_index = ?"
      )
      .get(job, index)?.at,
});

/** Deletes the turn `<job>:<turn>`. Returns its stored start. */
const dropTurn = (
  db: Database,
  ref: string
): ReturnType<ReturnType<typeof storedStartOf>["turn"]> => {
  const cut = ref.lastIndexOf(":");
  const [job, index] = [ref.slice(0, cut), Number(ref.slice(cut + 1))];
  const at = storedStartOf(db).turn(job, index);
  db.run("delete from turns where job_id = ? and turn_index = ?", [job, index]);
  // An explicit server removal is the only proof a retained timestamp is no longer needed.
  db.run("delete from refold_turn_seen where job_id = ? and turn_index = ?", [
    job,
    index,
  ]);
  return at;
};

/** Deletes what the feed says went: a conversation, a turn (`<job>:<turn>`), or an ordinary (non-withdrawn) job. Returns its stored start. */
const drop = (
  db: Database,
  r: Page["removed"][number],
  keepJobs: ReadonlySet<string>
): string | undefined => {
  if (r.kind === "conversation") {
    const at = storedStartOf(db).conversation(r.ref);
    db.run("delete from conversations where id = ?", [r.ref]);
    return at;
  }
  if (r.kind === "job" && r.firstPage === undefined) {
    if (keepJobs.has(r.ref)) {
      return undefined;
    }
    const existing = db
      .query<{ capture_start: string | null; state: string | null }, [string]>(
        "select capture_start, state from transcription_jobs where id = ?"
      )
      .get(r.ref);
    if (!existing || existing.state === "withdrawn") {
      return undefined;
    }
    db.run("delete from transcription_jobs where id = ?", [r.ref]);
    return existing.capture_start ?? undefined;
  }
  return r.kind === "turn" ? dropTurn(db, r.ref) : undefined;
};

/** A page's recordings as stored rows. A withdrawn one (a removed `job` with its first page) is kept, not dropped: its pages are not in until the phone sends them again (`voice-server-speech.ts`). */
const jobRowsOf = (page: Page) => [
  ...page.jobs.map((j) => [
    j.id,
    j.endedOnSilence ? 1 : 0,
    j.state ?? null,
    j.sourceId ?? null,
    j.pages?.[0]?.[0] ?? null,
    j.pages?.at(-1)?.[1] ?? null,
    j.captureStart ?? null,
    j.captureEnd ?? null,
    j.wakeRange?.start ?? null,
    j.wakeRange?.end ?? null,
    j.wakeRange?.speechEnd ?? null,
    j.wakeRange?.closed === true ? 1 : null,
  ]),
  ...page.removed.flatMap((r) => {
    if (r.kind !== "job" || r.firstPage === undefined) {
      return [];
    }
    const row = [r.ref, 0, "withdrawn", r.sourceId ?? null, r.firstPage];
    return [[...row, null, null, null, null, null, null, null]];
  }),
];

/**
 * Folds one page into the store: whole rows replace the ones with the same key, `removed` ones go. Idempotent. A turn
 * keeps when it was first `seen`: when the hearing could first have heard it. Returns the earliest instant the page
 * touched (a row's start before and after it), where its units begin; null when it carried nothing units are built from.
 */
const recordFeedPresses = (
  db: Database,
  presses: NonNullable<Page["presses"]> | undefined
): void => {
  for (const p of presses ?? []) {
    db.run(
      `insert into button_presses (id, source_id, pressed_at, ready_at, handled_at)
      values (?, ?, ?, ?, null) on conflict (id) do update set
      source_id = excluded.source_id, pressed_at = excluded.pressed_at,
      ready_at = coalesce(excluded.ready_at, button_presses.ready_at)`,
      [p.id, p.sourceId, p.pressedAt, p.readyAt]
    );
  }
};

const insertFeedTurns = (
  db: Database,
  page: Page,
  seen: string,
  starts: (string | undefined)[]
): void => {
  const stored = storedStartOf(db);
  const turn = db.prepare(
    `insert into turns (job_id, turn_index, conversation_id, start_at, person_id, person_name, is_owner, end_at, seen_at, speaker_basis, speaker_label, is_no_one)
    values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) on conflict (job_id, turn_index) do update set
    conversation_id = excluded.conversation_id, start_at = excluded.start_at, person_id = excluded.person_id,
    person_name = excluded.person_name, is_owner = excluded.is_owner, end_at = excluded.end_at,
    seen_at = coalesce(turns.seen_at, excluded.seen_at),
    speaker_basis = excluded.speaker_basis,
    speaker_label = excluded.speaker_label, is_no_one = excluded.is_no_one`
  );
  const isRefolding =
    db
      .query<{ refolding: number }, []>(
        "select refolding from feed_state where id = 1"
      )
      .get()?.refolding === 1;
  const priorSeen = db.query<{ seen_at: string }, [string, number]>(
    "select seen_at from refold_turn_seen where job_id = ? and turn_index = ?"
  );
  for (const t of page.turns) {
    starts.push(stored.turn(t.jobId, t.turnIndex), t.startAt);
    turn.run(
      t.jobId,
      t.turnIndex,
      t.conversationId,
      t.startAt,
      t.speaker.personId,
      t.speaker.personName,
      t.speaker.isOwner ? 1 : 0,
      t.endAt,
      isRefolding
        ? (priorSeen.get(t.jobId, t.turnIndex)?.seen_at ?? t.startAt)
        : seen,
      t.speaker.basis ?? null,
      t.speaker.label,
      t.speaker.isNoOne ? 1 : 0
    );
  }
};

const applyPageRows = (
  db: Database,
  page: Page,
  seen: string,
  starts: (string | undefined)[]
): void => {
  const stored = storedStartOf(db);
  const conversation = db.prepare(
    `insert or replace into conversations (id, start_at, end_at, kind, state, successor, closed)
    values (?, ?, ?, ?, ?, ?, ?)`
  );
  for (const j of jobRowsOf(page)) {
    db.run(
      `insert into transcription_jobs (id, ended_on_silence, state, source_id, first_page, last_page, capture_start, capture_end, wake_start_at, wake_end_at, wake_speech_end_at, wake_closed)
      values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      on conflict (id) do update set
      ended_on_silence = excluded.ended_on_silence, state = excluded.state, source_id = excluded.source_id,
      first_page = excluded.first_page, last_page = excluded.last_page, capture_start = excluded.capture_start,
      capture_end = excluded.capture_end,
      wake_start_at = coalesce(excluded.wake_start_at, transcription_jobs.wake_start_at),
      wake_end_at = coalesce(excluded.wake_end_at, transcription_jobs.wake_end_at),
      wake_speech_end_at = coalesce(excluded.wake_speech_end_at, transcription_jobs.wake_speech_end_at),
      wake_closed = coalesce(excluded.wake_closed, transcription_jobs.wake_closed)`,
      j
    );
  }
  for (const c of page.conversations) {
    starts.push(stored.conversation(c.id), c.startAt);
    conversation.run(
      c.id,
      c.startAt,
      c.endAt,
      c.kind,
      c.state,
      successor(c),
      c.closed === true ? 1 : 0
    );
  }
  insertFeedTurns(db, page, seen, starts);
  // Withdrawals (`kind: "job"` with `firstPage`) and live rows on this page take precedence over an ordinary
  // missing-job tombstone for the same ID.
  const keepJobs = new Set<string>([
    ...page.jobs.map((j) => j.id),
    ...page.removed.flatMap((r) =>
      r.kind === "job" && r.firstPage !== undefined ? [r.ref] : []
    ),
  ]);
  for (const r of page.removed) {
    starts.push(drop(db, r, keepJobs));
  }
  recordFeedPresses(db, page.presses);
  if (!page.more) {
    verifyReplay(db);
  }
};

export const apply = (
  store: Store,
  page: Page,
  seen = clock().toISOString()
): Date | null => {
  const db = dbOf(store);
  const starts: (string | undefined)[] = [];
  db.transaction((): void => {
    applyPageRows(db, page, seen, starts);
  })();
  // A removed row never stored built no unit: it touches nothing.
  const [earliest] = starts
    .filter((s): s is string => typeof s === "string" && s !== "")
    .sort();
  return typeof earliest === "string" ? new Date(earliest) : null;
};

// Identity and the local timestamp must both survive. A count can match after one turn replaces another.
const verifyReplay = (db: Database): void => {
  const missing = db
    .query(`select 1 from refold_turn_seen s
    left join turns t on t.job_id = s.job_id and t.turn_index = s.turn_index
    where t.seen_at is not s.seen_at limit 1`)
    .get();
  if (missing) {
    throw new Error(
      "Incomplete voice replay: retained turn timestamps are missing"
    );
  }
};

/**
 * Reads one page of the feed after the saved cursor (holding the request up to `wait` seconds for news), folds it into
 * the store and saves its cursor. `touched`: where the units it changed begin (`apply`); `more`: ask again now.
 */
export const poll = async (
  store: Store,
  wait: number
): Promise<{
  cursor: string;
  more: boolean;
  owner: { at: string; conversation: string; ref?: string }[];
  presses: StoredPress[];
  touched: Date | null;
}> => {
  const since = readCursor(store);
  const page = Page.parse(
    await call(`/changes?since=${since}&wait=${wait}`, {
      timeoutS: wait + WAIT_MARGIN_S,
    })
  );
  // Before the page is folded in. A turn the voice server re-sends is not news; one it only now marks as his (it identifies the
  // owner late) is. A new turn with no speaker at all may be his too (a low-confidence ask, apps/server/src/host/watcher/hear.ts).
  const stored = ownerRow(store);
  // A retained turn predates this replay even when its speaker is now known.
  const retained = dbOf(store).query(
    "select 1 from refold_turn_seen where job_id = ? and turn_index = ?"
  );
  // A marked turn reassigned to another speaker must re-hear so its stale mark is removed.
  const markedTurn = dbOf(store).query(
    "select 1 from marks where job_id = ? and turn_index = ?"
  );
  const owner = page.turns.filter((t) => {
    if (retained.get(t.jobId, t.turnIndex) !== null) {
      return false;
    }
    const row = stored.get(t.jobId, t.turnIndex);
    if (t.speaker.isOwner) {
      return row?.is_owner !== 1;
    }
    const isOther =
      t.speaker.personId !== null || t.speaker.personName !== null;
    if (isOther) {
      return row !== null && markedTurn.get(t.jobId, t.turnIndex) !== null;
    }
    return row === null;
  });
  const handledPress = dbOf(store).query<
    { handled_at: string | null },
    [string]
  >("select handled_at from button_presses where id = ?");
  const presses = (page.presses ?? []).filter(
    (p): p is typeof p & { readyAt: string } =>
      p.readyAt !== null &&
      typeof handledPress.get(p.id)?.handled_at !== "string"
  );
  const touched = apply(store, page);
  writeJson(store.cursor, { cursor: page.cursor, more: page.more });
  if (!page.more) {
    store.transaction(() => {
      dbOf(store).run("delete from refold_turn_seen");
      dbOf(store).run(
        "update feed_state set refolding = 0 where id = 1 and refolding = 1"
      );
    });
  }
  return {
    cursor: page.cursor,
    more: page.more && page.cursor !== since,
    /** The turns that just became the owner's (new, or re-sent as his) or are new and unattributed: which conversation, and when. */
    owner: owner.map((t) => ({
      at: t.startAt,
      conversation: t.conversationId,
      ...(t.speaker.isOwner
        ? { ref: turnRef(t.jobId, t.turnIndex, t.startAt) }
        : {}),
    })),
    /** Settled short button presses ready for immediate press-to-ask hearing. */
    presses,
    touched,
  };
};

export interface StoredPress {
  id: string;
  pressedAt: string;
  readyAt: string;
  sourceId: string;
}

/** Ready button presses not yet handled by the watcher (replayed on restart). */
export const unhandledPresses = (store: Store): StoredPress[] =>
  dbOf(store)
    .query<StoredPress, []>(
      `select id, source_id as sourceId, pressed_at as pressedAt, ready_at as readyAt
      from button_presses where ready_at is not null and handled_at is null
      order by pressed_at, id`
    )
    .all();

/** Marks a button press handled so restarts never re-process it (inserting the row if called directly without feed apply). */
export const markPressHandled = (
  store: Store,
  id: string,
  at = clock().toISOString(),
  press?: { pressedAt: string; sourceId: string }
): void => {
  if (press) {
    dbOf(store).run(
      `insert into button_presses (id, source_id, pressed_at, ready_at, handled_at)
      values (?1, ?2, ?3, ?4, ?4)
      on conflict (id) do update set handled_at = coalesce(button_presses.handled_at, excluded.handled_at)`,
      [id, press.sourceId, press.pressedAt, at]
    );
    return;
  }
  dbOf(store).run(
    "update button_presses set handled_at = coalesce(handled_at, ?) where id = ?",
    [at, id]
  );
};

/** The latest already-handled press instant on `sourceId` at or before `beforePressedAt`, excluding `excludeId`. */
export const previousHandledPressAt = (
  store: Store,
  sourceId: string,
  beforePressedAt: string,
  excludeId: string
): string | null =>
  dbOf(store)
    .query<{ at: string | null }, [string, string, string]>(
      `select max(pressed_at) as at from button_presses
      where source_id = ?1 and handled_at is not null and id != ?2 and pressed_at <= ?3`
    )
    .get(sourceId, excludeId, beforePressedAt)?.at ?? null;

/** Candidate press refs for a wake or continuation. The ledger decides which turns each actually covered. */
export const pressRefsBetween = (store: Store, from: string, to: string) =>
  dbOf(store)
    .query<{ id: string }, [string, string]>(
      "select id from button_presses where julianday(pressed_at) between julianday(?) and julianday(?)"
    )
    .all(from, to)
    .map(({ id }) => `press:${id}`);

/** The ref of each press made in the day before `at`, for an ask whose recording has not arrived; none with no store. */
export const pressRefsBefore = (at: string): string[] => {
  if (!existsSync(storeFiles().file)) {
    return [];
  }
  const store = readStore();
  try {
    return pressRefsBetween(
      store,
      new Date(Date.parse(at) - DAY).toISOString(),
      at
    );
  } finally {
    store.close();
  }
};

/** The turns first seen in the `seconds` before the newest one: what a restarted watcher hears again (apps/server/src/host/watcher/watch.ts). */
export const lastSeen = (
  store: Store,
  seconds: number
): { at: string; conversation: string }[] =>
  dbOf(store)
    .query<{ at: string; conversation: string }, [string]>(
      `select start_at as at, conversation_id as conversation from turns
      where seen_at >= strftime('%Y-%m-%dT%H:%M:%fZ', (select max(seen_at) from turns), ?)`
    )
    .all(`-${seconds} seconds`);
