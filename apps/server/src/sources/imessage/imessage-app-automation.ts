import { existsSync } from "node:fs";
import { dirname, join } from "node:path";

import { clock } from "../../core/clock";
import type { AutomationAct } from "../../core/imessage-automation";
import { IMESSAGE_CLI_DIR } from "../../core/paths";
import { cachedDownload, IMESSAGE_CLI } from "../../core/pinned";
import { execOk } from "../../core/proc";
import type { Refused } from "../../core/refused";
import {
  mayHaveGone,
  mayHaveHappened,
  mayNotBeDeleted,
  notDeleted,
  notDoneLower,
  notSent,
} from "../../core/refused";
import type { openReadOnly } from "../../core/sqlite";
import { toAppleNs } from "./imessage";

// iMessage automation (glossary): drives Messages.app through Accessibility (`imessage-cli`, pinned in `core/pinned.ts`)
// for what osascript can't do (reaction, reply, edit, unsend, read receipt, typing). This file alone runs and downloads it.

export const CLI = join(IMESSAGE_CLI_DIR, IMESSAGE_CLI.sha256, "imessage-cli");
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

export interface CliRun {
  code: number;
  killed: unknown;
  stderr: string;
  stdout?: string;
}

/** What one act of iMessage automation refuses with, and says when it may have happened. */
export interface Refusals {
  /** Acts to run with, in place of the proven ones: the live test's own. */
  acts?: readonly AutomationAct[];
  no: (words: string) => Refused;
  /** Whether it carries his words: Messages is given them through the clipboard, which is put back after. */
  text?: boolean;
  unsure: (words: string) => Refused;
}
export const SENT: Refusals = { no: notSent, unsure: mayHaveGone };
export const DONE: Refusals = { no: notDoneLower, unsure: mayHaveHappened };
export const DELETED: Refusals = { no: notDeleted, unsure: mayNotBeDeleted };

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

/** Builds the Accessibility automation commands over `run` and chat.db `read`. */
export function messagesAutomation({
  acts,
  cli,
  confirmMs,
  pollMs,
  read,
  run,
}: {
  acts: () => readonly AutomationAct[];
  cli: string;
  confirmMs: number;
  pollMs: number;
  read: <T>(f: (db: ReturnType<typeof openReadOnly>) => T) => T;
  run: (cmd: string[], stdin?: string) => Promise<CliRun>;
}) {
  /** Polls `look` until it gives a value, or throws `gone()` past the confirmation's wait. */
  const until = async <T>(look: () => T | undefined, gone: () => Refused) => {
    const end = performance.now() + confirmMs;
    for (;;) {
      const found = look();
      if (found !== undefined) {
        return found;
      }
      if (performance.now() > end) {
        throw gone();
      }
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
      throw r.no(`Messages automation can't do this on this Mac yet`);
    }
    if (await isInFront()) {
      throw r.no("Messages is in use on your Mac");
    }
    const clipboard =
      r.text === true ? ((await run(["pbpaste"])).stdout ?? "") : undefined;
    try {
      const done = await run([
        cli,
        "--json",
        "--no-events",
        "--data-dir",
        join(IMESSAGE_CLI_DIR, "data"),
        ...args,
      ]);
      if (
        done.killed !== null &&
        done.killed !== undefined &&
        done.killed !== false
      ) {
        throw r.unsure(`Messages didn't answer: read the chat`);
      }
      if (done.code !== 0) {
        throw r.no(done.stderr.trim().slice(-300));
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
    return await until(
      () => mineSince(chat, from, TAPBACK(verb === "react" ? 2 : 3), target),
      () =>
        r.unsure("Messages didn't show it in the chat in time: read the chat")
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
    return await until(
      () => mineSince(chat, from, "m.thread_originator_guid = ?3", target),
      () =>
        r.unsure("Messages didn't show it in the chat in time: read the chat")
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
      () => r.unsure("Messages didn't show the edit in time: read the chat")
    );
  };
  /** Unsends his message `target`, confirmed by its `date_retracted`. */
  const retract = async (chat: string, target: string, r: Refusals) => {
    await automate("unsend", ["undo-send", chat, target], r);
    await until(
      () => (columnOf(target, "date_retracted") > 0 ? true : undefined),
      () => r.unsure("Messages didn't show it unsent in time: read the chat")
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
      () => r.unsure("Messages didn't show the chat read in time")
    );
  };
  /** Whether someone is typing in chat `chat` now, as Messages shows it (`activity-status`). */
  const isTyping = async (chat: string, r: Refusals) =>
    TYPING_NOW.test(await automate("typing", ["activity-status", chat], r));
  return {
    automate,
    isInFront,
    isTyping,
    markChatRead,
    replaceText,
    reply,
    retract,
    tapback,
  };
}
