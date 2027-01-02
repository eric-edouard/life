// Canonical parsers every adapter composes: Apple time, phone digits, mail addresses and Message-IDs, MIME, ids, accounts.
import { existsSync } from "node:fs";

import type { SourceFile } from "../../records/source";

export const APPLE_EPOCH_S = 978_307_200;
export const fromAppleS = (s: number) => new Date((s + APPLE_EPOCH_S) * 1000);
export const toAppleS = (ms: number) => ms / 1000 - APPLE_EPOCH_S;
export const DIRECTION_MARKS = /[\u200E\u200F\u202A-\u202E\u2066-\u2069]/g;
/** A message's words without the line WhatsApp's bridge writes over what was forwarded: no words of the message's. */
export const withoutForwardedLine = (text: string) =>
  text.replace(/^↷ Forwarded\n\n/u, "");
export const stripDirectionMarks = (s: string) =>
  s.replace(DIRECTION_MARKS, "");
export const PHONE_MARKS = /[\s().-]/g;
export const PHONE_WRITTEN = /^\+?[\d\s().-]+$/;
const MAIL_ADDRESS = /^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/;
export const isMailAddress = (handle: string) => MAIL_ADDRESS.test(handle);
const MAIL_ADDRESSES = /[^\s<>,;"]+@[^\s<>,;"]+/g;
export const extractMailAddresses = (...headers: (string | undefined)[]) =>
  headers.join(",").toLowerCase().match(MAIL_ADDRESSES) ?? [];
export const normalizeMessageId = (header: string | null | undefined) =>
  (header ?? "").trim().replaceAll(/^<|>$/g, "");
export const normalizedRecipientsOf = (raw: string | null | undefined) =>
  (raw ?? "")
    .toLowerCase()
    .split("\n")
    .map((s) => s.trim())
    .filter(Boolean);

/** Whether `recipients` (one address a line, as Mail and the Gmail archive keep them) holds any of `addresses`, case aside. */
export const isSentToAny = (
  recipients: string | null,
  addresses: readonly string[]
) => {
  const to = new Set(normalizedRecipientsOf(recipients));
  return addresses.some((a) => to.has(a.toLowerCase()));
};

/** Resolves a file's MIME type, falling back from missing/generic `application/octet-stream` to its filename/path type. */
export const fileMimeOf = (
  mime: string | null | undefined,
  ...fallbacks: (string | null | undefined)[]
) => {
  if (
    mime !== null &&
    mime !== undefined &&
    mime !== "" &&
    mime !== "application/octet-stream"
  ) {
    return mime;
  }
  const fallback = fallbacks.find(
    (f): f is string => f !== null && f !== undefined && f !== ""
  );
  return Bun.file(fallback ?? "").type;
};

/** One Contacts record, whole (shared by Apple Contacts and Google Contacts). */
export interface Contact {
  addresses: string[];
  birthday: string | null;
  /** The city of each of `addresses`, by its line, where the card has one of its own (Google's cards here have none). */
  cities?: Record<string, string>;
  company: string | null;
  handles: string[];
  id: string;
  labels: Record<string, string>;
  name: string | null;
  profiles: string[];
  related: { label: string | null; name: string }[];
  work: string | null;
}

/** One of his mail accounts: the address its mail carries and every address of it, aliases included. */
export interface OwnMailAccount {
  address: string;
  addresses: string[];
}

/** The account `address` is one of, by its address (`SourceEvent.account`): the account it names first, else one it is an alias of; any case. */
export function accountOf(
  address: string,
  accounts: readonly OwnMailAccount[]
) {
  const x = address.toLowerCase();
  return (
    accounts.find((a) => a.address === x) ??
    accounts.find((a) => a.addresses.includes(x))
  )?.address;
}

/** His accounts as an agent reads them: each one's addresses, aliases joined by "or". */
export const accountsLineOf = (accounts: readonly OwnMailAccount[]) =>
  accounts.map((a) => a.addresses.join(" or ")).join(", ") || "none";

