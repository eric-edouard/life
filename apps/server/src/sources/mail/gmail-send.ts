import { constants } from "node:fs";
import { copyFile, mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";

import { z } from "zod";

import { MIN } from "../../core/clock";
import { gogAccessRefusalOf, gogCall } from "../../core/gog";
import { parseJsonWith } from "../../core/json";
import { exec } from "../../core/proc";
import type { Refused } from "../../core/refused";
import { mayHaveGone, notSent } from "../../core/refused";
import type { ChatTakes, Outgoing, SendPath } from "../shared/chat-contract";
import { NO_MESSAGE_ACTS, takesProblemOf } from "../shared/chat-takes";
import { formatMailContent, GMAIL_FORMATTING } from "../shared/format-message";
import { isMailAddress, messageIdOfMail } from "../shared/normalize";
import { readGmailIdOfSent } from "./gmail-archive";
import { readOwnMailAddressesNow } from "./mail";

// Life's mail send: gog's Gmail does it, from an account gog holds (the only places Life names `gogCall("gmail"`,
// `scripts/gates/imports.test.ts`: here, his nightly report to himself in `mail-nightly-report-send.ts`, and the archive's copy,
// which reads, `--readonly`, in `gmail-archive.ts`). A new mail, or a reply in
// the thread of one message of his; never reply-all, a quote, a signature or tracking: the mail is exactly what his card showed.

export interface Run {
  code: number;
  killed: unknown;
  stderr: string;
  stdout: string;
}
export interface Options {
  /** His own mail addresses (`readOwnMailAddressesNow`). */
  addresses?: () => Promise<string[]>;
  /** Runs gog (`gogCall`'s command line and environment). */
  run?: (
    cmd: string[],
    o: { env: Record<string, string | undefined>; timeout: number }
  ) => Promise<Run>;
  /** Where a file is staged for gog: a fresh private folder in it, removed after the send. */
  staging?: string;
}

/** What a Message-ID may hold in a Gmail search: no space, quote, brace, paren or search operator (`|`, `!`, a leading `-`). */
const MESSAGE_ID = /^\w[\w.#$%&'*+/=?^`~@-]*$/;
/** Gmail's own message id format (used when a stored mail lacked an RFC `Message-ID` header). */
const GMAIL_ID = /^[A-Za-z0-9_-]+$/u;
/** Gmail takes 35 MB a message, its encoding included. ponytail: 25 MB of file; raise it if one is ever refused wrongly. */
const FILE_MAX = 25_000_000;
/** What a mail takes besides text: HTML formatting, files, a reply into the thread `onMessage` names; no reaction or mention. */
const TAKES: ChatTakes = {
  ...NO_MESSAGE_ACTS,
  file: true,
  formatting: GMAIL_FORMATTING,
  mentions: false,
  reaction: false,
  reply: true,
};
/** How long gog is given to send: a file takes longer to upload. */
const sendMs = (d: Outgoing) => (d.files ? 3 * MIN : 45_000);
type Lookup = { id?: string; problem?: string | Refused };

const gogSendAnswerSchema = z.object({
  id: z.string().optional(),
  messageId: z.string().optional(),
});
const gogMessageSearchSchema = z.object({
  messages: z.array(z.object({ id: z.string() })).optional(),
});

/** A comma-separated list of addresses, or the one it isn't. */
const addressesIn = (list: string) => list.split(",").map((a) => a.trim());
const isAddresses = (list: string) =>
  addressesIn(list).every((a) => isMailAddress(a));

export const SIGN_IN_AGAIN = "Sign in with Google again";

/** What he does when gog can't act as `account` for Gmail: sign in again, the one way Life signs in (`connectGoogle`). */
export const reauthorize = (account: string, scope = false) =>
  `${SIGN_IN_AGAIN} for ${account}${scope ? " and tick every box" : ""}`;

const wasKilled = (r: Run) => Boolean(r.killed);
const accountRefusal = (r: Run, from: string) => {
  const reason = gogAccessRefusalOf(r);
  if (!reason) return undefined;
  return notSent(reauthorize(from, reason === "google_scope"), {
    reason: "google_sign_in",
  });
};

const lookupFailed = (r: Run, from: string) =>
  accountRefusal(r, from) ??
  notSent(`Life couldn't check ${from}'s Gmail. Try again`);

// gog 0.48 retries a POST after a server error (internal/googleapi/transport.go).
// Only its last response reaches --json. Capture the full diagnostic stream privately,
// never log it, and fail closed if the pinned transport's diagnostics are missing.
export const GMAIL_SEND = ["send", "--verbose=true"] as const;
const hasSingleOutcome = (r: Run) =>
  r.stderr.includes(
    'level=DEBUG msg="creating client options with custom scopes"'
  ) && !r.stderr.includes("server error, retrying");

/** gog's answer to the send: the sent id, or `not sent` (gog didn't start, or can't act for the account) or `may have gone`. */
export function answerOf(r: Run, from: string) {
  if (!wasKilled(r) && r.code === -1) {
    throw notSent("Life couldn't start Gmail sending on your computer");
  }
  if (wasKilled(r) || r.code !== 0) {
    throw (
      (hasSingleOutcome(r) ? accountRefusal(r, from) : undefined) ??
      mayHaveGone("Gmail didn't confirm this was sent. Check Sent in Gmail")
    );
  }
  // It went (exit 0): an answer that isn't JSON, or holds no id, still counts as sent.
  let out: { id?: string; messageId?: string } = {};
  try {
    out = gogSendAnswerSchema.parse(JSON.parse(r.stdout || "{}"));
  } catch {
    // no id came back
  }
  const id = out.messageId ?? out.id;
  return id !== undefined && id !== ""
    ? `gmail:${id}`
    : "gmail: no id came back";
}

/**
 * The send path of mail through gog's Gmail (`Descriptor.send`). It returns the sent message's Gmail id as gog's JSON
 * gives it, not Life's `mail:<Message-ID>` (gog's answer holds no RFC id; Mail's copy has its own id later).
 */
export function gmailSend({
  addresses = readOwnMailAddressesNow,
  run = (cmd, o) => exec(cmd, o),
  staging = tmpdir(),
}: Options = {}): SendPath {
  const gog = (account: string, args: string[], timeout = MIN) => {
    const [cmd, { env }] = gogCall("gmail", account, args);
    return run(cmd, { env, timeout });
  };
  const lookupByGmailId = async (
    from: string,
    rfc: string,
    onMessage: string
  ): Promise<Lookup> => {
    const direct = await gog(from, ["get", rfc, "--format=minimal"]);
    if (!wasKilled(direct) && direct.code === 0) {
      return { id: rfc };
    }
    if (wasKilled(direct) || direct.code !== 5) {
      return { problem: lookupFailed(direct, from) };
    }
    return { problem: `${from}'s Gmail has no message ${onMessage}` };
  };
  const parseSearchId = (stdout: string, from: string): Lookup => {
    try {
      return {
        id: parseJsonWith(
          stdout || "{}",
          gogMessageSearchSchema,
          "gog gmail search"
        ).messages?.[0]?.id,
      };
    } catch {
      return {
        problem: notSent(`Life couldn't check ${from}'s Gmail. Try again`),
      };
    }
  };
  const resolveReplyId = (
    from: string,
    rfc: string,
    onMessage: string,
    stdout: string
  ): Promise<Lookup> => {
    const parsed = parseSearchId(stdout, from);
    if (parsed.problem !== undefined || parsed.id !== undefined) {
      return Promise.resolve(parsed);
    }
    return GMAIL_ID.test(rfc)
      ? lookupByGmailId(from, rfc, onMessage)
      : Promise.resolve({
          problem: `${from}'s Gmail has no message ${onMessage}`,
        });
  };
  /** Proves gog holds `from` with Gmail by a read, and finds the Gmail id of the message replied to: `id` is undefined without one. */
  const lookup = async (d: Outgoing): Promise<Lookup> => {
    const from = d.from ?? "";
    const onMessage = d.onMessage ?? "";
    const rfc = onMessage ? messageIdOfMail(onMessage) : undefined;
    if (
      onMessage !== "" &&
      (rfc === undefined || rfc === "" || !MESSAGE_ID.test(rfc))
    ) {
      return { problem: "`onMessage` isn't a mail's id (`mail:<Message-ID>`)" };
    }
    const r = await gog(from, [
      "messages",
      "search",
      rfc !== undefined && rfc !== "" ? `rfc822msgid:${rfc}` : "in:sent",
      "--max=1",
      "--ids-only",
    ]);
    if (wasKilled(r) || r.code !== 0) {
      return { problem: lookupFailed(r, from) };
    }
    return rfc !== undefined && rfc !== ""
      ? await resolveReplyId(from, rfc, onMessage, r.stdout)
      : {};
  };
  return {
    block: () => Promise.resolve(undefined),
    holds: () => [],
    // Two lookups of up to gog's minute each (the refusal asked again, then the send's own), then the send.
    limitMs: (d) => 2 * MIN + sendMs(d),
    messageIdOf: (_chat, id) => readGmailIdOfSent(id),
    refusal: async (d) => {
      const cannot = takesProblemOf(d, TAKES);
      if (cannot !== undefined && cannot !== "") {
        return cannot;
      }
      if (
        d.from === undefined ||
        d.from === "" ||
        d.to === undefined ||
        d.to === "" ||
        d.subject === undefined ||
        d.subject === ""
      ) {
        return "a mail needs `from`, `to` and `subject`";
      }
      if ((d.files ?? []).reduce((n, f) => n + f.size, 0) > FILE_MAX) {
        return `a mail's files are at most ${FILE_MAX / 1e6} MB together`;
      }
      if (!(await addresses()).includes(d.from.toLowerCase())) {
        return `${d.from} isn't one of his mail addresses`;
      }
      if (
        !(
          isAddresses(d.to) &&
          (d.cc === undefined || d.cc === "" || isAddresses(d.cc))
        )
      ) {
        return "`to` and `cc` are addresses separated by commas";
      }
      return (await lookup(d)).problem;
    },
    send: async (d, _txn, onHanded, onBody) => {
      const found = await lookup(d);
      if (found.problem !== undefined) {
        throw typeof found.problem === "string"
          ? notSent(found.problem)
          : found.problem;
      }
      const from = d.from ?? "";
      const files = d.files ?? [];
      const folder =
        files.length > 0
          ? await mkdtemp(join(staging, "life-mail-"))
          : undefined;
      try {
        const attach: string[] = [];
        if (folder !== undefined) {
          for (const [i, file] of files.entries()) {
            // Each in a folder of its own: two files of one name never overwrite each other.
            const path = join(
              folder,
              String(i),
              basename(file.name).replaceAll(",", "_")
            );
            await mkdir(dirname(path));
            await copyFile(file.path, path, constants.COPYFILE_FICLONE);
            attach.push(`--attach=${path}`);
          }
        }
        const formatted = formatMailContent(
          d.text ?? "",
          d.preserveLiteral ?? true
        );
        if (d.text !== undefined) {
          onBody?.(formatted.text);
        }
        const r = await gog(
          from,
          [
            ...GMAIL_SEND,
            `--to=${d.to}`,
            ...(d.cc !== undefined && d.cc !== "" ? [`--cc=${d.cc}`] : []),
            `--from=${from}`,
            `--subject=${d.subject}`,
            `--body=${formatted.text}`,
            ...(formatted.html !== undefined
              ? [`--body-html=${formatted.html}`]
              : []),
            ...(found.id !== undefined && found.id !== ""
              ? [`--reply-to-message-id=${found.id}`]
              : []),
            ...attach,
          ],
          sendMs(d)
        );
        if (!wasKilled(r) && r.code === 0) {
          onHanded?.();
        }
        return [answerOf(r, from)];
      } finally {
        if (folder !== undefined) {
          await rm(folder, { force: true, recursive: true });
        }
      }
    },
    takes: () => TAKES,
  };
}
