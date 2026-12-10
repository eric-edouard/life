import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { clock, HOUR } from "../core/clock";
import { FULL_DISK, unreadable } from "../core/files";
import {
  type AutomationAct,
  automationBuildNow,
  provenActsOf,
  readImessageAutomation,
} from "../core/imessage-automation";
import { LIFE_STATE_DIR } from "../core/paths";
import { cachedDownload, IMESSAGE_CLI } from "../core/pinned";
import { HOME } from "../core/platform";
import { exec, execOk } from "../core/proc";
import { openReadOnly } from "../core/sqlite";
import { takesProblemOf, windowProblemOf } from "./chat-takes";
import {
  type Descriptor,
  laterPartFailed,
  type Outgoing,
  type SendPath,
} from "./contract";
import {
  DB,
  handleOf,
  imessageLinkOf,
  imessageOpenOf,
  incomingImessage,
  isImessageGroup,
  messageIdOf,
  newestImessage,
  readImessage,
  readImessageAt,
  readImessageChatPictures,
  readImessageHolding,
  readSharedPictures,
  textFromAttributedBody,
  toAppleNs,
} from "./imessage";
import { imessageEditCheck, imessageMessaging } from "./imessage-chats";
import { automationTakesOf } from "./imessage-takes";

// The one iMessage send: Messages.app does it, told by osascript (the only place Life names that app,
// `scripts/imports.test.ts`), and Life reads chat.db to see that it went. One macOS grant: Automation, Life →
// Messages, asked at the first send.
// iMessage automation (glossary) does what osascript can't: a reaction, a reply, an edit, an unsend, a read receipt and
// typing, through `imessage-cli` (beeper/platform-imessage, pinned in `core/pinned.ts`), which drives Messages through
// Accessibility. This file alone runs it, and only for the acts its live test proved on this Mac
// (`imessage-automation.json`), never while Messages is in front: it could land in the chat he is typing in.

/**
 * Where a file is written for Messages to read: a folder of the user's own that the app can open (a sandboxed app
 * can't read Life's state folder). A fresh folder for each send, removed after it. ponytail: ~/Pictures, a folder
 * macOS asks nothing for; if Messages ever refuses it, the send reads `not sent` and this is the knob.
 */
const STAGING = join(HOME, "Pictures", "Life sends");
/** How long a text is waited for; a file's upload gets three times as much, as the Matrix send's 60 s does. */
export const CONFIRM_MS = 20_000;
const POLL_MS = 500;
const NO_ACCESS = "-1743";
/** What osascript is given to hand one message over: it is killed (`may have gone`) after it. */
const HAND_OVER_MS = 10_000;
/** Where `imessage-cli` is unpacked, once he turns automation on, and keeps its own state. */
export const IMESSAGE_CLI_DIR = join(LIFE_STATE_DIR, "imessage-cli");
const CLI = join(IMESSAGE_CLI_DIR, IMESSAGE_CLI.sha256, "imessage-cli");
/** How `lsappinfo` names Messages when it is the app in front. */
const MESSAGES_IN_FRONT = '"com.apple.MobileSMS"';
/** `activity-status`'s answer while someone types. */
const TYPING_NOW = /"activityType"\s*:\s*"typing"/;
/** The tapbacks `imessage-cli` names by key; any other emoji goes as itself. */
const TAPBACK_KEYS: Record<string, string> = {
  "‼️": "emphasize",
  "❓": "question",
  "❤️": "heart",
  "👍": "like",
  "👎": "dislike",
  "😂": "laugh",
};

interface Run {
  code: number;
  killed: unknown;
  stderr: string;
  stdout?: string;
}
export interface Options {
  /** The acts iMessage automation may do now (default: the file's, for this build). */
  acts?: () => readonly AutomationAct[];
  /** `imessage-cli`'s path. */
  cli?: string;
  confirmMs?: number;
  /** The chat database. */
  db?: string;
  pollMs?: number;
  /** Runs one program (osascript, imessage-cli, lsappinfo, pbpaste, pbcopy), `stdin` its input. */
  run?: (cmd: string[], stdin?: string) => Promise<Run>;
  staging?: string;
}

/** What the chat's newest row of mine says about a message sent since `from` (Apple ns): its guid, whether Messages sent it and its error. */
interface Sent {
  attributedBody: Uint8Array | null;
  error: number;
  files: string | null;
  guid: string;
  sent: number;
  text: string | null;
}

