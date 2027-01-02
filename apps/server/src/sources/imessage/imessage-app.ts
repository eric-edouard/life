import { basename } from "node:path";

import { z } from "zod";

import { clock } from "../../core/clock";
import { FULL_DISK, unreadable } from "../../core/file-access";
import type { AutomationAct } from "../../core/imessage-automation";
import {
  automationBuildNow,
  provenActsOf,
  readImessageAutomation,
} from "../../core/imessage-automation";
import { parseJsonWith } from "../../core/json";
import { exec } from "../../core/proc";
import { mayHaveGone, notSent } from "../../core/refused";
import type { StoreShape } from "../../core/sqlite";
import { openNativeStore } from "../../core/sqlite";
import type { Outgoing, SendPath } from "../shared/chat-contract";
import {
  laterPartFailed,
  takesProblemOf,
  windowProblemOf,
} from "../shared/chat-takes";
import {
  APP_FILES_FOLDER,
  fileWaitMs,
  withStagedFiles,
} from "../shared/file-wait";
import { isMailAddress } from "../shared/normalize";
import { DB, messageIdOf, textFromAttributedBody, toAppleNs } from "./imessage";
import type { CliRun } from "./imessage-app-automation";
import {
  CLI,
  DELETED,
  DONE,
  messagesAutomation,
  SENT,
} from "./imessage-app-automation";
import { imessageEditCheck } from "./imessage-chats";
import { automationTakesOf } from "./imessage-takes";

// The one iMessage send: Messages.app does it, told by osascript (the only place Life names that app,
// `scripts/gates/imports.test.ts`), and Life reads chat.db to see that it went. One macOS grant: Automation, Life →
// Messages, asked at the first send. Accessibility acts live in `imessage-app-automation.ts`.

/** How long a text is waited for; a file gets three times as much, as the Matrix send's 60 s does, then its size's own time (`fileWaitMs`). */
export const CONFIRM_MS = 20_000;
const POLL_MS = 500;
// Ask Messages for no content before handing over a send. Only these pre-send checks can report a
// permission denial, missing chat, or signed-out iMessage account as proof nothing went. A failure
// after the send command runs remains uncertain (`mayHaveGone`).
const beforeSendOf = (isNewHandle: boolean) => `on run {g, t}
  try
    tell application "Messages" to count accounts
  on error why number n
    if n is -1743 then return "automation_refused"
    return "preparation_failed"
  end try
  try
    ${
      isNewHandle
        ? 'tell application "Messages" to 1st account whose service type = iMessage'
        : 'tell application "Messages" to get id of chat id g'
    }
  on error why number n
    if n is -1743 then return "automation_refused"
    ${
      isNewHandle
        ? 'return "imessage_unavailable"'
        : 'if n is -1728 then return "chat_not_found"\n    return "preparation_failed"'
    }
  end try`;
/** What osascript is given to hand one message over: it is killed (`may have gone`) after it. */
const HAND_OVER_MS = 10_000;

/** The handle Messages files a new 1:1 chat under: a phone as `+` and digits, or a lower-case mail address; no other spelling, so the chat it makes is found again. */
const isNewChatHandle = (to: string): boolean =>
  /^\+\d{6,15}$/.test(to) || (isMailAddress(to) && to === to.toLowerCase());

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
  run?: (cmd: string[], stdin?: string) => Promise<CliRun>;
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

/** Messages.app on this Mac: its chat.db reads, osascript and iMessage automation, shared by the send path, the live test and the typing read. */
export const MESSAGES_SEND_SHAPE: StoreShape = {
  chat: ["ROWID", "chat_identifier"],
  chat_message_join: ["chat_id", "message_id"],
  message: ["ROWID", "guid", "date", "is_from_me", "text"],
};

const sentFilesSchema = z.array(z.string().nullable());

