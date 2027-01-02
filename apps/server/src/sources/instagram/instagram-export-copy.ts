import type { Database } from "bun:sqlite";
import { existsSync } from "node:fs";
import { join } from "node:path";

import { z } from "zod";

import { clock } from "../../core/clock";
import { cloneFileAtomically } from "../../core/files";
import { parseJsonWith } from "../../core/json";
import type { StoreShape } from "../../core/sqlite";
import { openReadOnly } from "../../core/sqlite";
import type { BridgedFiles, BridgedVersion } from "../archive/archive-store";
import { withBridgedArchive } from "../archive/archive-store";
import { ARCHIVE, archiveDb } from "../archive/archived";
import { asReadOf } from "../bridges/bridged-reads";
import {
  BRIDGES,
  readHomeserverRooms,
  withBridgeDb,
} from "../matrix/matrix-homeserver";
import type { ExportDoor } from "../shared/contract";
import { SAME_WITHIN } from "../shared/source-windows";
import type { ChatMessage, ExportChat } from "./instagram-export";
import {
  isInstagramExport,
  NETWORK,
  readExportChatParts,
  readExportFileEvents,
  SAME_CHAT_AT,
} from "./instagram-export";
import type { ExportStage } from "./instagram-export-stage";
import { withExportStage } from "./instagram-export-stage";

export const BRIDGE_PORTAL_IGID_SHAPE: StoreShape = {
  portal: ["metadata", "mxid", "other_user_id"],
};

/**
 * The bridge's chats by the network's own id for them (Instagram's `igid`): each one's room and, for a one-to-one,
 * the other person's id as the bridge writes it. None when the bridge was never added on this Mac.
 */
export function portalsOf(bridge: string, bridges = BRIDGES) {
  return new Map(
    withBridgeDb(
      bridge,
      (db) =>
        db
          .query<{ igid: string; other: string | null; room: string }, []>(
            `select cast(json_extract(metadata, '$.igid') as text) as igid, mxid as room, other_user_id as other from portal
            where mxid is not null and json_extract(metadata, '$.igid') is not null`
          )
          .all()
          .map((p) => [p.igid, { other: p.other, room: p.room }] as const),
      BRIDGE_PORTAL_IGID_SHAPE,
      bridges
    )
  );
}

/** His name in the export: the one participant of every chat. */
function ownerNameOf(chats: ExportChat[]) {
  const among = chats.filter((c) => c.participants.length > 1);
  const names = (among[0]?.participants ?? []).filter((n) =>
    among.every((c) => c.participants.includes(n))
  );
  const [owner] = names;
  if (among.length < 2 || names.length !== 1 || owner === undefined) {
    throw new Error(
      "the export does not say whose it is: no single name is in every chat"
    );
  }
  return owner;
}

interface Held {
  chat: string;
  fromMe: number;
  ms: number;
  sender: string | null;
  text: string;
}

/** Archive rows held per page while matching an export, never a whole-archive array. */
const INSTAGRAM_HELD_PAGE = 250;

interface HeldPage {
  at: string;
  rowid: number;
}
interface HeldScope {
  chat?: string;
  from?: string;
  to?: string;
}
const HELD_COLUMNS =
  "m.rowid, m.at, m.chat, m.fromMe, cast(strftime('%s', m.at) as integer) * 1000 + cast(substr(m.at, 21, 3) as integer) as ms, m.sender, m.text";

