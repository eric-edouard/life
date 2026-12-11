import type { Database } from "bun:sqlite";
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
  while (true) {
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

/** Only the export's message instants, matched to chats in one archive pass per import. */
const readChatsAt = (
  chats: ExportChat[],
  dir: string
): Map<number, Set<string>> => {
  const times = new Set(chats.flatMap((c) => c.messages.map((m) => m.ms)));
  const chatsAt = new Map<number, Set<string>>();
  for (const h of readHeld(dir)) {
    if (times.has(h.ms)) {
      chatsAt.set(h.ms, (chatsAt.get(h.ms) ?? new Set()).add(h.chat));
    }
  }
  return chatsAt;
};
const matchingChats = (
  c: ExportChat,
  chatsAt: Map<number, Set<string>>
): string[] => {
  const shared = new Map<string, number>();
  for (const m of c.messages) {
    const at = chatsAt.get(m.ms) ?? [];
    for (const chat of at) {
      shared.set(chat, (shared.get(chat) ?? 0) + 1);
    }
  }
  return [...shared]
    .filter(([, n]) => n >= SAME_CHAT_AT)
    .sort((a, b) => b[1] - a[1])
    .map(([chat]) => chat);
};
function placeOf(
  c: ExportChat,
  o: {
    dir: string;
    chatsAt: Map<number, Set<string>>;
    portal: { other: string | null; room: string } | undefined;
  }
) {
  const same = matchingChats(c, o.chatsAt);
  const landing = o.portal?.room ?? same[0] ?? c.id;
  const others = new Set<string>();
  const landingRows = readHeld(o.dir, { chat: landing });
  for (const h of landingRows) {
    if (!h.fromMe && h.sender) {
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

/** Compare each export batch only with candidate chats in its time window. */
function freshMessages(
  c: ExportChat,
  dir: string,
  chats: string[],
  owner: string
) {
  const fresh: ChatMessage[] = [];
  for (let start = 0; start < c.messages.length; start += INSTAGRAM_HELD_PAGE) {
    const batch = c.messages.slice(start, start + INSTAGRAM_HELD_PAGE);
    const held = readHeldBatch(dir, batch, chats, owner);
    fresh.push(...batch.filter((m) => !held.has(m)));
  }
  return fresh;
}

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
    chatsAt: Map<number, Set<string>>;
    owner: string;
    portal: { other: string | null; room: string } | undefined;
    seenAt: string;
  }
) {
  const { chats, landing, other } = placeOf(c, o);
  const mediaDir = join(o.dir, "media", NETWORK, "export", c.id);
  const fresh = freshMessages(c, o.dir, chats, o.owner);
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
    const chatsAt = readChatsAt(chats, dir);
    const seenAt = new Date(o.now ?? clock().getTime()).toISOString();
    const made = chats.map((c) =>
      chatRows(c, { dir, chatsAt, owner, portal: portals.get(c.id), seenAt })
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
    // The export's own span, whatever this run added: a second run describes and collects what a first left undone.
    const times = chats
      .flatMap((c) => c.messages.map((m) => m.ms))
      .sort((a, b) => a - b);
    const at = (ms: number | undefined) =>
      ms === undefined ? undefined : new Date(ms).toISOString();
    return {
      // What the archive did not hold: a second import of the same export adds none.
      added: rows.length,
      chats: chats.length,
      duplicates: sum(made.map((m) => m.duplicates)),
      files: { kept: clones.size, missing: sum(made.map((m) => m.missing)) },
      first: at(times[0]),
      last: at(times.at(-1)),
      messages: sum(chats.map((c) => c.messages.length)),
      otherNames,
      photos: sum(made.map((m) => m.photos)),
    };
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

export { INSTAGRAM_HELD_PAGE, readHeld };
