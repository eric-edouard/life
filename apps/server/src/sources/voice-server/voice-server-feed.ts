import type { Database } from "bun:sqlite";
import { writeFileSync } from "node:fs";
import { z } from "zod";
import { clock, HOUR } from "../../core/clock";
import { readJson } from "../../core/files";
import type { Descriptor } from "../shared/contract";
import { call, voiceServerMissing } from "./voice-server-call";
import type { Store } from "./voice-store";
import { parseTurnRef } from "./voice-turns";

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
    })
  ),
  more: z.boolean(),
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
          isOwner: z.boolean().default(false),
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

function readCursor(store: Store) {
  const cursor = readJson<{ cursor?: string }>(store.cursor)?.cursor;
  return cursor && DIGITS.test(cursor) ? cursor : "0";
}

/** A stored turn's owner flag, by recording and turn. */
const ownerRow = (store: Store) =>
  store.db.query<{ is_owner: number }, [string, number]>(
    "select is_owner from turns where job_id = ? and turn_index = ?"
  );

/** Whether the voice server credits this turn (a turn ref) to the owner now, as the feed last sent it. */
export const ownerSpoke = (store: Store, ref: string) => {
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
  return at;
};

/** Deletes what the feed says went: a conversation or a turn (`<job>:<turn>`). Returns its stored start. */
function drop(db: Database, r: Page["removed"][number]) {
  if (r.kind === "conversation") {
    const at = storedStartOf(db).conversation(r.ref);
    db.run("delete from conversations where id = ?", [r.ref]);
    return at;
  }
  return r.kind === "turn" ? dropTurn(db, r.ref) : undefined;
}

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
  ]),
  ...page.removed.flatMap((r) => {
    if (r.kind !== "job" || r.firstPage === undefined) {
      return [];
    }
    const row = [r.ref, 0, "withdrawn", r.sourceId ?? null, r.firstPage];
    return [[...row, null, null, null]];
  }),
];

/**
 * Folds one page into the store: whole rows replace the ones with the same key, `removed` ones go. Idempotent. A turn
 * keeps when it was first `seen`: when the hearing could first have heard it. Returns the earliest instant the page
 * touched (a row's start before and after it), where its units begin; null when it carried nothing units are built from.
 */
export function apply(store: Store, page: Page, seen = clock().toISOString()) {
  const { db } = store;
  const stored = storedStartOf(db);
  const starts: (string | undefined)[] = [];
  const conversation = db.prepare(
    `insert or replace into conversations (id, start_at, end_at, kind, state, successor, closed)
    values (?, ?, ?, ?, ?, ?, ?)`
  );
  const turn = db.prepare(
    `insert into turns (job_id, turn_index, conversation_id, start_at, person_id, person_name, is_owner, end_at, seen_at)
    values (?, ?, ?, ?, ?, ?, ?, ?, ?) on conflict (job_id, turn_index) do update set
    conversation_id = excluded.conversation_id, start_at = excluded.start_at, person_id = excluded.person_id,
    person_name = excluded.person_name, is_owner = excluded.is_owner, end_at = excluded.end_at,
    seen_at = coalesce(turns.seen_at, excluded.seen_at)`
  );
  db.transaction(() => {
    const refolding = db
      .query<{ refolding: number }, []>(
        "select refolding from feed_state where id = 1"
      )
      .get()?.refolding;
    const priorSeen = db.query<{ seen_at: string }, [string, number]>(
      "select seen_at from refold_turn_seen where job_id = ? and turn_index = ?"
    );
    for (const j of jobRowsOf(page)) {
      db.run(
        "insert or replace into transcription_jobs (id, ended_on_silence, state, source_id, first_page, last_page, capture_start, capture_end) values (?, ?, ?, ?, ?, ?, ?, ?)",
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
        c.closed ? 1 : 0
      );
    }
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
        refolding
          ? (priorSeen.get(t.jobId, t.turnIndex)?.seen_at ?? t.startAt)
          : seen
      );
    }
    for (const r of page.removed) {
      starts.push(drop(db, r));
    }
  })();
  // A removed row never stored built no unit: it touches nothing.
  const [earliest] = starts.filter((s): s is string => !!s).sort();
  return earliest ? new Date(earliest) : null;
}

/**
 * Reads one page of the feed after the saved cursor (holding the request up to `wait` seconds for news), folds it into
 * the store and saves its cursor. `touched`: where the units it changed begin (`apply`); `more`: ask again now.
 */
export async function poll(store: Store, wait: number) {
  const since = readCursor(store);
  const page = Page.parse(
    await call(`/changes?since=${since}&wait=${wait}`, {
      timeoutS: wait + WAIT_MARGIN_S,
    })
  );
  // Before the page is folded in. A turn the voice server re-sends is not news; one it only now marks as his (it identifies the
  // owner late) is. A new turn with no speaker at all may be his too (a low-confidence ask, apps/server/src/host/watcher/hear.ts).
  const stored = ownerRow(store);
  const owner = page.turns.filter((t) => {
    const row = stored.get(t.jobId, t.turnIndex);
    return t.speaker.isOwner
      ? !row?.is_owner
      : !(row || t.speaker.personId || t.speaker.personName);
  });
  const touched = apply(store, page);
  writeFileSync(store.cursor, `${JSON.stringify({ cursor: page.cursor })}\n`);
  if (!page.more) {
    store.db.transaction(() => {
      store.db.run("delete from refold_turn_seen");
      store.db.run(
        "update feed_state set refolding = 0 where id = 1 and refolding = 1"
      );
    })();
  }
  return {
    cursor: page.cursor,
    more: page.more && page.cursor !== since,
    /** The turns that just became the owner's (new, or re-sent as his) or are new and unattributed: which conversation, and when. */
    owner: owner.map((t) => ({
      at: t.startAt,
      conversation: t.conversationId,
    })),
    touched,
  };
}

/** The turns first seen in the `seconds` before the newest one: what a restarted watcher hears again (apps/server/src/host/watcher/watch.ts). */
export const lastSeen = (store: Store, seconds: number) =>
  store.db
    .query<{ at: string; conversation: string }, [string]>(
      `select start_at as at, conversation_id as conversation from turns
      where seen_at >= strftime('%Y-%m-%dT%H:%M:%fZ', (select max(seen_at) from turns), ?)`
    )
    .all(`-${seconds} seconds`);

// The Pendant: expected to hear him between 08:00 and 01:00 only (`waking`, integration-health.ts).
export const voiceSource: Descriptor = {
  capturesOnItsOwn: true,
  integration: {
    privacy:
      "What the pendant hears goes to this computer through your phone; speech is turned into text here (a language outside the local set goes to ElevenLabs), then the text to the AI you chose.",
    requirements: [
      { kind: "device", what: "phone" },
      { kind: "device", what: "pendant" },
    ],
    value: {
      answer: "Sam said he'd send the quote by Friday.",
      ask: "What did Sam and I agree on yesterday?",
    },
  },
  kind: "voice",
  label: "Pendant",
  missing: voiceServerMissing,
  name: "voice",
  silentAfter: 6 * HOUR,
};
