import { join } from "node:path";
import { z } from "zod";
import { readJson, writeJson } from "../core/files";
import { type FileCursor, readFolderSince, readLogSince } from "../core/jsonl";
import { LIFE_STATE_DIR } from "../core/paths";
import { readStoreStamp } from "../core/sqlite";
import { peopleStampOf } from "../memory/people/people-stamp";
import { CORRECTIONS, READ_REPLIES } from "../memory/store/memory-paths";
import { localDate } from "../memory/time/zone-store";
import { readySources } from "../memory/units/sources";
import type { SourceEvent } from "../records/source";
import { archiveDb } from "../sources/archived";
import type { ChangeCursor } from "../wire/chat-message";

// Durable rebuildable cursor state for `personal/histories.ts` (`LIFE_STATE_DIR/memory/addon-cursors.json`):
// stores ONLY ids, offsets, source cursors, stamps, and opaque hashes — never summaries or text of his writing.
// Messaging sources advance through `MessagingReads.changed(from)` (skipping `changed` when `changeStores` stamp is
// unchanged); mail sources track their archive store stamps (`archiveDb(name)` + `holding().count`); `read-replies/`
// and `corrections.jsonl` advance via `readFolderSince` / `readLogSince`.

export const ADDON_CURSORS = join(
  LIFE_STATE_DIR,
  "memory",
  "addon-cursors.json"
);

const CURSOR_VERSION = 1;

const FileCursorShape = z.object({
  birthtimeMs: z.number(),
  ino: z.number(),
  mtimeMs: z.number(),
  offset: z.number(),
  size: z.number(),
  tailDigest: z.string(),
});

const AddonCursorState = z.object({
  closedMonth: z.string(),
  correctionsCursor: FileCursorShape.optional(),
  from: z.string(),
  mailStamps: z.record(z.string(), z.string()),
  messagingCursors: z.record(
    z.string(),
    z.object({
      cursor: z.record(z.string(), z.number()),
      storeStamp: z.string(),
    })
  ),
  monthIndex: z.record(
    z.string(),
    z.record(z.string(), z.object({ digest: z.string(), inputs: z.string() }))
  ),
  pagedRefs: z.array(z.string()),
  pendingMonths: z.array(z.string()),
  peopleStamp: z.string(),
  readRepliesCursors: z.record(z.string(), FileCursorShape),
  schemaVersion: z.literal(CURSOR_VERSION),
});
export type AddonCursorState = z.infer<typeof AddonCursorState>;

export function readAddonCursors(
  path = ADDON_CURSORS
): AddonCursorState | null {
  const parsed = AddonCursorState.safeParse(readJson(path));
  return parsed.success ? parsed.data : null;
}

export function writeAddonCursors(
  state: AddonCursorState,
  path = ADDON_CURSORS
) {
  writeJson(path, state);
}

type ReadySource = ReturnType<typeof readySources>[number];

function scanMessagingSource(
  s: ReadySource,
  old: { cursor: ChangeCursor; storeStamp: string } | undefined,
  dirtyChats: Set<string>
): { changed: boolean; entry?: { cursor: ChangeCursor; storeStamp: string } } {
  const { messaging } = s;
  if (!messaging) {
    return { changed: false };
  }
  const storeStamp = messaging.changeStores
    ? messaging.changeStores.map(readStoreStamp).join("|")
    : "";
  if (old && storeStamp !== "" && storeStamp === old.storeStamp) {
    return { changed: false, entry: old };
  }
  try {
    if (!old) {
      return {
        changed: true,
        entry: { cursor: messaging.end(), storeStamp },
      };
    }
    const delta = messaging.changed(old.cursor);
    for (const c of delta.chats) {
      dirtyChats.add(`${s.name}:${c}`);
    }
    for (const m of delta.messages) {
      dirtyChats.add(`${s.name}:${m.chat}`);
    }
    return {
      changed: delta.chats.length > 0 || delta.messages.length > 0,
      entry: { cursor: delta.to, storeStamp },
    };
  } catch {
    return { changed: true };
  }
}

function scanReadReplies(prev: AddonCursorState | null) {
  const prevCursors = new Map<string, FileCursor>(
    Object.entries(prev?.readRepliesCursors ?? {})
  );
  const scan = readFolderSince(READ_REPLIES, prevCursors, z.unknown());
  const nextCursors: Record<string, FileCursor> = {
    ...(prev?.readRepliesCursors ?? {}),
  };
  for (const name of scan.removed) {
    delete nextCursors[name];
  }
  for (const file of scan.changed) {
    nextCursors[file.name] = file.cursor;
  }
  return {
    changed: scan.changed.length > 0 || scan.removed.length > 0,
    cursors: nextCursors,
  };
}

