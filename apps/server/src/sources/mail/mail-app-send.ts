import { constants } from "node:fs";
import { copyFile, mkdir, mkdtemp, rm } from "node:fs/promises";
import { basename, dirname, join } from "node:path";

import { MIN } from "../../core/clock";
import { latestGoogleAccounts, readGoogleAccounts } from "../../core/gog";
import { errorOf } from "../../core/log-line";
import { exec } from "../../core/proc";
import { mayHaveGone, notSent } from "../../core/refused";
import type { StoreShape } from "../../core/sqlite";
import { openNativeStore } from "../../core/sqlite";
import type { ChatTakes, Outgoing, SendPath } from "../shared/chat-contract";
import { NO_MESSAGE_ACTS, takesProblemOf } from "../shared/chat-takes";
import { APP_FILES_FOLDER, fileWaitMs } from "../shared/file-wait";
import {
  isMailAddress,
  messageIdOfMail,
  normalizedRecipientsOf,
  normalizeMessageId,
} from "../shared/normalize";
import type { Run } from "./gmail-send";
import { readMailAddressesOrNone } from "./mail";
import { MAIL_APP_SEND_SCRIPT } from "./mail-app-send-script";
import {
  isSkippedMailbox,
  mailIdOf,
  mailIndexFileOf,
  mailRoot,
  parseMailboxUrl,
} from "./mail-lookup";

// Life's mail send from an account that is not Google's: Mail.app does it, told by osascript (the only place Life
// names that app, `scripts/gates/imports.test.ts`), with the account, password and server Mail already has. One macOS
// grant: Automation, Life → Mail, asked at the first send. The mail is what his card showed: plain text, no signature,
// quote or tracking, never reply-all; the script reads it back before it sends it.

/** What osascript is given to make and hand over a mail with no file (Mail may have to open first). */
const HAND_OVER_MS = MIN;
/** How long the mail is waited for in an account's mailbox, its own sent copy: a slow server files it late. */
const CONFIRM_MS = MIN;
const POLL_MS = 1000;
const PREPARATION_FAILED = "preparation_failed:";
/** The mail servers’ limit, not Life’s. ponytail: many refuse more than 25 MB, encoding included; raise it if one is ever refused wrongly. */
const MAIL_APP_FILES_MAX = 18_000_000;
const TAKES: ChatTakes = {
  ...NO_MESSAGE_ACTS,
  file: true,
  mentions: false,
  reaction: false,
  reply: true,
};
/** Mailboxes that hold what has not gone, as servers name them; a language missing here says "sent" too early. */
const UNSENT =
  /outbox|draft|brouillon|entw[uü]rf|borrador|bozz|rascunho|concept|utkast|kladde|luonno|чернов|taslak|草稿|下書き|임시/iu;
export const MAIL_SEND_SHAPE: StoreShape = {
  addresses: ["ROWID", "address"],
  mailboxes: ["ROWID", "url"],
  message_global_data: ["ROWID", "message_id_header"],
  messages: [
    "ROWID",
    "deleted",
    "global_message_id",
    "mailbox",
    "sender",
    "subject",
    "subject_prefix",
  ],
  recipients: ["message", "address"],
  subjects: ["ROWID", "subject"],
};

interface Options {
  /** The addresses of the accounts Mail has. */
  addresses?: () => readonly string[];
  confirmMs?: number;
  pollMs?: number;
  /** Mail's store. */
  root?: () => string;
  /** Runs osascript. */
  run?: (cmd: string[], timeout: number) => Promise<Run>;
  staging?: string;
}

const addressesIn = (list = "") =>
  list
    .split(",")
    .map((a) => a.trim())
    .filter(Boolean);
const sizeOf = (d: Outgoing) => (d.files ?? []).reduce((n, f) => n + f.size, 0);
const handOverMs = (d: Outgoing) => (d.files ? 2 * HAND_OVER_MS : HAND_OVER_MS);
/** Only an explicit preparation result proves Mail never received the send command. */
function checkHandedOver(r: Run) {
  if (
    r.code !== 0 ||
    (r.killed !== null && r.killed !== undefined && r.killed !== false)
  ) {
    throw mayHaveGone("Mail didn't answer: look in Mail's Sent");
  }
  const result = r.stdout.trim();
  if (result === "automation_refused") {
    throw notSent("Life isn’t allowed to use Mail on your computer", {
      reason: "mail_automation",
    });
  }
  if (result.startsWith(PREPARATION_FAILED)) {
    throw notSent(result.slice(PREPARATION_FAILED.length).slice(-300));
  }
  if (result !== "sent") {
    throw mayHaveGone(
      `Mail said it didn't go (${result.slice(-200)}): look in Mail's Outbox`
    );
  }
}