/** What one act of iMessage automation refuses with, and says when it may have happened. */
export interface Refusals {
  /** Acts to run with, in place of the proven ones: the live test's own. */
  acts?: readonly AutomationAct[];
  no: string;
  /** Whether it carries his words: Messages is given them through the clipboard, which is put back after. */
  text?: boolean;
  unsure: string;
}
export const SENT: Refusals = { no: "not sent", unsure: "may have gone" };
export const DONE: Refusals = { no: "not done", unsure: "may have happened" };
const DELETED: Refusals = { no: "not deleted", unsure: "may not be deleted" };

/** Messages.app on this Mac: its chat.db reads, osascript and iMessage automation, shared by the send path, the live test and the typing read. */
export function messagesApp({
  acts = () => provenActsOf(readImessageAutomation(), automationBuildNow()),
  cli = CLI,
  confirmMs = CONFIRM_MS,
  pollMs = POLL_MS,
  db: path = DB,
  run = (cmd, stdin) => exec(cmd, { stdin, timeout: HAND_OVER_MS }),
  staging = STAGING,
}: Options) {
  const read = <T>(f: (db: ReturnType<typeof openReadOnly>) => T) => {
    const db = openReadOnly(path);
    try {
      return f(db);
    } finally {
      db.close();
    }
  };
  /** The guid of the chat whose identifier is `chat`: its iMessage one when services share it (a handle's SMS chat can hold the newer message), else the one with the newest message. */
  const guidOf = (chat: string) =>
    read(
      (db) =>
        db
          .query<{ guid: string }, [string]>(
            `select guid from chat c where chat_identifier = ? and guid is not null
              order by (c.service_name = 'iMessage') desc,
                       (select max(m.date) from chat_message_join j join message m on m.ROWID = j.message_id
                         where j.chat_id = c.ROWID) desc limit 1`
          )
          .get(chat)?.guid
    );
  /** The message of mine in chat `guid`, since `from`, that carries `text` or a file named `name`: waited for until Messages marks it sent (or reports an error). */
  const confirmed = async (
    guid: string,
    from: bigint,
    what: { name: string } | { text: string },
    end: number
  ): Promise<string> => {
    const rows = read((db) =>
      db
        .query<Sent, [string, bigint]>(
          `select m.guid, m.text, m.attributedBody, m.error, m.is_sent as sent,
                    (select json_group_array(a.transfer_name) from message_attachment_join j
                       join attachment a on a.ROWID = j.attachment_id where j.message_id = m.ROWID) as files
               from message m join chat_message_join cmj on cmj.message_id = m.ROWID
               join chat c on c.ROWID = cmj.chat_id
              where c.guid = ? and m.is_from_me = 1 and m.date >= ? order by m.date`
        )
        .all(guid, from)
    );
    const row = rows.find((r) =>
      "name" in what
        ? (JSON.parse(r.files ?? "[]") as string[]).includes(what.name)
        : (r.text || textFromAttributedBody(r.attributedBody)).trim() ===
          what.text.trim()
    );
    // Messages writes the row before the message goes and sets `error` or `is_sent` later.
    if (row?.error) {
      throw new Error(`not sent: Messages reports error ${row.error}`);
    }
    if (row?.sent) {
      return row.guid;
    }
    if (performance.now() > end) {
      throw new Error(
        "may have gone: Messages didn't show it in the chat in time: read the chat"
      );
    }
    await Bun.sleep(pollMs);
    return confirmed(guid, from, what, end);
  };
  /** Tells Messages to send `what` into chat `guid`, and waits to see it. */
  const tell = async (
    guid: string,
    what: { name: string; path: string } | { text: string },
    onHanded?: () => void
  ) => {
    const from = toAppleNs(clock());
    const file = "path" in what;
    const r = await run([
      "osascript",
      "-e",
      "on run {g, t}",
      "-e",
      file
        ? 'tell application "Messages" to send (POSIX file t) to chat id g'
        : 'tell application "Messages" to send t to chat id g',
      "-e",
      "end run",
      guid,
      file ? what.path : what.text,
    ]);
    if (r.killed) {
      throw new Error("may have gone: Messages didn't answer: read the chat");
    }
    if (r.code !== 0) {
      throw new Error(
        `not sent: ${r.stderr.trim().slice(-300)}${r.stderr.includes(NO_ACCESS) ? " (allow Life to control Messages: System Settings → Privacy & Security → Automation → Life → Messages)" : ""}`
      );
    }
    onHanded?.();
    return confirmed(
      guid,
      from,
      file ? { name: what.name } : what,
      performance.now() + (file ? 3 : 1) * confirmMs
    );
  };
  /** Writes `file` to a fresh folder of its own Messages can read, sends it into chat `guid`, then removes the folder. */
  const tellFile = async (
    guid: string,
    file: NonNullable<Outgoing["files"]>[number],
    onHanded: () => void
  ) => {
    await mkdir(staging, { recursive: true });
    const folder = await mkdtemp(join(staging, "send-"));
    const name = basename(file.name);
    try {
      await Bun.write(join(folder, name), file.bytes);
      return await tell(guid, { name, path: join(folder, name) }, onHanded);
    } finally {
      await rm(folder, { force: true, recursive: true });
    }
  };
  /** Each file of `d`, then its text, by osascript: each waited for before the next, so a same-named file's row is never taken for the next (`from`). */
  const tellParts = async (guid: string, d: Outgoing, onHanded: () => void) => {
    const parts = [
      ...(d.files ?? []).map((f) => ({ file: f })),
      ...(d.text ? [{ text: d.text }] : []),
    ];
    const ids: string[] = [];
    for (const part of parts) {
      try {
        // biome-ignore lint/performance/noAwaitInLoops: a draft's parts go one at a time, in order
        const id = await ("file" in part
          ? tellFile(guid, part.file, onHanded)
          : tell(guid, { text: part.text }, onHanded));
        ids.push(messageIdOf(id));
      } catch (e) {
        throw ids.length === 0
          ? e
          : laterPartFailed(e as Error, ids, parts.length);
      }
    }
    return ids;
  };
  /** Polls `look` until it gives a value, or throws `gone` past the confirmation's wait. */
  const until = async <T>(look: () => T | undefined, gone: string) => {
    const end = performance.now() + confirmMs;
    for (;;) {
      const found = look();
      if (found !== undefined) {
        return found;
      }
      if (performance.now() > end) {
        throw new Error(gone);
      }
      // biome-ignore lint/performance/noAwaitInLoops: a poll waits between its reads
      await Bun.sleep(pollMs);
    }
  };
  /** Whether Messages is the app in front on the Mac: he may be typing in it. */
  const isInFront = async () =>
    (
      (
        await run([
          "/bin/sh",
          "-c",
          'lsappinfo info -only bundleid "$(lsappinfo front)"',
        ])
      ).stdout ?? ""
    ).includes(MESSAGES_IN_FRONT);
  /**
   * One `imessage-cli` command for `act`: refused before hand-over when the act is not proven or Messages is in front;
   * his clipboard put back after one carrying his words (ponytail: plain text only; a copied image is lost).
   */
  const automate = async (act: AutomationAct, args: string[], r: Refusals) => {
    if (!(r.acts ?? acts()).includes(act)) {
      throw new Error(
        `${r.no}: Messages automation can't do this on this Mac yet`
      );
    }
    if (await isInFront()) {
      throw new Error(`${r.no}: Messages is in use on your Mac`);
    }
    const clipboard = r.text
      ? ((await run(["pbpaste"])).stdout ?? "")
      : undefined;
    try {
      const done = await run([
        cli,
        "--json",
        "--no-events",
        "--data-dir",
        join(IMESSAGE_CLI_DIR, "data"),
        ...args,
      ]);
      if (done.killed) {
        throw new Error(`${r.unsure}: Messages didn't answer: read the chat`);
      }
      if (done.code !== 0) {
        throw new Error(`${r.no}: ${done.stderr.trim().slice(-300)}`);
      }
      return done.stdout ?? "";
    } finally {
      if (clipboard !== undefined) {
        await run(["pbcopy"], clipboard);
      }
    }
  };
  /** The newest row of mine in chat `chat` since `from` that `where` (over `?3`, `arg`) picks: its guid. */
  const mineSince = (chat: string, from: bigint, where: string, arg: string) =>
    read(
      (db) =>
        db
          .query<{ guid: string }, [string, bigint, string]>(
            `select m.guid from message m join chat_message_join j on j.message_id = m.ROWID
               join chat c on c.ROWID = j.chat_id
              where c.guid = ?1 and m.is_from_me = 1 and m.date >= ?2 and ${where} order by m.date desc limit 1`
          )
          .get(chat, from, arg)?.guid
    );
  const columnOf = (guid: string, column: "date_edited" | "date_retracted") =>
    read(
      (db) =>
        db
          .query<{ v: number | null }, [string]>(
            `select ${column} as v from message where guid = ?`
          )
          .get(guid)?.v ?? 0
    );
  /** A tapback row on `target` (Messages writes `p:0/<guid>`): 2000s add one, 3000s remove one. */
  const TAPBACK = (range: 2 | 3) =>
    `m.associated_message_guid like '%' || ?3 and m.associated_message_type between ${range}000 and ${range}999`;
  /** Reacts `key` on message `target` in chat `chat`: the tapback row's guid once chat.db holds it. */
  const tapback = async (
    verb: "react" | "unreact",
    chat: string,
    target: string,
    key: string,
    r: Refusals,
    onHanded?: () => void
  ) => {
    const from = toAppleNs(clock());
    await automate(
      "reaction",
      [verb, chat, target, TAPBACK_KEYS[key] ?? key],
      r
    );
    onHanded?.();
    return until(
      () => mineSince(chat, from, TAPBACK(verb === "react" ? 2 : 3), target),
      `${r.unsure}: Messages didn't show it in the chat in time: read the chat`
    );
  };
  /** Replies `text` to message `target`: the reply's guid once chat.db holds it. */
  const reply = async (
    chat: string,
    target: string,
    text: string,
    r: Refusals,
    onHanded?: () => void
  ) => {
    const from = toAppleNs(clock());
    await automate("reply", ["reply", chat, target, text], {
      ...r,
      text: true,
    });
    onHanded?.();
    return until(
      () => mineSince(chat, from, "m.thread_originator_guid = ?3", target),
      `${r.unsure}: Messages didn't show it in the chat in time: read the chat`
    );
  };
  /** Edits his message `target` to `text`, confirmed by its `date_edited` moving. */
  const replaceText = async (
    chat: string,
    target: string,
    text: string,
    r: Refusals
  ) => {
    const was = columnOf(target, "date_edited");
    await automate("edit", ["edit", chat, target, text], { ...r, text: true });
    await until(
      () => (columnOf(target, "date_edited") > was ? true : undefined),
      `${r.unsure}: Messages didn't show the edit in time: read the chat`
    );
  };
  /** Unsends his message `target`, confirmed by its `date_retracted`. */
  const retract = async (chat: string, target: string, r: Refusals) => {
    await automate("unsend", ["undo-send", chat, target], r);
    await until(
      () => (columnOf(target, "date_retracted") > 0 ? true : undefined),
      `${r.unsure}: Messages didn't show it unsent in time: read the chat`
    );
  };
  /** Marks chat `chat` read, confirmed once none of its incoming rows is unread. */
  const markChatRead = async (chat: string, r: Refusals) => {
    await automate("read", ["mark-read", chat], r);
    await until(
      () =>
        read(
          (db) =>
            db
              .query<{ n: number }, [string]>(
                `select count(*) as n from message m join chat_message_join j on j.message_id = m.ROWID
                   join chat c on c.ROWID = j.chat_id where c.guid = ? and m.is_from_me = 0 and m.is_read = 0`
              )
              .get(chat)?.n
        ) === 0
          ? true
          : undefined,
      `${r.unsure}: Messages didn't show the chat read in time`
    );
  };
  /** Whether someone is typing in chat `chat` now, as Messages shows it (`activity-status`). */
  const isTyping = async (chat: string, r: Refusals) =>
    TYPING_NOW.test(await automate("typing", ["activity-status", chat], r));
  /** The chat guid and message guid an act names, from the chat key and the id `read` gave. */
  const targetOf = (chat: string, id: string, no = "not done") => {
    const guid = guidOf(chat);
    if (!guid) {
      throw new Error(`${no}: Messages holds no chat for this handle`);
    }
    return { guid, target: id.slice("imessage:".length) };
  };
  const takes = () => automationTakesOf(acts());
  const sendPath: SendPath = {
    block: () => Promise.resolve(unreadable(path, FULL_DISK)),
    // Apple's window re-checked before hand-over (as at ask): his message's age and edits as chat.db holds them now.
    edit: async (chat, id, text) => {
      const { guid, target } = targetOf(chat, id, SENT.no);
      read((db) => imessageEditCheck(db, target, takes(), SENT.no));
      await replaceText(guid, target, text, SENT);
    },
    hasChatIndependentTakes: true,
    holds: (chats) =>
      read((db) =>
        db
          .query<{ id: string }, [string]>(
            `select distinct chat_identifier as id from chat
              where guid is not null and chat_identifier in (select value from json_each(?))`
          )
          .all(JSON.stringify(chats))
          .map((r) => r.id)
      ),
    limitMs: (d) => {
      const files = d.files?.length ?? 0;
      const texts = d.text || d.reaction ? 1 : 0;
      return (files + texts) * HAND_OVER_MS + (3 * files + texts) * confirmMs;
    },
    markRead: (chat) => markChatRead(targetOf(chat, "").guid, DONE),
    // The handles Messages keeps for the chat, each address once whatever its service, and him.
    people: (chat) =>
      read(
        (db) =>
          (db
            .query<{ n: number }, [string]>(
              `select count(distinct h.id) as n from chat c
                join chat_handle_join j on j.chat_id = c.ROWID join handle h on h.ROWID = j.handle_id
               where c.chat_identifier = ?`
            )
            .get(chat)?.n ?? 0) + 1
      ),
    refusal: (d: Outgoing) =>
      Promise.resolve(
        takesProblemOf(d, takes()) ??
          (d.onMessage && !d.reaction && d.files
            ? "Messages replies carry text only"
            : undefined)
      ),
    // A reaction or a reply goes by iMessage automation, anything else by osascript; one part each.
    send: async (d, _txn, handed) => {
      let onHanded = handed;
      const once = () => {
        onHanded?.();
        onHanded = undefined;
      };
      const guid = guidOf(d.chat);
      if (!guid) {
        throw new Error("not sent: Messages holds no chat for this handle");
      }
      if (d.onMessage && (d.reaction || d.text)) {
        const { target } = targetOf(d.chat, d.onMessage);
        return [
          messageIdOf(
            d.reaction
              ? await tapback("react", guid, target, d.reaction, SENT, once)
              : await reply(guid, target, d.text ?? "", SENT, once)
          ),
        ];
      }
      return tellParts(guid, d, once);
    },
    takes,
    typing: async (chat, on) => {
      await automate(
        "typing",
        ["typing", targetOf(chat, "").guid, on ? "on" : "off"],
        DONE
      );
    },
    unreact: async (chat, id, key) => {
      const { guid, target } = targetOf(chat, id);
      await tapback("unreact", guid, target, key, DONE);
    },
    unsend: async (chat, id) => {
      const { guid, target } = targetOf(chat, id, DELETED.no);
      await retract(guid, target, DELETED);
    },
    unsendLine: (_chat, sentAt, now) =>
      windowProblemOf(takes(), "unsend", sentAt, now)
        ? undefined
        : "It is unsent for both of you; they see that you unsent a message.",
  };
  return {
    automate,
    confirmed,
    guidOf,
    isInFront,
    isTyping,
    markChatRead,
    read,
    replaceText,
    reply,
    retract,
    sendPath,
    tapback,
    tell,
  };
}

