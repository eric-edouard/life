import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { basename, join } from "node:path";
import { clock, HOUR } from "../core/clock";
import { FULL_DISK, unreadable } from "../core/files";
import { HOME } from "../core/platform";
import { exec } from "../core/proc";
import { openReadOnly } from "../core/sqlite";
import { NO_MESSAGE_ACTS, takesProblemOf } from "./chat-takes";
import {
  type ChatTakes,
  type Descriptor,
  laterPartFailed,
  type Outgoing,
  type SendPath,
} from "./contract";
import {
  DB,
  handleOf,
  imessageLinkOf,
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
import { imessageMessaging } from "./imessage-chats";

// The one iMessage send: Messages.app does it, told by osascript (the only place Life names that app,
// `scripts/imports.test.ts`), and Life reads chat.db to see that it went. One macOS grant: Automation, Life →
// Messages, asked at the first send.

/**
 * Where a file is written for Messages to read: a folder of the user's own that the app can open (a sandboxed app
 * can't read Life's state folder). A fresh folder for each send, removed after it. ponytail: ~/Pictures, a folder
 * macOS asks nothing for; if Messages ever refuses it, the send reads `not sent` and this is the knob.
 */
const STAGING = join(HOME, "Pictures", "Life sends");
/** How long a text is waited for; a file's upload gets three times as much, as the Matrix send's 60 s does. */
const CONFIRM_MS = 20_000;
const POLL_MS = 500;
const NO_ACCESS = "-1743";
/** What osascript is given to hand one message over: it is killed (`may have gone`) after it. */
const HAND_OVER_MS = 10_000;
/** What Messages.app sends besides text: files, each its own message, then its text; no reply, reaction or mention. */
const TAKES: ChatTakes = {
  ...NO_MESSAGE_ACTS,
  file: true,
  mentions: false,
  reaction: false,
  reply: false,
};

interface Run {
  code: number;
  killed: unknown;
  stderr: string;
}
interface Options {
  confirmMs?: number;
  /** The chat database. */
  db?: string;
  pollMs?: number;
  /** Runs one program (osascript). */
  run?: (cmd: string[]) => Promise<Run>;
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

/** The send path of iMessage and SMS chats into Messages.app (`Descriptor.send`). */
export function messagesAppSend({
  confirmMs = CONFIRM_MS,
  pollMs = POLL_MS,
  db: path = DB,
  run = (cmd) => exec(cmd, { timeout: HAND_OVER_MS }),
  staging = STAGING,
}: Options = {}): SendPath {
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
  return {
    block: () => Promise.resolve(unreadable(path, FULL_DISK)),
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
      const texts = d.text ? 1 : 0;
      return (files + texts) * HAND_OVER_MS + (3 * files + texts) * confirmMs;
    },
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
    refusal: (d: Outgoing) => Promise.resolve(takesProblemOf(d, TAKES)),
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
      // Each file, then the text: each waited for before the next, so a same-named file's row is never taken for the next (`from`).
      const parts = [
        ...(d.files ?? []).map((f) => ({ file: f })),
        ...(d.text ? [{ text: d.text }] : []),
      ];
      const ids: string[] = [];
      for (const part of parts) {
        try {
          // biome-ignore lint/performance/noAwaitInLoops: a draft's parts go one at a time, in order
          const id = await ("file" in part
            ? tellFile(guid, part.file, once)
            : tell(guid, { text: part.text }, once));
          ids.push(messageIdOf(id));
        } catch (e) {
          throw ids.length === 0
            ? e
            : laterPartFailed(e as Error, ids, parts.length);
        }
      }
      return ids;
    },
    takes: () => TAKES,
  };
}

export const imessageSource: Descriptor = {
  capturesOnItsOwn: true,
  chatDays: 7,
  chatLinkOf: imessageLinkOf,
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
  read: readImessage,
  send: messagesAppSend(),
  silentAfter: 24 * HOUR,
};