/**
 * The parts of a read id `<source>:<chat>/<id>` (`archivedMessageId`): its chat key and the id in it. A chat key holds no
 * `/` (a room, a JID, an export's `export:<hex>`); an id may (a WhatsApp export row's `export:<hex>/<ms>/<n>`).
 * `atLastSlash`: the chat ends at the last `/` (a source's `idParts`); outside `sources/` read it by name through
 * `idPartsOfSource` (`memory/units/sources.ts`; a reader cannot import the registry).
 */
export const idPartsOf = (source: string, id: string, atLastSlash = false) => {
  const at = atLastSlash
    ? id.lastIndexOf("/")
    : id.indexOf("/", source.length + 1);
  return id.startsWith(`${source}:`) && at > source.length + 1
    ? { chat: id.slice(source.length + 1, at), key: id.slice(at + 1) }
    : undefined;
};

/** The RFC Message-ID of an Apple Mail id (`mail:<Message-ID>`); none for any other id, a Gmail one included. */
export const messageIdOfAppleMail = (id: string) =>
  id.startsWith("mail:") ? id.slice(5) : undefined;

/** The Gmail API id of a `gmail:<id>` send id; none for any other id. */
export const gmailIdOf = (id: string) =>
  id.startsWith("gmail:") ? id.slice(6) : undefined;

/**
 * The RFC Message-ID an id `read` gives names: Mail's `mail:<Message-ID>`, or a Gmail message's
 * `gmail:<thread>/<Message-ID>` (a thread's own id holds no `/`); none for another id.
 */
export const messageIdOfMail = (id: string) => {
  const mail = messageIdOfAppleMail(id);
  if (mail !== undefined) {
    return mail;
  }
  const gmail = id.startsWith("gmail:") ? id.slice(6) : "";
  const at = gmail.indexOf("/");
  return at > 0 ? gmail.slice(at + 1) : undefined;
};

/** Merges active Gmail accounts with Mail.app accounts so active addresses keep their aliases without duplicating across accounts. */
export function mergeOwnMailAccounts(
  active: readonly string[],
  fromMail: readonly { address?: string; addresses: readonly string[] }[]
): OwnMailAccount[] {
  const read = [...new Set(active.map((a) => a.toLowerCase()))];
  const mail = fromMail.map((a) => ({
    address: a.address?.toLowerCase(),
    addresses: a.addresses.map((x) => x.toLowerCase()),
  }));
  const own = (address: string, addresses: string[]): OwnMailAccount => ({
    address,
    addresses: addresses.filter((x) => x === address || !read.includes(x)),
  });
  return [
    ...read.map((a) =>
      own(a, mail.find((m) => m.address === a)?.addresses ?? [a])
    ),
    ...mail.flatMap((m) =>
      m.address !== undefined && m.address !== "" && !read.includes(m.address)
        ? [own(m.address, m.addresses)]
        : []
    ),
  ];
}

/** Whether an item is in a `read`'s window: from `since` on, before `before`. */
export const isWithin = (since: Date, before?: Date) => {
  const from = since.toISOString();
  const to = before?.toISOString();
  return (item: { at: string }) =>
    item.at >= from && (to === undefined || item.at < to);
};

/** Default SQL LIMIT for `incoming` arrival queries (`MAX_PAGE + 1` so `events.ts` detects cut pages without reading unbounded backlogs). */
export const INCOMING_LIMIT = 501;

/**
 * A file as every reader makes one: typed by its name or path when the source gives no type (or only "bytes", as mail
 * often types a PDF), `path` only if it is there.
 */
export const sourceFile = (f: {
  mime?: string | null;
  name?: string | null;
  path?: string | null;
  ref: string;
}): SourceFile => ({
  mime: fileMimeOf(f.mime, f.name, f.path),
  ...(f.name !== null && f.name !== undefined && f.name !== ""
    ? { name: f.name }
    : {}),
  ...(f.path !== null &&
  f.path !== undefined &&
  f.path !== "" &&
  existsSync(f.path)
    ? { path: f.path }
    : {}),
  ref: f.ref,
});
