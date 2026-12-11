import { existsSync } from "node:fs";
import { join } from "node:path";
import { clock } from "../../core/clock";
import { cloneFileAtomically } from "../../core/files";
import { openReadOnly } from "../../core/sqlite";
import type { BridgedFiles, BridgedVersion } from "../archive/archive-store";
import { withBridgedArchive } from "../archive/archive-store";
import { ARCHIVE, archiveDb } from "../archive/archived";
import { portalsOf } from "../bridges/bridged";
import { asReadOf } from "../bridges/bridged-reads";
import { BRIDGES, readHomeserverRooms } from "../matrix/matrix-homeserver";
import { SCREEN_SLICE } from "../screen/screen-copy";
import type { ExportDoor } from "../shared/contract";
import type { ChatMessage, ExportChat } from "./instagram-export";
import {
  isInstagramExport,
  NETWORK,
  readExportChats,
  readExportFileEvents,
  SAME_CHAT_AT,
  SAME_WITHIN,
} from "./instagram-export";

/** His name in the export: the one participant of every chat. */
function ownerNameOf(chats: ExportChat[]) {
  const among = chats.filter((c) => c.participants.length > 1);
  const names = (among[0]?.participants ?? []).filter((n) =>
    among.every((c) => c.participants.includes(n))
  );
  if (among.length < 2 || names.length !== 1) {
    throw new Error(
      "the export does not say whose it is: no single name is in every chat"
    );
  }
  return names[0] as string;
}

interface Held {
  chat: string;
  fromMe: number;
  ms: number;
  rowid: number;
  sender: string | null;
  text: string;
}

const HELD_READ_BATCH = SCREEN_SLICE;

const heldBatchAfter = (
  archive: ReturnType<typeof openReadOnly>,
  afterRowid: number
): Held[] =>
  archive
    .query<Held, [number, number]>(
      `select m.rowid as rowid, m.chat, m.fromMe,
          cast(strftime('%s', m.at) as integer) * 1000 + cast(substr(m.at, 21, 3) as integer) as ms,
          m.sender, m.text
         from messages m where ${asReadOf(readHomeserverRooms())} and m.rowid > ?
         order by m.rowid limit ?`
    )
    .all(afterRowid, HELD_READ_BATCH);

const readHeldRows = (archive: ReturnType<typeof openReadOnly>): Held[] => {
  const held: Held[] = [];
  for (let afterRowid = Number(); ; ) {
    const batch = heldBatchAfter(archive, afterRowid);
    held.push(...batch);
    if (batch.length < HELD_READ_BATCH) {
      return held;
    }
    for (const row of batch) {
      afterRowid = row.rowid;
    }
  }
};

/** What the archive in `dir` holds as read (`asReadOf`), read-only: its messages by chat, and its chats by message instant. */
function readHeld(dir: string) {
  const file = archiveDb(NETWORK, dir);
  const archive = existsSync(file) ? openReadOnly(file) : undefined;
  try {
    const held = archive ? readHeldRows(archive) : [];
    const chatsAt = new Map<number, Set<string>>();
    for (const h of held) {
      chatsAt.set(h.ms, (chatsAt.get(h.ms) ?? new Set()).add(h.chat));
    }
    return { byChat: Map.groupBy(held, (h) => h.chat), chatsAt };
  } finally {
    archive?.close();
  }
}

/**
 * Where an export's chat lands, the archive's messages of every chat it may be in (`theirs`), and in a one-to-one
 * the other person as the archive names them, when it does.
 */
function placeOf(
  c: ExportChat,
  { byChat, chatsAt }: ReturnType<typeof readHeld>,
  portal: { other: string | null; room: string } | undefined
) {
  const shared = new Map<string, number>();
  for (const m of c.messages) {
    for (const chat of chatsAt.get(m.ms) ?? []) {
      shared.set(chat, (shared.get(chat) ?? 0) + 1);
    }
  }
  const same = [...shared]
    .filter(([, n]) => n >= SAME_CHAT_AT)
    .sort((a, b) => b[1] - a[1])
    .map(([chat]) => chat);
  const landing = portal?.room ?? same[0] ?? c.id;
  const others = new Set(
    (byChat.get(landing) ?? []).flatMap((h) =>
      h.fromMe || !h.sender ? [] : [h.sender]
    )
  );
  const known = portal?.other ?? (others.size === 1 ? [...others][0] : null);
  return {
    landing,
    other: c.participants.length === 2 ? (known ?? undefined) : undefined,
    theirs: [...new Set([portal?.room, ...same, c.id])].flatMap(
      (chat) => (chat && byChat.get(chat)) || []
    ),
  };
}

/** Whether the archive already holds a message: the same side at the same millisecond, or within `SAME_WITHIN` with the same words. */
const isHeld = (theirs: Held[], m: ChatMessage, fromMe: number) =>
  theirs.some(
    (h) =>
      h.fromMe === fromMe &&
      (h.ms === m.ms ||
        (m.text !== "" &&
          h.text === m.text &&
          Math.abs(h.ms - m.ms) <= SAME_WITHIN))
  );