const readHeldPage = (
  db: Database,
  after: HeldPage,
  scope: HeldScope
): (Held & HeldPage)[] => {
  const filter = asReadOf(readHomeserverRooms());
  return scope.chat === undefined
    ? db
        .query<Held & HeldPage, [number, number]>(
          `select ${HELD_COLUMNS} from messages m where m.rowid > ? and ${filter} order by m.rowid limit ?`
        )
        .all(after.rowid, INSTAGRAM_HELD_PAGE)
    : db
        .query<Held & HeldPage, (string | number)[]>(
          `select ${HELD_COLUMNS} from messages m where m.chat = ?1 and (m.at, m.rowid) > (?2, ?3) ${scope.to === undefined ? "" : "and m.at <= ?5"} and ${filter} order by m.at, m.rowid limit ?4`
        )
        .all(
          scope.chat,
          after.at,
          after.rowid,
          INSTAGRAM_HELD_PAGE,
          ...(scope.to === undefined ? [] : [scope.to])
        );
};
const heldRows = function* heldRows(
  db: Database,
  scope: HeldScope
): Generator<Held & HeldPage> {
  let after: HeldPage = { at: scope.from ?? "", rowid: 0 };
  for (;;) {
    const page = readHeldPage(db, after, scope);
    if (page.length === 0) {
      return;
    }
    yield* page;
    after = page.at(-1) ?? after;
  }
};

/** Readable archive messages, released page by page; a chat uses its existing chat/time index. */
const readHeld = function* readHeld(
  dir: string,
  scope: HeldScope = {}
): Generator<Held & HeldPage> {
  const file = archiveDb(NETWORK, dir);
  if (!existsSync(file)) {
    return;
  }
  const archive = openReadOnly(file);
  try {
    yield* heldRows(archive, scope);
  } finally {
    archive.close();
  }
};

// Private, file-backed SQLite scratch space. It disappears when this connection closes, including on interruption.
const stageExport = (
  { insert }: ExportStage,
  folder: string
): { chats: ExportChat[]; otherNames: number } => {
  const chats = new Map<string, ExportChat>();

  let otherNames = 0;
  for (const { messages, ...part } of readExportChatParts(folder)) {
    const chat = chats.get(part.id) ?? part;
    chats.set(chat.id, chat);
    for (const m of messages) {
      insert(chat.id, m.ms, JSON.stringify(m));
    }
    otherNames += messages.filter(
      (m) =>
        chat.participants.length === 2 &&
        !chat.participants.includes(m.senderName)
    ).length;
  }
  return { chats: [...chats.values()], otherNames };
};

/** One archive pass. A shared instant counts once per archive chat, in first-seen order on ties. */
const matchInstants = ({ match }: ExportStage, dir: string): void => {
  for (const h of readHeld(dir)) {
    match(h.ms, h.chat);
  }
};
const stagedMessageSchema = z.object({
  files: z.array(
    z.object({
      from: z.string().optional(),
      mimeType: z.string(),
      name: z.string(),
    })
  ),
  isCall: z.boolean(),
  ms: z.number(),
  senderName: z.string(),
  text: z.string(),
});

const messageBatches = function* messageBatches(
  stage: ExportStage,
  id: string
): Generator<ChatMessage[]> {
  const rows = stage.messages(id);
  const batch: ChatMessage[] = [];
  for (const row of rows) {
    if (batch.length === INSTAGRAM_HELD_PAGE) {
      yield batch.splice(0);
    }
    batch.push(
      parseJsonWith(
        row.message,
        stagedMessageSchema,
        "instagram staged message"
      )
    );
  }
  if (batch.length > 0) {
    yield batch;
  }
};

function placeOf(
  c: ExportChat,
  o: {
    dir: string;
    stage: ExportStage;
    portal: { other: string | null; room: string } | undefined;
  }
) {
  const same = o.stage.matchingChats(c.id, SAME_CHAT_AT);
  const landing = o.portal?.room ?? same[0] ?? c.id;
  const others = new Set<string>();
  const landingRows = readHeld(o.dir, { chat: landing });
  for (const h of landingRows) {
    if (!h.fromMe && h.sender !== null && h.sender !== "") {
      others.add(h.sender);
    }
  }
  const known = o.portal?.other ?? (others.size === 1 ? [...others][0] : null);
  return {
    landing,
    other: c.participants.length === 2 ? known : undefined,
    chats: [...new Set([o.portal?.room, ...same, c.id])].filter(
      (chat) => chat !== undefined
    ),
  };
}
const isHeld = (h: Held, m: ChatMessage, owner: string): boolean =>
  h.fromMe === (m.senderName === owner ? 1 : 0) &&
  (h.ms === m.ms ||
    (m.text !== "" &&
      h.text === m.text &&
      Math.abs(h.ms - m.ms) <= SAME_WITHIN));

