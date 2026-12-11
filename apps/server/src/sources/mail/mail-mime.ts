import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { htmlTextOf } from "../../core/html-text";
import type { SourceFile } from "../../records/source";
import { sourceFile } from "../shared/normalize";
import { parseMailboxUrl } from "./mail-lookup";

// RFC 822 / MIME / .emlx parsing for Apple Mail and Gmail raw message parts.

const BLANK_LINE = /\r?\n\r?\n/;
const LEADING_BLANK_LINE = /^\r?\n\r?\n/;
const LEADING_NEWLINE = /^\r?\n/;
const FOLDED = /\r?\n[ \t]+/g;
const NEWLINE = /\r?\n/;

interface Part {
  body: string; // raw bytes as latin1
  headers: Map<string, string>;
}

function splitPart(raw: string): Part {
  const cut = raw.search(BLANK_LINE);
  const head = cut < 0 ? raw : raw.slice(0, cut);
  const body = cut < 0 ? "" : raw.slice(cut).replace(LEADING_BLANK_LINE, "");
  const list: [string, string][] = [];
  for (const line of head.replace(FOLDED, " ").split(NEWLINE)) {
    const i = line.indexOf(":");
    if (i > 0) {
      list.push([
        line.slice(0, i).trim().toLowerCase(),
        line.slice(i + 1).trim(),
      ]);
    }
  }
  return { body, headers: new Map(list) };
}

