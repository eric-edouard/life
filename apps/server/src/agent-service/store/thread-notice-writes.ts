import type { Database } from "bun:sqlite";

import { runWrite, writing } from "./agent-service-writes";

// Store write transitions for non-ask `thread_entry` inserts: late agent replies, system notices,
// first messages, `told_now`, Peer Link entries, voice exchanges, unchecked reminders, and host updates.
// Store functions never open their own `db.transaction(...)` except where multi-statement atomicity is required.

/** Inserts an agent late-reply `thread_entry` following `follows` while not deleted. Returns its id or null. */
export function insertLateReplyEntry(
  db: Database,
  e: {
    answer: string;
    assignmentId: string | null;
    at: string;
    follows: number;
    kind?: string | null;
    refs: readonly string[];
  }
) {
  const r = runWrite(
    db,
    "insert into thread_entry (asked_at, answer, refs, answered_at, follows, kind, turn_id) select ?1, ?2, ?3, ?1, id, ?6, (select id from turn where assignment_id = ?5 and ended_at is null) from thread_entry where id = ?4 and deleted_at is null",
    [
      e.at,
      e.answer,
      JSON.stringify(e.refs),
      e.follows,
      e.assignmentId,
      e.kind ?? null,
    ]
  );
  return r.changes > 0 ? Number(r.lastInsertRowid) : null;
}

/** Inserts a `thread_entry` of Life's own that answers no words of his (`words` and `follows` null), on a message and its matter (`noticesOf`) or on none. Returns its id. */
export const insertNoticeEntry = (
  db: Database,
  e: {
    answer: string;
    at: string;
    refs: readonly string[];
  }
) =>
  Number(
    runWrite(
      db,
      "insert into thread_entry (asked_at, answer, refs, answered_at) values (?1, ?2, ?3, ?1)",
      [e.at, e.answer, JSON.stringify(e.refs)]
    ).lastInsertRowid
  );

/** Inserts Life's first message as the thread entry it is (`kind`; `words` and `follows` null), on the records it names. */
export const insertFirstMessageEntry = (
  db: Database,
  e: { answer: string; at: string; refs: readonly string[] }
) =>
  runWrite(
    db,
    "insert into thread_entry (asked_at, answer, refs, answered_at, kind) values (?1, ?2, ?3, ?1, 'first_message')",
    [e.at, e.answer, JSON.stringify(e.refs)]
  );

/**
 * Inserts what Life tells him now as a thread entry (`kind` `told_now`; `words` and `follows` null). `key` names each
 * record at the state it was told (`told:<ref>:<digest>+…`), so none is told twice at one state. Returns the entry's id.
 */
export const insertToldNowEntry = (
  db: Database,
  e: { answer: string; at: string; key: string; refs: readonly string[] }
) =>
  Number(
    runWrite(
      db,
      "insert into thread_entry (ask_key, asked_at, answer, refs, answered_at, kind) values (?1, ?2, ?3, ?4, ?2, 'told_now')",
      [e.key, e.at, e.answer, JSON.stringify(e.refs)]
    ).lastInsertRowid
  );

/** Structured metadata for a `peer_direct` thread entry so clients render without parsing untrusted prose. */
export interface PeerDirectMeta {
  asked?: string;
  peerId: string;
  peerName: string;
  replied: string;
}

/**
 * Inserts a Peer Link thread entry (`kind` `peer_direct` | `peer_reply` | `peer_send_failed`; never `told_now`, so
 * untrusted peer text never leaks into `life-first-message.v6`'s `told` input). Returns the entry's id.
 */
export function insertPeerEntry(
  db: Database,
  e: {
    answer: string;
    at: string;
    key: string;
    kind: "peer_direct" | "peer_reply" | "peer_send_failed";
    peerDirect?: PeerDirectMeta;
    refs: readonly string[];
  }
) {
  return writing(db, () => {
    const id = Number(
      runWrite(
        db,
        "insert into thread_entry (ask_key, asked_at, answer, refs, answered_at, kind) values (?1, ?2, ?3, ?4, ?2, ?5)",
        [e.key, e.at, e.answer, JSON.stringify(e.refs), e.kind]
      ).lastInsertRowid
    );
    if (e.peerDirect !== undefined) {
      runWrite(
        db,
        "insert or replace into cursor (name, value) values (?, ?)",
        [`peer_direct:${id}`, JSON.stringify(e.peerDirect)]
      );
    }
    return id;
  });
}

/**
 * Inserts what a voice answered him without asking Life (`kind` `voice_exchange`): `words` stays null, so no reader takes
 * what he said for an ask, a consent or a quote; it is kept beside, as data. Once a `key`. What the voice said is a
 * provider's text: its code fences go, so none of Life's own blocks (a question, a page) can come from it.
 */
export function insertVoiceExchangeEntry(
  db: Database,
  e: { at: string; heard: string; key: string; said: string }
) {
  const said = e.said.replaceAll(/[`~]{3,}/g, "").trim();
  if (said === "") return;
  writing(db, () => {
    const added = runWrite(
      db,
      "insert or ignore into thread_entry (ask_key, asked_at, answer, answered_at, kind) values (?1, ?2, ?3, ?2, 'voice_exchange')",
      [e.key, e.at, said]
    );
    if (added.changes > 0) {
      runWrite(
        db,
        "insert or replace into cursor (name, value) values (?, ?)",
        [`voice_exchange:${added.lastInsertRowid}`, e.heard]
      );
    }
  });
}

/** Inserts the one line that Life can't judge reminder `e.reminder` now (`tellUnchecked`): once a `key`. */
export const insertReminderUncheckedEntry = (
  db: Database,
  e: { answer: string; at: string; key: string; reminder: string }
) =>
  runWrite(
    db,
    "insert or ignore into thread_entry (ask_key, asked_at, answer, refs, answered_at) values (?1, ?2, ?3, ?4, ?2)",
    [e.key, e.at, e.answer, JSON.stringify([e.reminder])]
  );

/** Inserts one main-thread notice for a computer update (`host_update:<target>`): once per target version, no push. */
export const insertHostUpdateNoticeEntry = (
  db: Database,
  e: { answer: string; at: string; key: string }
) =>
  runWrite(
    db,
    "insert or ignore into thread_entry (ask_key, asked_at, answer, refs, answered_at) values (?1, ?2, ?3, '[]', ?2)",
    [e.key, e.at, e.answer]
  ).changes > 0;

/** Inserts one main-thread message for a completed computer update (`host_updated:<from>><to>`): once per transition. */
export function insertHostUpdatedEntry(
  db: Database,
  e: { answer: string; at: string; key: string; refs?: readonly string[] }
): number | null {
  const r = runWrite(
    db,
    "insert or ignore into thread_entry (ask_key, asked_at, answer, refs, answered_at, kind) values (?1, ?2, ?3, ?4, ?2, 'host_updated')",
    [e.key, e.at, e.answer, JSON.stringify(e.refs ?? [])]
  );
  return r.changes > 0 ? Number(r.lastInsertRowid) : null;
}