const markHeld = (
  h: Held,
  batch: ChatMessage[],
  owner: string,
  held: Set<ChatMessage>
): void => {
  for (const m of batch) {
    if (isHeld(h, m, owner)) {
      held.add(m);
    }
  }
};

/** Read only candidate chats inside this export batch's matching window. */
const readHeldBatch = (
  dir: string,
  batch: ChatMessage[],
  chats: string[],
  owner: string
): Set<ChatMessage> => {
  const held = new Set<ChatMessage>();
  const times = batch.map((m) => m.ms);
  for (const chat of chats) {
    const candidates = readHeld(dir, {
      chat,
      from: new Date(Math.min(...times) - SAME_WITHIN).toISOString(),
      to: new Date(Math.max(...times) + SAME_WITHIN).toISOString(),
    });
    for (const h of candidates) {
      markHeld(h, batch, owner, held);
    }
  }
  return held;
};

/** A message's files as its archive row says them, and those the export holds with where each clone goes. */
function keptFiles(m: ChatMessage, chat: string, mediaDir: string) {
  const clones: [to: string, from: string][] = [];
  const row = m.files.map((f, n) => {
    const path =
      f.from !== undefined && f.from !== ""
        ? join(mediaDir, f.name)
        : undefined;
    if (f.from !== undefined && f.from !== "" && path !== undefined) {
      clones.push([path, f.from]);
    }
    return {
      fileName: f.name,
      // The chat is in it: two chats may each hold a file of the same millisecond, and a ref is read once.
      id: `export:${chat}/${m.ms}/${n + 1}`,
      mimeType: f.mimeType,
      path,
    };
  });
  return { clones, row };
}

/** One export chat as the archive's new rows: its messages the archive does not hold, their files, and the clones to make. */
function chatRows(
  c: ExportChat,
  batch: ChatMessage[],
  { chats, landing, other }: ReturnType<typeof placeOf>,
  o: { dir: string; owner: string; seenAt: string }
) {
  const mediaDir = join(o.dir, "media", NETWORK, "export", c.id);
  const held = readHeldBatch(o.dir, batch, chats, o.owner);
  const fresh = batch.filter((m) => !held.has(m));
  const kept = fresh.map((m) => keptFiles(m, c.id, mediaDir));
  return {
    clones: kept.flatMap((k) => k.clones),
    duplicates: batch.length - fresh.length,
    files: fresh.flatMap((m, i): BridgedFiles[] => {
      const row = kept[i]?.row;
      return row !== undefined && row.length > 0
        ? [
            {
              chat: landing,
              eventId: `export:${m.ms}`,
              files: JSON.stringify(row),
            },
          ]
        : [];
    }),
    missing: kept
      .flatMap((k) => k.row)
      .filter((f) => f.path === undefined || f.path === "").length,
    photos: kept
      .flatMap((k) => k.row)
      .filter(
        (f) =>
          f.path !== undefined &&
          f.path !== "" &&
          f.mimeType.startsWith("image/")
      ).length,
    versions: fresh.map((m): BridgedVersion => {
      const fromMe = m.senderName === o.owner ? 1 : 0;
      return {
        at: new Date(m.ms).toISOString(),
        chat: landing,
        chatName: c.title,
        deleted: 0,
        eventId: `export:${m.ms}`,
        fromMe,
        id: m.ms,
        seenAt: o.seenAt,
        sender: fromMe ? "me" : (other ?? m.senderName),
        senderName: m.senderName,
        text: m.text,
        type: m.isCall ? "m.notice" : "m.text",
      };
    }),
  };
}

const countsOf = (chats: number, otherNames: number) => ({
  added: 0,
  chats,
  duplicates: 0,
  files: { kept: 0, missing: 0 },
  otherNames,
  photos: 0,
});

interface ImportPass {
  counts: ReturnType<typeof countsOf>;
  dir: string;
  dry: boolean;
  owner: string;
  portals: ReturnType<typeof portalsOf>;
  seenAt: string;
  stage: ExportStage;
}