const EXTENDED = /^([^']*)'[^']*'(.*)$/;

/**
 * A header parameter, also when RFC 2231 split it (`name*0=…; name*1=…`) or percent-encoded it
 * (`name*=utf-8''R%C3%A9cap.pdf`, the first part `name*0*=`).
 */
function param(header: string, name: string) {
  const single = header.match(new RegExp(`${name}\\s*=\\s*"?([^";]+)"?`, "i"));
  const parts = [
    ...header.matchAll(
      new RegExp(`${name}\\*(\\d*)(\\*?)\\s*=\\s*"?([^";]+)"?`, "gi")
    ),
  ];
  const value = parts.map((m) => m[3]).join("");
  // Percent-encoded when the first part is `name*=` or `name*0*=`: quoted-printable with % for = (it has no bare =).
  const [, index, star] = parts[0] ?? [];
  const extended = !index || star ? value.match(EXTENDED) : null;
  if (single || !extended) {
    return single?.[1] ?? (value || undefined);
  }
  return decode(`${extended[2]}`.replaceAll("%", "="), "q", `${extended[1]}`);
}

/** The bytes of `s` in `encoding` (base64 or "b", quoted-printable or "q", else as is). */
function bytesOf(s: string, encoding: string): Buffer {
  if (encoding === "base64" || encoding === "b") {
    return Buffer.from(s.replace(/\s+/g, ""), "base64");
  }
  if (encoding === "quoted-printable" || encoding === "q") {
    return Buffer.from(
      s
        .replace(/[=]\r?\n/g, "")
        .replace(/[=]([0-9A-Fa-f]{2})/g, (_, h: string) =>
          String.fromCharCode(Number.parseInt(h, 16))
        ),
      "latin1"
    );
  }
  return Buffer.from(s, "latin1");
}

/** The text of `s` in `encoding` (as `bytesOf`) and `charset`. */
function decode(s: string, encoding: string, charset: string): string {
  const bytes = bytesOf(s, encoding);
  try {
    return new TextDecoder(charset as Bun.Encoding).decode(bytes);
  } catch {
    return new TextDecoder().decode(bytes);
  }
}

const decodeBody = ({ body, headers }: Part) =>
  decode(
    body,
    (headers.get("content-transfer-encoding") ?? "").toLowerCase(),
    param(headers.get("content-type") ?? "", "charset") ?? "utf-8"
  );

const ENCODED_WORD = /[=]\?([^?]+)\?([bq])\?([^?]*)\?=/gi;
const BETWEEN_WORDS = /\?=\s+=\?/g;
/** A header value with its encoded words decoded (RFC 2047): "=?UTF-8?Q?Cr=C3=A9ation.jpg?=" -> "Création.jpg". */
const decodeWords = (s: string) =>
  s
    .replace(BETWEEN_WORDS, "?==?")
    .replace(ENCODED_WORD, (_, charset: string, b: string, text: string) =>
      decode(text.replaceAll("_", " "), b.toLowerCase(), charset)
    );

/** The parts inside a multipart part, or null when it isn't one. */
function childrenOf(part: Part): Part[] | null {
  const type = (part.headers.get("content-type") ?? "text/plain").toLowerCase();
  if (!type.startsWith("multipart/")) {
    return null;
  }
  const boundary = param(part.headers.get("content-type") ?? "", "boundary");
  return boundary
    ? part.body
        .split(`--${boundary}`)
        .slice(1)
        .filter((c) => !c.startsWith("--"))
        .map((c) => splitPart(c.replace(LEADING_NEWLINE, "")))
    : [];
}

/** The best text body of a MIME part: text/plain first, else stripped text/html. */
function textOf(part: Part): { html: boolean; text: string } | null {
  const type = (part.headers.get("content-type") ?? "text/plain").toLowerCase();
  const parts = childrenOf(part);
  if (parts) {
    const children = parts
      .map(textOf)
      .filter((t): t is { html: boolean; text: string } => !!t?.text.trim());
    // A partial .emlx can keep an empty text/plain next to the full HTML.
    return children.find((t) => !t.html) ?? children[0] ?? null;
  }
  if (
    (part.headers.get("content-disposition") ?? "").startsWith("attachment")
  ) {
    return null;
  }
  if (type.startsWith("text/plain")) {
    return { html: false, text: decodeBody(part) };
  }
  if (type.startsWith("text/html")) {
    return { html: true, text: htmlTextOf(decodeBody(part)) };
  }
  return null;
}

/**
 * The files in a MIME part of message `id`, kept at `emlx`: every leaf that names one, cited by its part number as IMAP
 * gives it ("2", "2.1"). A part a partial .emlx left out is in Mail's Attachments folder, when Mail downloaded it.
 */
function filesOf(part: Part, emlx: string, id: string, at = ""): SourceFile[] {
  const parts = childrenOf(part);
  if (parts) {
    return parts.flatMap((p, i) =>
      filesOf(p, emlx, id, at ? `${at}.${i + 1}` : `${i + 1}`)
    );
  }
  const type = part.headers.get("content-type") ?? "";
  const named =
    param(part.headers.get("content-disposition") ?? "", "filename") ??
    param(type, "name");
  if (!named) {
    return [];
  }
  const name = decodeWords(named);
  const section = at || "1";
  // <rowid>.emlx or <rowid>.partial.emlx
  const rowid = basename(emlx).split(".")[0] ?? "";
  const saved = join(dirname(dirname(emlx)), "Attachments", rowid, section);
  return [
    sourceFile({
      mime: type.split(";")[0]?.trim().toLowerCase(),
      name,
      path: part.body.trim() ? emlx : join(saved, name),
      ref: `${id}#${section}`,
    }),
  ];
}

/** The bytes of the file `ref` cites (`mail:<Message-ID>#<part>`, as `filesOf` makes it) in the .emlx at `emlx`, if it is there. */
export const emlxPart = (emlx: string, ref: string) =>
  mimePart(rfc822(readFileSync(emlx)), ref.slice(ref.lastIndexOf("#") + 1));

/** The bytes of the part at `section` ("2", "2.1": IMAP's numbering) of the raw message `raw` (latin1), if it is there. */
export function mimePart(raw: string, section: string) {
  let part: Part | undefined = splitPart(raw);
  for (const i of section.split(".")) {
    const parts: Part[] | null = childrenOf(part);
    // A message that is not multipart is its own part 1.
    if (parts || i !== "1") {
      part = parts?.[Number(i) - 1];
    }
    if (!part) {
      return;
    }
  }
  return bytesOf(
    part.body,
    (part.headers.get("content-transfer-encoding") ?? "").toLowerCase()
  );
}

/** Where a reply's quoted history starts: `On … wrote:`, `Le … a écrit :` (Gmail, Apple Mail), Outlook's `Original Message`. */
const QUOTED = /^(?:On .+ wrote:|Le .+ a écrit ?:|-+ ?Original Message ?-+)$/im;

/**
 * A message's own words, whole: the history it quotes is left out (the thread's earlier messages are read as
 * themselves), a forward kept. ponytail: a reply header wrapped over two lines keeps its quote.
 */
export function ownWordsOf(text: string) {
  const at = text.search(QUOTED);
  return (at < 0 ? text : text.slice(0, at))
    .split("\n")
    .filter((l) => !l.startsWith(">"))
    .join("\n")
    .trim();
}

/** HTML document or layout markup in a raw mail body (as `gog gmail get` stores HTML-only mail). */
const HTML_MAIL = /<(?:!doctype\s+html|html|head|style|body|table|div)\b/iu;

/**
 * A mail's own readable words: strips HTML when present, collapses extra spaces and blank lines, and drops quoted
 * reply history (`ownWordsOf`). Shared by Apple Mail (`wordsOf`) and Gmail (`readGmail`).
 */
export const mailWordsOf = (text: string): string => {
  const plain = HTML_MAIL.test(text) ? htmlTextOf(text) : text;
  return ownWordsOf(
    plain
      .replace(/[ \t\u00a0]+/gu, " ")
      .replace(/\s*\n\s*/gu, "\n")
      .trim()
  );
};

function wordsOf(message: Part) {
  return mailWordsOf(textOf(message)?.text ?? "");
}

/** The RFC 822 message inside an .emlx file: a byte-length line, the message, then a plist. */
function rfc822(file: Buffer) {
  const newline = file.indexOf(10);
  const length = Number.parseInt(file.subarray(0, newline).toString(), 10);
  return file.subarray(newline + 1, newline + 1 + length).toString("latin1");
}

// Mail keeps message ROWID 123456 at <mailbox>.mbox/<store uuid>/Data/3/2/1/Messages/123456.emlx.
export function emlxPath(
  root: string,
  url: string,
  rowid: number
): string | null {
  const box = parseMailboxUrl(url);
  if (!box) {
    return null;
  }
  const mbox = join(root, box.account, ...box.path.map((p) => `${p}.mbox`));
  if (!existsSync(mbox)) {
    return null;
  }
  const store = readdirSync(mbox).find((d) =>
    existsSync(join(mbox, d, "Data"))
  );
  if (!store) {
    return null;
  }
  const thousands = Math.floor(rowid / 1000);
  const digits = thousands ? [...String(thousands)].reverse() : [];
  const dir = join(mbox, store, "Data", ...digits, "Messages");
  return (
    [`${rowid}.emlx`, `${rowid}.partial.emlx`]
      .map((f) => join(dir, f))
      .find((f) => existsSync(f)) ?? null
  );
}

/**
 * Each message file's text and files, read once per process: a file never changes (a partial one is replaced by the
 * whole one, under another name), so `search` reads only new mail after its first call.
 * Whether a partial message's saved attachment exists is read then too: one Mail downloads later shows at the next
 * process.
 */
// Swap to core's BoundedCache once H2 (#2992) merges (#2998).
const MAX_PARSED_EMLX = 2000;
const parsed = new Map<
  string,
  { date: string | undefined; files: SourceFile[]; words: string }
>();

export function parseEmlx(path: string, id: string) {
  const hit = parsed.get(path);
  if (hit) {
    parsed.delete(path);
    parsed.set(path, hit);
    return hit;
  }
  const message = splitPart(rfc822(readFileSync(path)));
  const read = {
    date: message.headers.get("date"),
    files: filesOf(message, path, id),
    words: wordsOf(message),
  };
  if (parsed.size >= MAX_PARSED_EMLX) {
    const oldest = parsed.keys().next().value;
    if (oldest !== undefined) {
      parsed.delete(oldest);
    }
  }
  parsed.set(path, read);
  return read;
}