/** The send path of iMessage and SMS chats into Messages.app (`Descriptor.send`). */
export const messagesAppSend = (o: Options = {}): SendPath =>
  messagesApp(o).sendPath;

/** Whether someone is typing in iMessage chat `chat` now; undefined when it can't be read (typing not proven, Messages in front, no chat, a failed read). */
export async function readImessageTyping(chat: string, o: Options = {}) {
  const m = messagesApp(o);
  const guid = m.guidOf(chat);
  return guid ? await m.isTyping(guid, DONE).catch(() => undefined) : undefined;
}

/** Unpacks the pinned `imessage-cli` once, downloaded from its release and checked against its sha256. */
export async function installImessageCli() {
  if (existsSync(CLI)) {
    return;
  }
  const archive = await cachedDownload(IMESSAGE_CLI, IMESSAGE_CLI_DIR);
  await execOk([
    "tar",
    "-xzf",
    archive,
    "-C",
    dirname(archive),
    "imessage-cli",
  ]);
}

export const imessageSource: Descriptor = {
  appOpenUrl: "messages://",
  capturesOnItsOwn: true,
  chatLinkOf: imessageLinkOf,
  chatOpenOf: imessageOpenOf,
  group: isImessageGroup,
  handleOf,
  hasPhoneHandles: true,
  holding: readImessageHolding,
  incoming: incomingImessage,
  integration: {
    privacy:
      "Read on this computer from the Messages app's store; what Life reads goes to the AI you chose, and turning the source off stops it.",
    requirements: [{ check: "full_disk_access", kind: "permission" }],
    value: {
      answer: "Sam's message from Tuesday: dinner at 8, his place.",
      ask: "What did Sam say about Saturday?",
    },
  },
  kind: "chat",
  label: "iMessage",
  macOnly: true,
  messageAt: (id) => readImessageAt(id),
  messaging: imessageMessaging(),
  missing: () => unreadable(DB, FULL_DISK),
  name: "imessage",
  newest: newestImessage,
  pictures: () => [...readSharedPictures(), ...readImessageChatPictures()],
  reach: { handles: (d) => [...d.phone, ...d.cardPhones], order: 2 },
  read: readImessage,
  send: messagesAppSend(),
  silentAfter: 24 * HOUR,
};
