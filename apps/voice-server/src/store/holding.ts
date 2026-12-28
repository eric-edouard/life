// The holding store: recordings the owner's choice doesn't let into the archive yet (docs/plans/2026-12-28-recording-privacy.md).
// Its own database (`holding.sqlite`) and folder (`holding/`) beside the archive and outside AUDIO_DIR, so no export,
// backup or reader of the archive ever has them. Made by the first recording that needs it. The archive's `held_pages` says
// for good which pages came here. Two databases can't share a transaction, so the order is the guard: audio, its row
// here, then the ledger when it comes in; the ledger, then audio and row when it goes. `recoverHolding` finishes either.
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readdirSync } from "node:fs";
import { join, relative, sep } from "node:path";

import { clock } from "@life/server/src/core/clock";
import type { Db } from "@voice/db";
import { heldPages } from "@voice/db/schema";
import { and, eq, inArray, isNull } from "drizzle-orm";

import { captureRange } from "../shared/index";
import { storeAudio } from "./audio-store";
import { logChange } from "./change-log";
import { reportError } from "./error-reporting";
import { conversationsOver } from "./grouping";
import { heldAlready } from "./held-pages";
import {
  deleteHeldRaw,
  forgetLostRawPages,
  heldRawKeys,
} from "./held-raw-pages";
import type { HeldRecording } from "./held-recordings";
import {
  archiveIdOf,
  audioOf,
  besideArchive,
  fileOf,
  folderOf,
  heldFor,
  heldRecordings,
  heldSince,
  keyOf,
  makeHolding,
  withHolding,
} from "./held-recordings";
import type { BlockIdentity } from "./jobs";
import { holderOf, withdrawRows } from "./jobs";
import { everKeptOnlySomeVoices } from "./recording-choices";

type Outcome = "deleted" | "released";

// The store of another archive (one was put back or moved in) becomes this one's, empty, at once: a start that stops here
// goes on next time, and its files go as any no row names.
const emptyHolding = (db: Db) =>
  withHolding(db, (client) =>
    client.transaction(() => {
      client.run("delete from recordings");
      client.run("delete from blocks");
      client.run(`pragma application_id = ${archiveIdOf(db)}`);
    })()
  );

// Takes a recording in, or says what holds its pages. Answered only once all three are written.
export async function hold(
  db: Db,
  { audioSha256, map, pages, sourceId }: BlockIdentity,
  bytes: Uint8Array
) {
  const id = randomUUID();
  makeHolding(db);
  if (!(await storeAudio(audioOf(db), keyOf(id), bytes))) {
    return "unavailable" as const;
  }
  withHolding(db, (client) =>
    client
      .query("insert into recordings values (?, ?, ?, ?, ?, null)")
      .run(
        id,
        sourceId,
        JSON.stringify(pages),
        JSON.stringify(map),
        audioSha256
      )
  );
  // The same upload may have come twice at once: the first in the ledger is the one kept.
  const known = db.transaction((tx) => {
    const holder =
      heldAlready(tx, { pages, sourceId }) ??
      (holderOf(tx, { audioSha256, pages, sourceId })
        ? ("held" as const)
        : null);
    if (holder === null) {
      tx.insert(heldPages).values({ id, pages, sourceId }).run();
      logConversationsOf(tx, [{ map, sourceId }]);
    }
    return holder;
  });
  if (known !== null) {
    await erase(db, [id]);
    return known;
  }
  return { id, jobId: null, pages };
}

// Its block goes with it: what it sounded like was heard from all its recordings together. Any left are blocked again. One
// whose file can't be deleted now (Windows, while another program reads it) keeps its row, for `eraseSettled`.
async function erase(db: Db, ids: string[]) {
  const kept = new Set<string>();
  for (const id of ids) {
    await audioOf(db)
      .delete(keyOf(id))
      .catch((error: unknown) => {
        kept.add(id);
        reportError(db, "held recording delete", error);
      });
  }
  withHolding(db, (client) =>
    client.transaction(() => {
      client
        .query(
          `delete from blocks where id in (select block_id from recordings
            where id in (select value from json_each(?)))`
        )
        .run(JSON.stringify(ids));
      client
        .query(
          "delete from recordings where id in (select value from json_each(?))"
        )
        .run(JSON.stringify(ids.filter((id) => !kept.has(id))));
      client.run(
        "update recordings set block_id = null where block_id not in (select id from blocks)"
      );
    })()
  );
}