/** A message's files as its archive row says them, and those the export holds with where each clone goes. */
function keptFiles(m: ChatMessage, chat: string, mediaDir: string) {
  const clones: [to: string, from: string][] = [];
  const row = m.files.map((f, n) => {
    const path = f.from && join(mediaDir, f.name);
    if (f.from && path) {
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
  o: {
    dir: string;
    held: ReturnType<typeof readHeld>;
    owner: string;
    portal: { other: string | null; room: string } | undefined;
    seenAt: string;
  }
) {
  const { landing, other, theirs } = placeOf(c, o.held, o.portal);
  const mediaDir = join(o.dir, "media", NETWORK, "export", c.id);
  const fresh = c.messages.filter(
    (m) => !isHeld(theirs, m, m.senderName === o.owner ? 1 : 0)
  );
  const kept = fresh.map((m) => keptFiles(m, c.id, mediaDir));
  return {
    clones: kept.flatMap((k) => k.clones),
    duplicates: c.messages.length - fresh.length,
    files: fresh.flatMap((m, i): BridgedFiles[] =>
      kept[i]?.row.length
        ? [
            {
              chat: landing,
              eventId: `export:${m.ms}`,
              files: JSON.stringify(kept[i]?.row),
            },
          ]
        : []
    ),
    missing: kept.flatMap((k) => k.row).filter((f) => !f.path).length,
    photos: kept
      .flatMap((k) => k.row)
      .filter((f) => f.path && f.mimeType.startsWith("image/")).length,
    rows: fresh.map((m): BridgedVersion => {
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

const sum = (list: number[]) => list.reduce((a, b) => a + b, 0);

const exportCopyStatsOf = (o: {
  chats: ReturnType<typeof readExportChats>;
  clones: Map<string, string>;
  made: ReturnType<typeof chatRows>[];
  otherNames: number;
  rows: unknown[];
}): {
  added: number;
  chats: number;
  duplicates: number;
  files: { kept: number; missing: number };
  first: string | undefined;
  last: string | undefined;
  messages: number;
  otherNames: number;
  photos: number;
} => {
  const { chats, clones, made, otherNames, rows } = o;
  const times = chats
    .flatMap((c) => c.messages.map((m) => m.ms))
    .sort((a, b) => a - b);
  let lastMs: number | undefined;
  for (const ms of times) {
    lastMs = ms;
  }
  const at = (ms: number | undefined): string | undefined =>
    ms === undefined ? undefined : new Date(ms).toISOString();
  return {
    added: rows.length,
    chats: chats.length,
    duplicates: sum(made.map((m) => m.duplicates)),
    files: { kept: clones.size, missing: sum(made.map((m) => m.missing)) },
    first: at(times.at(Number())),
    last: at(lastMs),
    messages: sum(chats.map((c) => c.messages.length)),
    otherNames,
    photos: sum(made.map((m) => m.photos)),
  };
};

/**
 * Brings an Instagram export into the Instagram archive (`dry`: only counts). A chat lands in the bridge's room for
 * it (`portalsOf`, by the chat's export id), else in the chat of the archive that shares `SAME_CHAT_AT` message
 * instants with it (Beeper's copy), else in a chat named by its export id. A message the archive already holds
 * (`isHeld`, in any of those chats) is skipped. In a one-to-one the other person is who the bridge says, else the
 * landing chat's one other sender, else their name as the export shows it; his side is the one name in every chat.
 * Each file the export holds is cloned once into the archive's media, its path in the message's files row.
 * ponytail: two messages of one side in one chat at the same millisecond are one; a message the archive holds over
 * 2 s away or under other words is doubled (about 44 of 1,400 on his archive).
 */
export function copyInstagramExport(
  folder: string,
  o: { archive?: string; bridges?: string; dry?: boolean; now?: number } = {}
) {
  const dir = o.archive ?? ARCHIVE;
  const chats = readExportChats(folder);
  const owner = ownerNameOf(chats);
  const portals = portalsOf(NETWORK, o.bridges ?? BRIDGES);
  {
    // In a chat of two, a message under a third name is his or theirs under an older name: nobody can say whose.
    const otherNames = sum(
      chats
        .filter((c) => c.participants.length === 2)
        .map(
          (c) =>
            c.messages.filter((m) => !c.participants.includes(m.senderName))
              .length
        )
    );
    if (otherNames > 0 && !o.dry) {
      throw new Error(
        `${otherNames} messages of one-to-one chats are under a name that is neither person's: whose they are can't be told`
      );
    }
    const held = readHeld(dir);
    const seenAt = new Date(o.now ?? clock().getTime()).toISOString();
    const made = chats.map((c) =>
      chatRows(c, { dir, held, owner, portal: portals.get(c.id), seenAt })
    );
    const rows = made.flatMap((m) => m.rows);
    const clones = new Map(made.flatMap((m) => m.clones));
    if (!o.dry) {
      for (const [to, from] of clones) {
        if (!existsSync(to)) {
          cloneFileAtomically(from, to);
        }
      }
    }
    if (!o.dry) {
      withBridgedArchive(NETWORK, dir, (archive) =>
        archive.appendVersions(
          made.flatMap((m) => m.files),
          rows
        )
      );
    }
    return exportCopyStatsOf({ chats, clones, made, otherNames, rows });
  }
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