/** The files copied into `folder`, each in a folder of its own: two files of one name never overwrite each other. */
async function stage(files: NonNullable<Outgoing["files"]>, folder: string) {
  const paths: string[] = [];
  for (const [i, file] of files.entries()) {
    const path = join(folder, String(i), basename(file.name));
    await mkdir(dirname(path), { recursive: true });
    await copyFile(file.path, path, constants.COPYFILE_FICLONE);
    paths.push(path);
  }
  return paths;
}
const confirmMsOf = (d: Outgoing, ms: number) => fileWaitMs(ms, sizeOf(d));

export function mailAppSend({
  addresses = readMailAddressesOrNone,
  confirmMs = CONFIRM_MS,
  pollMs = POLL_MS,
  root = mailRoot,
  run = (cmd, timeout) => exec(cmd, { timeout }),
  staging = APP_FILES_FOLDER,
}: Options = {}): SendPath {
  const read = <T>(f: (db: ReturnType<typeof openNativeStore>) => T) => {
    const db = openNativeStore(
      mailIndexFileOf(root()),
      "mail",
      MAIL_SEND_SHAPE
    );
    try {
      return f(db);
    } finally {
      db.close();
    }
  };
  /** Where Mail keeps the message replied to: its account, mailbox and row (Mail's own id of it). */
  const repliedTo = (onMessage: string) => {
    const header = messageIdOfMail(onMessage) ?? "";
    const rows = header.includes("@")
      ? read((db) =>
          db
            .query<{ row: number; url: string }, [string, string]>(
              `select m.ROWID as row, b.url from messages m join mailboxes b on b.ROWID = m.mailbox
                 join message_global_data g on g.ROWID = m.global_message_id
                where m.deleted = 0 and g.message_id_header in (?, ?) order by m.ROWID`
            )
            .all(header, `<${header}>`)
        )
      : [];
    for (const { row, url } of rows) {
      const box = parseMailboxUrl(url);
      if (box && !isSkippedMailbox(url)) {
        return {
          account: box.account,
          header,
          mailbox: box.path.join("/"),
          row,
        };
      }
    }
    return undefined;
  };
  /** The newest mail Mail knows: one it only moves or files again keeps its older number. */
  const lastMail = () =>
    read(
      (db) =>
        db
          .query<{ id: number }, []>(
            "select coalesce(max(ROWID), 0) as id from message_global_data"
          )
          .get()?.id ?? 0
    );
  /** The mail as an account's mailbox shows it, unknown to Mail before `after`, to exactly these people: never the Outbox or a draft. */
  const sentCopy = (d: Outgoing, after: number) => {
    const wanted = new Set(
      [...addressesIn(d.to), ...addressesIn(d.cc)].map((a) => a.toLowerCase())
    );
    return read((db) =>
      db
        .query<
          { globalId: number; header: string | null; to: string; url: string },
          [number, string, string]
        >(
          `select b.url, m.global_message_id as globalId, g.message_id_header as header,
                  (select group_concat(ra.address, char(10)) from recipients r
                     join addresses ra on ra.ROWID = r.address where r.message = m.ROWID) as "to"
             from messages m join mailboxes b on b.ROWID = m.mailbox
             join addresses a on a.ROWID = m.sender join subjects s on s.ROWID = m.subject
             left join message_global_data g on g.ROWID = m.global_message_id
            where m.global_message_id > ? and m.deleted = 0 and lower(a.address) = ?
              and coalesce(m.subject_prefix, '') || s.subject = ? order by m.ROWID`
        )
        .all(after, (d.from ?? "").toLowerCase(), d.subject ?? "")
        .find((r) => {
          const box = parseMailboxUrl(r.url);
          return (
            box !== null &&
            !isSkippedMailbox(r.url) &&
            !UNSENT.test(box.path.join("/").normalize("NFC")) &&
            wanted.symmetricDifference(new Set(normalizedRecipientsOf(r.to)))
              .size === 0
          );
        })
    );
  };
  const confirmed = async (d: Outgoing, after: number) => {
    const end = performance.now() + confirmMsOf(d, confirmMs);
    for (;;) {
      const copy = sentCopy(d, after);
      if (copy) {
        return mailIdOf(normalizeMessageId(copy.header) || copy.globalId);
      }
      if (performance.now() > end) {
        throw mayHaveGone(
          "Mail didn't show it as sent in time: look in Mail's Sent and Outbox"
        );
      }
      await Bun.sleep(pollMs);
    }
  };
  const problemOf = (d: Outgoing): string | undefined => {
    const { from = "", onMessage, subject = "", to = "" } = d;
    const cannot = takesProblemOf(d, TAKES);
    if (cannot !== undefined) {
      return cannot;
    }
    if (from === "" || to === "" || subject === "") {
      return "a mail needs `from`, `to` and `subject`";
    }
    if (sizeOf(d) > MAIL_APP_FILES_MAX) {
      return `a mail's files are at most ${MAIL_APP_FILES_MAX / 1e6} MB together`;
    }
    if (!addresses().includes(from.toLowerCase())) {
      return `${from} isn't one of his mail addresses`;
    }
    if (![...addressesIn(to), ...addressesIn(d.cc)].every(isMailAddress)) {
      return "`to` and `cc` are addresses separated by commas";
    }
    return onMessage === undefined || repliedTo(onMessage)
      ? undefined
      : `Mail has no message ${onMessage} to reply to`;
  };
  return {
    block: () => Promise.resolve(undefined),
    holds: () => [],
    limitMs: (d) => handOverMs(d) + confirmMsOf(d, confirmMs),
    refusal: (d) => Promise.resolve(problemOf(d)),
    send: async (d, _txn, onHanded, onBody) => {
      const { from = "", onMessage, subject = "", text = "" } = d;
      const on = onMessage === undefined ? undefined : repliedTo(onMessage);
      if (onMessage !== undefined && !on) {
        throw notSent(`Mail has no message ${onMessage} to reply to`);
      }
      let folder: string | undefined;
      /** What comes before Mail is told: whatever fails here, nothing went. */
      const prepare = async () => {
        await mkdir(staging, { recursive: true });
        folder = await mkdtemp(join(staging, "mail-"));
        return {
          after: lastMail(),
          paths: await stage(d.files ?? [], folder),
        };
      };
      try {
        const { after, paths } = await prepare().catch((error: unknown) => {
          throw notSent(errorOf(error).error, { cause: error });
        });
        onBody?.(text);
        checkHandedOver(
          await run(
            [
              "osascript",
              "-e",
              MAIL_APP_SEND_SCRIPT,
              from,
              subject,
              text,
              addressesIn(d.to).join("\n"),
              addressesIn(d.cc).join("\n"),
              on?.account ?? "",
              on?.mailbox ?? "",
              String(on?.row ?? ""),
              on?.header ?? "",
              ...paths,
            ],
            handOverMs(d)
          )
        );
        onHanded?.();
        return [await confirmed(d, after)];
      } finally {
        if (folder !== undefined) {
          await rm(folder, { force: true, recursive: true });
        }
      }
    },
    takes: () => TAKES,
  };
}

/**
 * The send path of Apple Mail's source: a Google address gog holds goes by `gmail`, any other account Mail has by
 * `mail`. A draft whose card showed formatting goes by Gmail alone, as Mail's script takes plain text.
 */
export function eitherMailSend(
  gmail: SendPath,
  mail: SendPath,
  {
    google = readGoogleAccounts,
    latestGoogle = latestGoogleAccounts,
    mailAddresses = readMailAddressesOrNone,
  } = {}
): SendPath {
  const pathOf = (d: Pick<Outgoing, "formatting" | "from">) => {
    const from = (d.from ?? "").toLowerCase();
    return (d.formatting?.length ?? 0) > 0 ||
      !mailAddresses().includes(from) ||
      latestGoogle().some((a) => a.valid && a.address.toLowerCase() === from)
      ? gmail
      : mail;
  };
  return {
    ...gmail,
    limitMs: (d) => pathOf(d).limitMs(d),
    refusal: async (d) => {
      await google();
      return await pathOf(d).refusal(d);
    },
    send: async (d, ...rest) => {
      await google();
      return await pathOf(d).send(d, ...rest);
    },
    takes: (chat, from) => pathOf({ from }).takes(chat),
  };
}