const countBatch = (
  pass: ImportPass,
  made: ReturnType<typeof chatRows>
): void => {
  const {
    counts,
    stage: { clone },
    dry,
  } = pass;
  counts.added += made.versions.length;
  counts.duplicates += made.duplicates;

  counts.files.missing += made.missing;
  counts.photos += made.photos;

  for (const [to, from] of made.clones) {
    counts.files.kept += clone(to);
    if (!(dry || existsSync(to))) {
      cloneFileAtomically(from, to);
    }
  }
};

const exportBatches = function* exportBatches(
  chats: ExportChat[],
  pass: ImportPass
): Generator<ReturnType<typeof chatRows>> {
  for (const c of chats) {
    const place = placeOf(c, {
      stage: pass.stage,
      dir: pass.dir,
      portal: pass.portals.get(c.id),
    });
    for (const batch of messageBatches(pass.stage, c.id)) {
      yield chatRows(c, batch, place, pass);
    }
  }
};

const spanOf = (stage: ExportStage): { first?: string; last?: string } => {
  const span = stage.span();
  const at = (ms?: number | null): string | undefined =>
    typeof ms === "number" ? new Date(ms).toISOString() : undefined;
  return { first: at(span?.first), last: at(span?.last) };
};

/**
 * Brings an Instagram export into the Instagram archive (`dry`: only counts). A chat lands in the bridge's room for
 * it (`portalsOf`, by the chat's export id), else in the chat of the archive that shares `SAME_CHAT_AT` message
 * instants with it, else in a chat named by its export id. A message the archive already holds
 * (`isHeld`, in any of those chats) is skipped. In a one-to-one the other person is who the bridge says, else the
 * landing chat's one other sender, else their name as the export shows it; his side is the one name in every chat.
 * Each file the export holds is cloned once into the archive's media, its path in the message's files row.
 * ponytail: two messages of one side in one chat at the same millisecond are one; a message the archive holds over
 * 2 s away or under other words is doubled.
 */
export function copyInstagramExport(
  folder: string,
  o: { archive?: string; bridges?: string; dry?: boolean; now?: number } = {}
) {
  const dir = o.archive ?? ARCHIVE;
  return withExportStage((stage) => {
    const { chats, otherNames } = stageExport(stage, folder);
    const owner = ownerNameOf(chats);
    if (otherNames > 0 && o.dry !== true) {
      throw new Error(
        `${otherNames} messages of one-to-one chats are under a name that is neither person's: whose they are can't be told`
      );
    }
    matchInstants(stage, dir);
    const counts = countsOf(chats.length, otherNames);
    const pass: ImportPass = {
      counts,
      stage,
      dir,
      dry: o.dry ?? false,
      owner,
      portals: portalsOf(NETWORK, o.bridges ?? BRIDGES),
      seenAt: new Date(o.now ?? clock().getTime()).toISOString(),
    };
    const batches = exportBatches(chats, pass);
    if (o.dry === true) {
      for (const batch of batches) {
        countBatch(pass, batch);
      }
    } else {
      withBridgedArchive(NETWORK, dir, (archive) =>
        archive.appendVersions(
          batches.map((batch) => {
            countBatch(pass, batch);
            return batch;
          })
        )
      );
    }
    return {
      ...counts,
      messages: counts.added + counts.duplicates,
      ...spanOf(stage),
    };
  });
}

/** Instagram's export through `import`: its messages written into the Instagram archive (with Life quit, the archive having one writer), then the photos it kept described. */
export const instagramExportDoor: ExportDoor = {
  dry: (folder) => ({ counts: copyInstagramExport(folder, { dry: true }) }),
  filesOf: readExportFileEvents,
  isExport: isInstagramExport,
  keep(folder) {
    const copied = copyInstagramExport(folder);
    return {
      counts: copied,
      first: copied.first,
      last: copied.last,
      message: `Instagram: ${copied.added} messages written to the archive; Life can run again`,
    };
  },
  writesArchive: true,
};

export { INSTAGRAM_HELD_PAGE, readHeld };