/** Deletes again what the ledger no longer waits for: a deletion that failed. */
export async function eraseSettled(db: Db) {
  const since = heldSince(db);
  const over = heldRecordings(db).filter(({ id }) => !since.has(id));
  if (over.length > 0) {
    await erase(
      db,
      over.map(({ id }) => id)
    );
  }
}

// Where their conversations stand is read again (conversation-state.ts).
const logConversationsOf = (
  tx: Db,
  recordings: Pick<HeldRecording, "map" | "sourceId">[]
) => {
  const ids = recordings.flatMap(({ map, sourceId }) => {
    const range = captureRange(map);
    return range ? conversationsOver(tx, sourceId, range) : [];
  });
  logChange(tx, "conversation", [...new Set(ids)]);
};

// The ledger first, all of them at once, then the audio: cut off between the two, they read as settled and
// `recoverHolding` ends it.
export async function settleHeld(db: Db, ids: string[], outcome: Outcome) {
  const recordings = heldRecordings(db).filter((r) => ids.includes(r.id));
  db.transaction((tx) => {
    tx.update(heldPages)
      .set({ outcome, settledAt: clock() })
      .where(and(inArray(heldPages.id, ids), isNull(heldPages.settledAt)))
      .run();
    logConversationsOf(tx, recordings);
  });
  await erase(db, ids);
}

// The ledger lets a recording's pages go, so whoever still has them sends them again.
const loseHeld = (
  db: Db,
  { id, pages, sourceId }: Pick<HeldRecording, "id" | "pages" | "sourceId">
) =>
  withdrawRows(db, audioOf(db), (tx) => {
    const lost = tx
      .update(heldPages)
      .set({ outcome: "lost", settledAt: clock() })
      .where(and(eq(heldPages.id, id), isNull(heldPages.settledAt)))
      .returning({ id: heldPages.id })
      .all();
    return lost.length > 0
      ? { ids: [id], key: null, pages, sourceId }
      : undefined;
  });

/** A recording that must not be heard as it is (a quiet range came over it): its pages may come again without the range. */
export async function withdrawHeld(db: Db, recording: HeldRecording) {
  await loseHeld(db, recording);
  await erase(db, [recording.id]);
}

// At start, before any upload: a recording the ledger settled or never named goes, and so does audio no row names. One the ledger still
// waits for with nothing behind it is lost, and its phone is asked for the pages again.
export async function recoverHolding(db: Db) {
  // A folder of that name without the store's file is not Life's.
  if (!(existsSync(fileOf(db)) || everKeptOnlySomeVoices())) {
    return;
  }
  if (existsSync(fileOf(db)) && withHolding(db, heldFor) !== archiveIdOf(db)) {
    emptyHolding(db);
  }
  const waiting = db
    .select()
    .from(heldPages)
    .where(isNull(heldPages.settledAt))
    .all();
  const rawKeys = heldRawKeys(db);
  if (
    !(
      existsSync(fileOf(db)) ||
      existsSync(folderOf(db)) ||
      waiting.length > 0 ||
      rawKeys.length > 0
    )
  ) {
    return;
  }
  mkdirSync(folderOf(db), { recursive: true });
  const files = new Set(
    readdirSync(folderOf(db), { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) =>
        relative(besideArchive(db, ""), join(entry.parentPath, entry.name))
          .split(sep)
          .join("/")
      )
  );
  forgetLostRawPages(
    db,
    rawKeys.filter((key) => !files.has(key))
  );
  const rows = new Set(heldRecordings(db).map(({ id }) => id));
  const kept = new Set(
    waiting.flatMap(({ id }) =>
      rows.has(id) && files.has(keyOf(id)) ? [id] : []
    )
  );
  for (const row of waiting.filter(({ id }) => !kept.has(id))) {
    await loseHeld(db, row);
  }
  await erase(
    db,
    [...rows].filter((id) => !kept.has(id))
  );
  const named = new Set([...[...kept].map(keyOf), ...rawKeys]);
  for (const file of files) {
    if (!named.has(file)) {
      // One another program reads (Windows) is no reason not to start.
      await deleteHeldRaw(db, audioOf(db), file);
    }
  }
}