export function messagesApp({
  acts = () => provenActsOf(readImessageAutomation(), automationBuildNow()),
  cli = CLI,
  confirmMs = CONFIRM_MS,
  pollMs = POLL_MS,
  db: path = DB,
  run = (cmd, stdin) => exec(cmd, { stdin, timeout: HAND_OVER_MS }),
  staging = APP_FILES_FOLDER,
}: Options) {
  const read = <T>(f: (db: ReturnType<typeof openNativeStore>) => T) => {
    const db = openNativeStore(path, "imessage", MESSAGES_SEND_SHAPE);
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
  /** Whether Messages holds `chat` and none of it is iMessage. */
  const isSmsOnly = (chat: string): boolean =>
    read(
      (db) =>
        db
          .query<{ sms: number }, [string]>(
            `select count(*) > 0 and sum(service_name = 'iMessage') = 0 as sms from chat
              where chat_identifier = ? and guid is not null`
          )
          .get(chat)?.sms === 1
    );
  /** `onShown` hears its row's guid once, as Messages writes it, before it is sent. */
  /** The message of mine in chat `guid` (or in the one Messages makes for a new handle), since `from`, that carries `text` or a file named `name`: waited for until Messages marks it sent (or reports an error). */
  const confirmed = async (
    guid: string,
    from: bigint,
    what: { name: string } | { text: string },
    end: number,
    onShown?: (guid: string) => void
  ): Promise<string> => {
    const isHandle = isNewChatHandle(guid);
    const rows = read((db) =>
      db
        .query<Sent, [string, bigint]>(
          `select m.guid, m.text, m.attributedBody, m.error, m.is_sent as sent,
                    (select json_group_array(a.transfer_name) from message_attachment_join j
                       join attachment a on a.ROWID = j.attachment_id where j.message_id = m.ROWID) as files
               from message m join chat_message_join cmj on cmj.message_id = m.ROWID
               join chat c on c.ROWID = cmj.chat_id
              where ${isHandle ? "c.chat_identifier = ? and coalesce(c.service_name, '') != 'SMS'" : "c.guid = ?"} and m.is_from_me = 1 and m.date >= ? order by m.date`
        )
        .all(guid, from)
    );
    const row = rows.find((r) =>
      "name" in what
        ? parseJsonWith(
            r.files ?? "[]",
            sentFilesSchema,
            "imessage sent files"
          ).includes(what.name)
        : (r.text !== null && r.text !== ""
            ? r.text
            : textFromAttributedBody(r.attributedBody)
          ).trim() === what.text.trim()
    );
    // Messages writes the row before the message goes and sets `error` or `is_sent` later.
    if (row !== undefined && row.error !== 0) {
      throw notSent(`Messages reports error ${row.error}`);
    }
    if (row) {
      onShown?.(row.guid);
    }
    if (row !== undefined && row.sent !== 0) {
      return row.guid;
    }
    if (performance.now() > end) {
      throw mayHaveGone(
        "Messages didn't show it in the chat in time: read the chat"
      );
    }
    await Bun.sleep(pollMs);
    return await confirmed(guid, from, what, end, row ? undefined : onShown);
  };
  /** Tells Messages to send `what` into chat `guid`, or to a handle it has no chat with yet (by iMessage alone, never SMS), and waits to see it. */
  const tell = async (
    guid: string,
    what: { name: string; path: string; size: number } | { text: string },
    onHanded?: () => void,
    onShown?: (guid: string) => void,
    fallbackHandle?: string
  ): Promise<string> => {
    const from = toAppleNs(clock());
    const file = "path" in what;
    const isNewHandle = isNewChatHandle(guid);
    const to = isNewHandle
      ? "participant g of (1st account whose service type = iMessage)"
      : "chat id g";
    const r = await run([
      "osascript",
      "-e",
      beforeSendOf(isNewHandle),
      "-e",
      file
        ? `tell application "Messages" to send (POSIX file t) to ${to}`
        : `tell application "Messages" to send t to ${to}`,
      "-e",
      'return "handed"\nend run',
      guid,
      file ? what.path : what.text,
    ]);
    if (Boolean(r.killed) || r.code !== 0) {
      throw mayHaveGone("Messages didn't answer: read the chat");
    }
    const result = r.stdout?.trim();
    if (result === "preparation_failed") {
      throw notSent("Messages didn't answer");
    }
    if (result === "automation_refused") {
      throw notSent("Life isn’t allowed to use Messages on your computer", {
        reason: "messages_automation",
      });
    }
    if (result === "chat_not_found") {
      // A chat.db row such as `any;-;+...` can exist while Messages' scripting dictionary rejects `chat id g` (-1728);
      // for a 1:1 non-SMS-only handle, fall back to addressing that participant on the iMessage account directly.
      if (fallbackHandle !== undefined) {
        return await tell(fallbackHandle, what, onHanded, onShown);
      }
      throw notSent(
        "Messages couldn't find this chat on your Mac. Open the conversation in Messages and try again."
      );
    }
    if (result === "imessage_unavailable") {
      throw notSent(
        "iMessage isn't signed in in Messages on your Mac. Sign in to Messages and try again."
      );
    }
    onHanded?.();
    return await confirmed(
      guid,
      from,
      file ? { name: what.name } : what,
      performance.now() +
        (file ? fileWaitMs(3 * confirmMs, what.size) : confirmMs),
      onShown
    );
  };
  /** Clones `file` into a fresh folder of its own Messages can read, sends it into chat `guid`, then removes the folder. */
  const tellFile = (
    guid: string,
    file: NonNullable<Outgoing["files"]>[number],
    onHanded: () => void,
    onShown: (guid: string) => void,
    fallbackHandle?: string
  ) =>
    withStagedFiles([file], { prefix: "send-", root: staging }, ([path = ""]) =>
      tell(
        guid,
        { name: basename(path), path, size: file.size },
        onHanded,
        onShown,
        fallbackHandle
      )
    );
  /** Each file of `d`, then its text, by osascript, into its chat, or the one its first part made: each waited for before the next, so a same-named file's row is never taken for the next (`from`). */
  const tellParts = async (
    d: Outgoing,
    onHanded: () => void,
    onShown: (ids: string[], isLast: boolean) => void
  ) => {
    const parts = [
      ...(d.files ?? []).map((f) => ({ file: f })),
      ...(d.text !== undefined && d.text !== "" ? [{ text: d.text }] : []),
    ];
    const ids: string[] = [];
    for (const [i, part] of parts.entries()) {
      const shown = (id: string) =>
        onShown([messageIdOf(id)], i === parts.length - 1);
      try {
        const existingGuid = guidOf(d.chat);
        const guid = existingGuid ?? d.chat;
        const fallback =
          existingGuid !== undefined &&
          isNewChatHandle(d.chat) &&
          !isSmsOnly(d.chat)
            ? d.chat
            : undefined;
        const id = await ("file" in part
          ? tellFile(guid, part.file, onHanded, shown, fallback)
          : tell(guid, { text: part.text }, onHanded, shown, fallback));
        ids.push(messageIdOf(id));
      } catch (e) {
        throw ids.length === 0
          ? e
          : laterPartFailed(
              e instanceof Error ? e : new Error(String(e)),
              ids,
              parts.length
            );
      }
    }
    return ids;
  };
  const {
    automate,
    isInFront,
    isTyping,
    markChatRead,
    replaceText,
    reply,
    retract,
    tapback,
  } = messagesAutomation({ acts, cli, confirmMs, pollMs, read, run });
  /** The chat guid and message guid an act names, from the chat key and the id `read` gave. */
  const targetOf = (chat: string, id: string, no = DONE.no) => {
    const guid = guidOf(chat);
    if (guid === undefined || guid === "") {
      throw no("Messages holds no chat for this handle");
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
      const text =
        (d.text !== undefined && d.text !== "") ||
        (d.reaction !== undefined && d.reaction !== "")
          ? HAND_OVER_MS + confirmMs
          : 0;
      return (d.files ?? []).reduce(
        (ms, f) => ms + HAND_OVER_MS + fileWaitMs(3 * confirmMs, f.size),
        text
      );
    },
    // A handle whose only chat is SMS opens nothing: its send would go into that chat, by SMS.
    opens: (chat) =>
      Promise.resolve(
        isNewChatHandle(chat) && !isSmsOnly(chat) ? chat : undefined
      ),
    opensHint:
      "a new person's number as +<digits> with its country code, or their Apple Account's email address (a new group can't be opened)",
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
          (d.onMessage !== undefined &&
          d.onMessage !== "" &&
          (d.reaction === undefined || d.reaction === "") &&
          d.files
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
      if (guid === undefined && !isNewChatHandle(d.chat)) {
        throw notSent("Messages holds no chat for this handle");
      }
      const hasReaction = d.reaction !== undefined && d.reaction !== "";
      const hasText = d.text !== undefined && d.text !== "";
      if (
        guid !== undefined &&
        d.onMessage !== undefined &&
        d.onMessage !== "" &&
        (hasReaction || hasText)
      ) {
        const { target } = targetOf(d.chat, d.onMessage);
        return [
          messageIdOf(
            hasReaction
              ? await tapback(
                  "react",
                  guid,
                  target,
                  d.reaction ?? "",
                  SENT,
                  once
                )
              : await reply(guid, target, d.text ?? "", SENT, once)
          ),
        ];
      }
      return await tellParts(d, once, (ids, isLast) => handed?.(ids, isLast));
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
      windowProblemOf(takes(), "unsend", sentAt, now) !== undefined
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
  if (guid === undefined || guid === "") {
    return undefined;
  }
  try {
    return await m.isTyping(guid, DONE);
  } catch {
    return undefined;
  }
}
