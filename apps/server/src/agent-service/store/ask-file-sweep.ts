import type { Database } from "bun:sqlite";
import { existsSync, readdirSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";

import { clock, DAY } from "../../core/clock";
import { readFileStamp } from "../../core/file-stamp";
import { ASK_FILES_DIR } from "../../memory/asks/needs";
import {
  deletionsNow,
  readCorrections,
} from "../../memory/corrections/corrections";
import { OWNER_REQUESTS } from "../../memory/owner-requests/submitted-request-events";
import {
  isHiddenByDeletion,
  readAll,
} from "../../memory/owner-requests/submitted-request-state";
import { CORRECTIONS } from "../../memory/store/memory-paths";

/** How long bytes no ask holds are kept: his phone uploads while he writes, then asks. */
const UNCLAIMED_FOR = DAY;

const HEX = /^[0-9a-f]{64}$/;

/** Per store, what its last sweep saw (deletions, kept-file ownership cursors, the folder's last change, and request/correction stamps while any card holds reviewFiles or kept-file owners exist) and when bytes it kept unclaimed come due. */
const lastSweeps = new WeakMap<
  Database,
  { dueAt: number; requestSeen: string; seen: string; watchRequests: boolean }
>();

/** Whether any `kept-file:` ownership cursor exists in `db` (0 file stats; PK range seek). */
const hasKeptFileOwners = (db: Database) =>
  db
    .query<{ one: number }, []>(
      "select 1 as one from cursor where name >= 'kept-file:' and name < 'kept-file;' limit 1"
    )
    .get() !== null;

/** What a sweep can act on without reading files: deleted thread entries, kept-file ownership cursors, and folder changes. */
function sweepSeenOf(db: Database, hasKept = hasKeptFileOwners(db)) {
  const d = db
    .query<{ last: string | null; n: number }, []>(
      "select count(*) as n, max(deleted_at) as last from thread_entry where deleted_at is not null"
    )
    .get();
  return `${d?.n} ${d?.last} ${hasKept ? 1 : 0} ${statSync(ASK_FILES_DIR).mtimeMs}`;
}

/** Request/correction file stamps, checked while the last sweep saw active cards holding `reviewFiles` or `kept-file:` ownership cursors. */
const requestSeenOf = () =>
  `${JSON.stringify(readFileStamp(OWNER_REQUESTS))} ${JSON.stringify(readFileStamp(CORRECTIONS))}`;

/** Kept file ids held by live owner requests, plus deletion timestamps for files whose cards were deleted. */
function reviewFilesStateOfRequests(): {
  deletedAt: Map<string, number>;
  held: Set<string>;
} {
  const gone = deletionsNow().refs;
  const deletions = readCorrections().filter((c) => c.kind === "deleted");
  const held = new Set<string>();
  const deletedAt = new Map<string, number>();
  for (const card of readAll().values()) {
    if (card.reviewFiles === undefined || card.reviewFiles.length === 0) {
      continue;
    }
    if (isHiddenByDeletion(gone, card)) {
      const at = Math.max(
        Date.parse(card.at),
        ...deletions
          .filter(
            (c) =>
              c.refs.includes(card.id) ||
              (card.matter !== undefined && c.refs.includes(card.matter)) ||
              (card.subject !== undefined && c.refs.includes(card.subject))
          )
          .map((c) => Date.parse(c.at))
      );
      for (const f of card.reviewFiles) {
        deletedAt.set(f.id, Math.max(deletedAt.get(f.id) ?? 0, at));
      }
      continue;
    }
    if (card.withdrawn !== undefined) {
      continue;
    }
    for (const f of card.reviewFiles) {
      held.add(f.id);
    }
  }
  return { deletedAt, held };
}

/**
 * Pictures a work result names: on a card, or on the assignment it reports to. A result already delivered keeps its
 * words, so it holds only a picture no deleted entry names (`isDeleted`): the reply that showed it may be gone.
 */
const waitingPicturesOf = (db: Database, isDeleted: (id: string) => boolean) =>
  new Set(
    db
      .query<{ deliveredAt: string | null; value: string }, []>(
        "select value, json_extract(value, '$.deliveredAt') as deliveredAt from cursor where name >= 'work:' and name < 'work;' and value like '%file:file_%'"
      )
      .all()
      .flatMap(({ deliveredAt, value }) => {
        const ids = value.match(/file_[0-9a-f]{64}/g) ?? [];
        return deliveredAt === null ? ids : ids.filter((id) => !isDeleted(id));
      })
  );

/**
 * Removes the bytes no live entry and no waiting result holds: once his deletion blanked every entry that held them (unless uploaded again
 * since), or a day after their last upload; and a torn upload's part. Reads nothing more when no entry was deleted, no
 * upload came and no kept bytes came due since its last sweep.
 */
export function sweepAskFiles(db: Database) {
  if (!existsSync(ASK_FILES_DIR)) {
    return 0;
  }
  const now = clock().getTime();
  const last = lastSweeps.get(db);
  if (
    last &&
    now < last.dueAt &&
    last.seen === sweepSeenOf(db) &&
    (!last.watchRequests || last.requestSeen === requestSeenOf())
  ) {
    return 0;
  }
  // His files by their rows, made pictures by the `file:<id>` an answer's `refs` keep (never blanked).
  const rows = db
    .query<{ deletedAt: string | null; id: string; isLive: number }, []>(
      "select id, max(isLive) as isLive, max(deletedAt) as deletedAt from (select f.file_id as id, e.deleted_at is null as isLive, e.deleted_at as deletedAt from thread_entry_file f join thread_entry e on e.id = f.entry_id union all select substr(r.value, 6), e.deleted_at is null, e.deleted_at from thread_entry e, json_each(e.refs) r where r.value glob 'file:file_*') group by id"
    )
    .all();
  const held = new Map(rows.map((r) => [r.id, r]));
  const waiting = waitingPicturesOf(
    db,
    (id) => typeof held.get(id)?.deletedAt === "string"
  );
  const requestFiles = reviewFilesStateOfRequests();
  const before = now - UNCLAIMED_FOR;
  let removed = 0;
  let dueAt = Number.POSITIVE_INFINITY;
  for (const name of readdirSync(ASK_FILES_DIR)) {
    const path = join(ASK_FILES_DIR, name);
    const id = `file_${name}`;
    const h = HEX.test(name) ? held.get(id) : undefined;
    const uploadedAt = statSync(path, { throwIfNoEntry: false })?.mtimeMs;
    // Gone while it looked: an upload's part, kept or refused since.
    if (uploadedAt === undefined) {
      continue;
    }
    if (h?.isLive === 1 || waiting.has(id) || requestFiles.held.has(id)) {
      // A turn that fails lets go with no deletion and no upload: look again in a day.
      dueAt = Math.min(dueAt, now + UNCLAIMED_FOR);
      continue;
    }
    const deletedMs = Math.max(
      Date.parse(h?.deletedAt ?? "") || 0,
      requestFiles.deletedAt.get(id) ?? 0
    );
    if (uploadedAt < before || uploadedAt <= deletedMs) {
      rmSync(path, { force: true });
      removed += 1;
    } else {
      dueAt = Math.min(dueAt, uploadedAt + UNCLAIMED_FOR);
    }
  }
  const hasKept = hasKeptFileOwners(db);
  const watchRequests = requestFiles.held.size > 0 || hasKept;
  lastSweeps.set(db, {
    dueAt,
    requestSeen: watchRequests ? requestSeenOf() : "",
    seen: sweepSeenOf(db, hasKept),
    watchRequests,
  });
  return removed;
}