/**
 * Probes live source & log cursors for histories:
 * - Messaging sources: `MessagingReads.changed(from)` (or `end()` on cold start), skipped when `changeStores` stamp didn't move.
 * - Mail sources (`mail`, `gmail`): archive SQLite store stamp (`readStoreStamp(archiveDb(name))`) + `holding().count`.
 * - Conversation summaries: `readFolderSince` on `memory/read-replies/`.
 * - Corrections/deletions: `readLogSince` on `memory/corrections.jsonl`.
 */
export function scanAddonSourceCursors(prev: AddonCursorState | null) {
  const messagingCursors: Record<
    string,
    { cursor: ChangeCursor; storeStamp: string }
  > = {};
  const mailStamps: Record<string, string> = {};
  const dirtyChats = new Set<string>();
  let sourcesChanged = prev === null;

  for (const s of readySources()) {
    if (s.messaging) {
      const res = scanMessagingSource(
        s,
        prev?.messagingCursors[s.name],
        dirtyChats
      );
      if (res.entry) {
        messagingCursors[s.name] = res.entry;
      }
      sourcesChanged = sourcesChanged || res.changed;
      continue;
    }
    if (s.kind === "mail") {
      const h = s.holding?.();
      const stamp = `${readStoreStamp(archiveDb(s.name))}|${h?.count ?? 0}|${h?.earliest ?? ""}`;
      mailStamps[s.name] = stamp;
      sourcesChanged = sourcesChanged || prev?.mailStamps[s.name] !== stamp;
    }
  }

  const replies = scanReadReplies(prev);
  const corrScan = readLogSince(
    CORRECTIONS,
    prev?.correctionsCursor,
    z.unknown()
  );

  return {
    correctionsChanged: corrScan.reset || corrScan.rows.length > 0,
    correctionsCursor: corrScan.cursor,
    dirtyChats,
    mailStamps,
    messagingCursors,
    peopleStamp: peopleStampOf(),
    readRepliesCursors: replies.cursors,
    repliesChanged: replies.changed,
    sourcesChanged,
  };
}

const prevMonthOf = (ym: string) => {
  const [y, m] = ym.split("-").map(Number);
  if (!(y && m)) {
    return "";
  }
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, "0")}`;
};

const eventTokenOf = (e: SourceEvent) =>
  `m|${e.source}|${e.id}|${e.at}|${e.fromMe ? 1 : 0}|${e.deleted ? 1 : 0}|${e.phoneCall?.seconds ?? -1}|${e.text}`;

/**
 * Exact lossless fingerprint per closed calendar month for one person's inputs (`direct` messages + `inPerson`
 * summaries + resolved `name`). Day-01 messages also feed the prior month's digest so exchanges straddling midnight
 * on month boundaries never miss an update. No raw words are ever stored — only opaque 16-hex digests.
 */
export function monthInputDigestsOf(
  events: readonly SourceEvent[],
  inPerson: readonly { at: string; ref: string; summary: string }[],
  name: string,
  o: { from: string; today: string }
): Map<string, string> {
  const closedBefore = o.today.slice(0, 7);
  const buckets = new Map<string, string[]>();
  const push = (month: string, token: string) => {
    if (month < o.from || month >= closedBefore) {
      return;
    }
    const list = buckets.get(month) ?? [];
    list.push(token);
    buckets.set(month, list);
  };
  const carry: [string, string][] = [];
  for (const e of events) {
    const day = localDate(e.at);
    const ym = day.slice(0, 7);
    const token = eventTokenOf(e);
    push(ym, token);
    if (day.endsWith("-01")) {
      const prior = prevMonthOf(ym);
      if (prior) {
        carry.push([prior, `carry|${token}`]);
      }
    }
  }
  for (const [prior, token] of carry) {
    if (buckets.has(prior)) {
      push(prior, token);
    }
  }
  for (const h of inPerson) {
    push(localDate(h.at).slice(0, 7), `s|${h.ref}|${h.at}|${h.summary}`);
  }
  const out = new Map<string, string>();
  for (const [month, tokens] of buckets) {
    tokens.sort();
    out.set(
      month,
      Bun.hash(`${name}\0${month}\0${tokens.join("\n")}`).toString(16)
    );
  }
  return out;
}
