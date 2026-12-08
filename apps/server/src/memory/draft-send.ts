import { realpath, stat } from "node:fs/promises";
import { basename } from "node:path";
import { clock, DAY, readEndOf } from "../core/clock";
import { digest } from "../core/hash";
import { log } from "../core/log";
import { errorOf } from "../core/log-line";
import type { SourceName } from "../core/names";
import { redact } from "../core/redact";
import { refuseOutwardInCopy } from "../core/replay";
import type { SourceEvent, SourceFile } from "../records/source";
import { ME } from "../records/truth";
import { takesWordsOf } from "../sources/chat-takes";
import type { Descriptor, SendPath, SentMail } from "../sources/contract";
import { isMailAddress } from "../sources/gmail";
import { messageIdOfMail } from "../sources/mail-lookup";
import { directOf } from "./closeness";
import { sentIdsOf } from "./decisions/agent-question-lines";
import {
  draftProblemOf,
  forwardDigestOf,
  isOneEmoji,
  isSendable,
  type MessageDraft,
  type RecentMessage,
  type StoredDraft,
} from "./draft";
import {
  isChat,
  never,
  outgoingOf,
  readVerifiedFile,
  STEP,
} from "./draft-send-parts";
import { findMessageIn } from "./message-by-id";
import { fileKindOf, messageWordsOf } from "./message-files";
import { OWNER } from "./read-truth";
import { parseRef } from "./refs";
import { enabledSources, sourceOf } from "./sources";
import { oneLineOf, speakerOf } from "./units";
import { type People, readPeople } from "./who";

// A card's draft, sent (.claude/rules/acts-and-sends.md, "Life sends only…"): which chat a draft names and what of it the chat takes, checked
// and stamped when the card is asked, and the send itself, on his answer to its outgoing option (`answerAgentQuestion`, the
// only caller of `sendDraft`). A source sends through its send path (`Descriptor.send`).

/** How far back a draft's chat is looked for. ponytail: a chat silent for a year is unknown; widen it if one bites. */
const KNOWN_FOR = 365 * DAY;

/** How far back his card shows a chat's last messages (`recent`), and how many. */
const RECENT_FOR = 90 * DAY;
const RECENT = 3;

/** A recent message's file as his card shows it: its kind, its name, its size when it is on this Mac. */
const recentFileOf = async (f: SourceFile) => {
  const size = f.path
    ? await stat(f.path).then(
        (x) => x.size,
        () => undefined
      )
    : undefined;
  return {
    kind: fileKindOf(f.mime),
    name: redact(f.name ?? basename(f.path ?? f.ref)),
    ...(size === undefined ? {} : { size }),
  };
};

/**
 * The last messages before a card is asked, as his card shows them above the draft (`recent`), oldest first: a chat's
 * last 3 within 90 days, as they stood then (none later, none deleted for everyone), its words and first file; a
 * mail's, the one message it replies to (a thread Mail can't name may mix subjects), its first body line. Redacted
 * like every line Life shows, before any cut.
 */
function recentOf(
  events: SourceEvent[],
  mail: boolean,
  people: People,
  now: Date
): Promise<RecentMessage[]> {
  const since = new Date(now.getTime() - RECENT_FOR).toISOString();
  return Promise.all(
    events
      .filter(
        (e) =>
          (mail || (e.at >= since && e.at <= now.toISOString())) &&
          !(e.phoneCall || e.deleted) &&
          (messageWordsOf(e.text) || e.files?.length)
      )
      .toSorted((a, b) => a.at.localeCompare(b.at))
      .slice(-RECENT)
      .map(async (e) => {
        const words = messageWordsOf(e.text);
        // The body line is chosen, then redacted whole, then cut.
        const text = mail
          ? oneLineOf(redact(bodyOf(words, e.chatName)), 200)
          : redact(words);
        const file = !mail && e.files?.[0];
        return {
          at: e.at,
          ...(file ? { file: await recentFileOf(file) } : {}),
          sender: people.partyOf(speakerOf(e.source, e, people.resolve)),
          ...(text ? { text } : {}),
        };
      })
  );
}

/** A mail's first body line: its text opens with its subject line when it has one. */
const bodyOf = (text: string, subject?: string) => {
  const [first = "", ...rest] = text.split("\n");
  return (
    (subject && first.includes(subject) ? rest : [first, ...rest]).find((l) =>
      l.trim()
    ) ?? ""
  );
};

/**
 * The most a draft's files may weigh together. It is read whole into memory, twice (asked, then sent), and a send with one
 * waits up to 60 s to upload and 60 s to be confirmed: a long upload may outlast the connector's call, and the outcome
 * then lands in `decision.answered` (`sendOnAnswer`, decision-send.ts). ponytail: 100 MB; stream it if a bigger one is ever asked.
 */
const FILE_MAX = 100_000_000;

/** A draft's files as the card stamps them, in order: each read once, its bytes hashed. Throws `Not done: …` for a file it can't carry, or files over `FILE_MAX` together. */
async function stampFiles(paths: string[]) {
  const files: Awaited<ReturnType<typeof stampFile>>[] = [];
  let size = 0;
  for (const path of paths) {
    // biome-ignore lint/performance/noAwaitInLoops: one at a time, each counted against FILE_MAX before the next is read
    const file = await stampFile(path, FILE_MAX - size);
    size += file.stamp.size;
    files.push(file);
  }
  return files;
}

async function stampFile(path: string, room: number) {
  const real = await realpath(path).catch(() => {
    throw new Error(`Not done: no file at ${path}.`);
  });
  const info = await stat(real);
  if (!info.isFile() || info.size > room) {
    throw new Error(
      `Not done: ${path} isn't a file Life can send (regular files of at most ${FILE_MAX / 1e6} MB together).`
    );
  }
  const bytes = await Bun.file(real).bytes();
  return {
    bytes,
    stamp: {
      mime: Bun.file(real).type.split(";")[0] as string,
      name: basename(real),
      path: real,
      sha256: digest("sha256", Buffer.from(bytes), 64),
      size: bytes.length,
    },
  };
}

/** A source whose messages a draft goes into: chat or mail, with its reader. */
type Sending = Descriptor & {
  kind: "chat" | "mail";
  read: (since: Date, before?: Date) => SourceEvent[];
};
const isSending = (s: Descriptor): s is Sending =>
  (s.kind === "chat" || s.kind === "mail") && Boolean(s.read);

interface ChatSource {
  name: string;
  read: (since: Date, before?: Date) => SourceEvent[];
}

/** A send path's raw read of `s` (no deletions applied: it sends exactly what he approved), never past a replayed copy's clock. */
const readRaw = (s: ChatSource, since: Date) => s.read(since, readEndOf());

/** The one chat a draft names on source `s`, and the events read to find it. Throws `Not done: …`. */
async function chatOf(
  draft: MessageDraft,
  s: ChatSource,
  send: SendPath,
  now: Date,
  people: People
) {
  const events = readRaw(s, new Date(now.getTime() - KNOWN_FOR));
  const byKey = events.filter((e) => e.chat === draft.to);
  const [person] = byKey.length ? [] : directOf([draft.to], events, people);
  const chats = send.holds([
    ...new Set((person?.messages ?? byKey).map((e) => e.chat)),
  ]);
  let chat = chats[0] as string;
  let name = events.findLast((e) => e.chat === chat)?.chatName ?? draft.to;
  const opened = chats.length
    ? undefined
    : await send.opens?.(draft.to).catch((e: Error) => {
        throw new Error(
          `Not done: ${s.name} couldn't say whether ${draft.to} exists: ${e.message}.`
        );
      });
  if (opened) {
    // The id beside the name its owner gave himself: his card shows which account it goes to.
    chat = draft.to;
    name = `${opened} (${draft.to})`;
  } else if (chats.length !== 1) {
    throw new Error(
      chats.length
        ? `Not done: ${draft.to} has ${chats.length} chats on ${s.name}: give one as \`to\` (${chats.join(", ")}).`
        : `Not done: no chat of ${draft.to} on ${s.name} that it can send into: give a chat key from \`read_chats\` or a person's name${send.opensHint ? `, or ${send.opensHint}` : ""}.`
    );
  }
  return { chat, events, name };
}

/**
 * Where a draft goes and the message it answers: a chat's (`chatOf`), or a mail's, which has no chat (`to` is
 * addresses) and reads the source only for the message a reply quotes. `there` are the events a mention may name.
 */
async function readWhere(
  draft: MessageDraft,
  s: Sending,
  send: SendPath,
  now: Date
) {
  const mail = s.kind === "mail";
  const people = await readPeople();
  const { chat, events, name } = mail
    ? {
        chat: undefined,
        events: draft.onMessage
          ? readRaw(s, new Date(now.getTime() - KNOWN_FOR))
          : [],
        name: draft.to,
      }
    : await chatOf(draft, s, send, now, people);
  const there = mail ? events : events.filter((e) => e.chat === chat);
  const found = there.find((e) => e.id === draft.onMessage);
  if (draft.onMessage && !found) {
    throw new Error(
      mail
        ? `Not done: \`onMessage\` ${draft.onMessage} isn't a message of ${s.label}: give the id \`search\` cites for that mail, after \`msg:${s.name}|\` (\`read_chats\` reads no mail).`
        : `Not done: \`onMessage\` ${draft.onMessage} isn't a message of ${name}: give an id from \`read_chats\` for that chat.`
    );
  }
  refuseGoneTarget(found, name, now);
  refuseNotHisMessage(draft.replacesMessage, there, name);
  const stranger = draft.mentions?.find(
    (m) => !there.some((e) => !e.fromMe && e.sender === m.sender)
  );
  if (stranger) {
    throw new Error(
      `Not done: ${stranger.sender} never wrote in ${name}: \`mentions\` takes the \`sender\` of a message there.`
    );
  }
  // His own message is `me` (a mail's `sender` stays his address: never read it when `fromMe`); anyone else's is the
  // name his card shows elsewhere (`recent`), never a raw handle.
  const quoted = found && {
    sender: found.fromMe
      ? ME
      : people.partyOf(speakerOf(found.source, found, people.resolve)).name,
    ...(mail && found.chatName ? { subject: redact(found.chatName) } : {}),
    // A reaction's message is shown whole (it is all he sees); a reply's, its first 300 characters.
    text: draft.reaction
      ? redact(messageWordsOf(found.text))
      : redact(messageWordsOf(found.text)).slice(0, 300),
    // Its first file, as a recent message's: a photo sent alone is all there is of it.
    ...(!mail && found.files?.[0]
      ? { file: await recentFileOf(found.files[0]) }
      : {}),
  };
  const shown = mail ? [found].filter((e) => e !== undefined) : there;
  const recent = await recentOf(shown, mail, people, now);
  return { chat, name, quoted, recent };
}

/** His card can't stand on a message its sender took back, nor one dated after it is asked (#807). */
function refuseGoneTarget(
  found: SourceEvent | undefined,
  name: string,
  now: Date
) {
  if (found && (found.deleted || found.at > now.toISOString())) {
    throw new Error(
      `Not done: \`onMessage\` ${found.id} was ${found.deleted ? "deleted for everyone" : "sent after this card"}: pick a message still in ${name}.`
    );
  }
}

/** An edit stands only on his own message still in the chat. */
function refuseNotHisMessage(
  id: string | undefined,
  there: SourceEvent[],
  name: string
) {
  if (id === undefined) {
    return;
  }
  const edited = there.find((e) => e.id === id);
  if (!(edited?.fromMe && !edited.deleted)) {
    throw new Error(
      `Not asked: \`replacesMessage\` ${id} isn't a message of his still in ${name}.`
    );
  }
}

/**
 * A blocked send path as `chatOf` reads it for a draft he copies: every chat the archive read holds, the last one
 * first seen when it holds several (ponytail: first-seen order, not latest written; it only picks the chat his card
 * opens, never one Life sends into), and no chat opened.
 */
const archiveOnlyOf = (send: SendPath): SendPath => ({
  ...send,
  holds: (chats) => chats.slice(-1),
  opens: undefined,
  opensHint: undefined,
});

/**
 * A text draft into a chat whose send path is blocked now (`block`, why): his to copy and send himself, its chat read
 * from the archive alone (the bridge that holds its rooms or opens new ones isn't there), stored with `sendBlocked`, so
 * Life never sends it (`isSendable`). Anything but text needs the bridge: refused, a forward (its digest unchecked
 * here) and an edit (it would be stored as a new message) included.
 */
async function draftToCopyOf(
  draft: MessageDraft,
  s: Sending,
  send: SendPath,
  block: string,
  now: Date
): Promise<StoredDraft> {
  if (
    draft.files ||
    draft.reaction ||
    draft.onMessage ||
    draft.mentions ||
    draft.forwards ||
    draft.replacesMessage
  ) {
    throw new Error(
      `Not done: ${block}, so the draft is his to copy and send himself: text only.`
    );
  }
  const { chat, name, recent } = await readWhere(
    draft,
    s,
    archiveOnlyOf(send),
    now
  );
  const { files: _none, ...fields } = draft;
  return {
    ...fields,
    channel: s.name,
    ...(chat ? { chat } : {}),
    recent,
    sendBlocked: block,
    to: name,
  };
}

/**
 * A forward's draft as its card is asked: the message `forwards` names, copied as it is now (its words, its files'
 * paths on this Mac), what he deleted applied. Refused when it is gone (deleted, by him or for everyone, or no reader
 * finds it), when a file of it isn't on this Mac or sits inside its mail (an `.emlx` path is the whole raw mail), or when it
 * holds nothing to send.
 */
function forwardedOf(
  draft: MessageDraft & { forwards: NonNullable<MessageDraft["forwards"]> },
  sources: Descriptor[]
): MessageDraft {
  const ref = parseRef(draft.forwards.message);
  const message = "error" in ref || ref.kind !== "message" ? undefined : ref;
  const s = sources.find(
    (x) =>
      x.name === message?.source && (x.kind === "chat" || x.kind === "mail")
  );
  const found = s && message && findMessageIn(s, message.message);
  if (!found?.found || found.event.deleted) {
    throw new Error("Not asked: that message was deleted.");
  }
  const files = found.event.files ?? [];
  const away = files.find((f) => !f.path);
  if (away) {
    throw new Error(
      `Not asked: that message's file ${away.name ?? away.ref} isn't on this Mac.`
    );
  }
  // A mail part stored inside its mail has the whole .emlx as its path: sending that path sends the raw mail.
  const inside = files.find((f) => f.path?.endsWith(".emlx"));
  if (inside) {
    throw new Error(
      `Not asked: that message's file ${inside.name ?? inside.ref} is inside its mail, not a file of its own on this Mac.`
    );
  }
  const text = messageWordsOf(found.event.text);
  if (!(text || files.length)) {
    throw new Error(
      "Not asked: that message has no words or files to forward."
    );
  }
  return {
    ...draft,
    ...(text ? { text } : {}),
    ...(files.length ? { files: files.map((f) => f.path as string) } : {}),
  };
}

/**
 * The draft as it is stored when its card is asked: the one chat it names, on the source `channel` names (`to` a chat
 * key there, or a person with exactly one 1:1 chat there the source can send into, else a chat the source can open: a
 * new 1:1 chat by its id), the message it replies to or reacts to, how many people a group holds, the chat's last messages (`recentOf`), its files as read now, the chat's own refusal of
 * anything it can't take. A forward is the message it names, copied now (`forwardedOf`), its digest stamped only when
 * it is still the one his preview showed; an edit names his own message still in the chat. A send path blocked now (its bridge isn't on this Mac) still stores a text draft, its chat read
 * from the archive alone, with `sendBlocked`: his to copy, never sent. Throws `Not done: …` in words the asking agent can fix.
 */
export async function resolveDraft(
  asked: MessageDraft,
  now = clock(),
  sources = enabledSources()
): Promise<StoredDraft> {
  const sending = sources.filter(
    (x): x is Sending => Boolean(x.send) && isSending(x)
  );
  const s = sending.find((x) => x.name === asked.channel);
  if (!s?.send) {
    throw new Error(
      `Not done: a draft's \`channel\` is the source it goes through: one of ${sending.map((x) => x.name).join(", ") || "none on this Mac"}.`
    );
  }
  const problem = draftProblemOf(asked, s.kind === "mail" ? "mail" : "chat");
  if (problem) {
    throw new Error(`Not done: ${problem}.`);
  }
  const draft = asked.forwards
    ? forwardedOf({ ...asked, forwards: asked.forwards }, sources)
    : asked;
  const block = await s.send.block();
  if (block) {
    return draftToCopyOf(draft, s, s.send, block, now);
  }
  const { chat, name, quoted, recent } = await readWhere(draft, s, s.send, now);
  const { files: paths, ...fields } = draft;
  const files = paths ? await stampFiles(paths) : [];
  if (
    draft.forwards &&
    forwardDigestOf(
      draft.text ?? "",
      files.map((f) => f.stamp.sha256)
    ) !== draft.forwards.digest
  ) {
    throw new Error("Not asked: that message changed since you previewed it.");
  }
  const people = chat ? (s.send.people?.(chat) ?? 0) : 0;
  const stored: StoredDraft = {
    ...fields,
    channel: s.name,
    ...(chat ? { chat } : {}),
    ...(people > 2 ? { people } : {}),
    ...(files.length > 0 ? { files: files.map((f) => f.stamp) } : {}),
    ...(quoted ? { quoted } : {}),
    recent,
    to: name,
  };
  const refusal = await s.send.refusal(
    outgoingOf(
      stored,
      files.map((f) => f.bytes)
    )
  );
  if (refusal) {
    throw new Error(`Not done: ${s.label} can't send this: ${refusal}.`);
  }
  return stored;
}

/** A mail he sent, with the source that read it: `msg:<source>|<id>` opens it. */
export type HisMail = SentMail & { source: string };

/** How far back a mail draft's check reads his own mail to its recipients (`readHisMailTo`). */
const HIS_MAIL_DAYS = 14;

/**
 * His own mail to any of a draft's recipients (`to`; never only its `cc`: his everyday mail to someone copied in, like
 * his father, answers nothing) in the last `HIS_MAIL_DAYS`, from every source that
 * reads his sent mail (`readSentTo`: Mail's every account, the Gmail archive's), whichever inbox the draft would go
 * from, newest first, at most `most`; none for a chat draft (a mail draft has a `subject`). Read before a card is asked,
 * so he is never asked to send what he already sent from another inbox (the shop report, 3 Dec 2026), and by the
 * watcher to withdraw an open card he answered himself (`withdrawDraftsAnsweredInChat`). A source that can't read now
 * says nothing.
 */
export function readHisMailTo(
  d: Pick<MessageDraft, "subject" | "to"> | undefined,
  now = clock(),
  sources = enabledSources(),
  most = 3
): HisMail[] {
  const addresses = d?.subject
    ? d.to
        .split(",")
        .map((a) => a.trim())
        .filter(isMailAddress)
    : [];
  if (addresses.length === 0) {
    return [];
  }
  const since = new Date(now.getTime() - HIS_MAIL_DAYS * DAY);
  const end = readEndOf(now)?.toISOString() ?? now.toISOString();
  const found = sources.flatMap((x) => {
    try {
      return x.kind === "mail"
        ? (x.readSentTo?.(addresses, since) ?? []).map((m) => ({
            ...m,
            source: x.name,
          }))
        : [];
    } catch {
      // A mail store it can't read now (no Full Disk Access, no archive yet): it says nothing.
      return [];
    }
  });
  // One mail read by two sources (Mail and the Gmail archive) is one: keyed by its Message-ID.
  return [
    ...new Map(found.map((m) => [messageIdOfMail(m.id) ?? m.id, m])).values(),
  ]
    .filter((m) => m.at <= end)
    .toSorted((a, b) => b.at.localeCompare(a.at))
    .slice(0, most);
}

/**
 * What a draft into `chat` takes, by the send path of each source that holds it (`holds`, `takes`), whatever messages
 * were read; none when no source can send into it, or one can't tell now.
 */
export function chatTakesLinesOf(chat?: string, sources = enabledSources()) {
  const lines = sources.flatMap((s) => {
    try {
      return chat && s.send?.holds([chat]).length
        ? [`${s.label}: ${takesWordsOf(s.send.takes(chat))}`]
        : [];
    } catch {
      // A send path that can't read its store now (Messages without access): it says nothing.
      return [];
    }
  });
  return lines.length > 0 ? [`(${lines.join("; ")})`] : [];
}

type OnStep = (step: string, detail?: Record<string, unknown>) => void;

/**
 * What was written in each card's draft chat (or any chat or mail thread, by its channel and id) after its `since`,
 * oldest first, his own messages too: the one test of "someone wrote since" (the send's refusal, `withdrawDraftsAnsweredInChat`, and an
 * arrival he answered before its wake). None for a draft with no chat (a mail draft has none). Each channel is read
 * once, from its earliest `since`; a chat matches under each of its keys (`keysOf`: a new 1:1 chat's `@lid` too). A
 * channel that can't be read now leaves its cards `undefined` (logged), never the others' (#1845): the send refuses on
 * it, the watcher and the arrivals wait for the next read.
 * ponytail: the archive's copy can trail the network by its copier's interval, so a message written seconds ago may be missed.
 */
export function wroteSince(
  cards: { draft: Pick<StoredDraft, "channel" | "chat">; since: Date }[],
  sources = enabledSources()
) {
  const read = new Map<string | undefined, SourceEvent[] | undefined>(
    sources.filter(isSending).flatMap((s) => {
      const since = cards
        .filter((c) => c.draft.channel === s.name && c.draft.chat)
        .map((c) => c.since.getTime());
      return since.length > 0
        ? [[s.name, readOrLog(s, new Date(Math.min(...since)))] as const]
        : [];
    })
  );
  return cards.map(({ draft, since }) => {
    const events = read.has(draft.channel) ? read.get(draft.channel) : [];
    const keys = events && keysOrLog(draft, sources);
    return keys
      ? events
          ?.filter((e) => keys.has(e.chat) && e.at > since.toISOString())
          .toSorted((a, b) => a.at.localeCompare(b.at))
      : undefined;
  });
}

/** A draft's chat under each of its keys (`keysOf`), or `undefined` when its source can't tell now (logged). */
function keysOrLog(
  draft: Pick<StoredDraft, "channel" | "chat">,
  sources: Descriptor[]
) {
  const send = sources.find((s) => s.name === draft.channel)?.send;
  try {
    return new Set(
      draft.chat ? (send?.keysOf?.(draft.chat) ?? [draft.chat]) : []
    );
  } catch (error) {
    log("source.read", { ...errorOf(error), ok: false, source: draft.channel });
  }
}

/** A source's events since `since`, or `undefined` when it can't be read now (logged). */
function readOrLog(s: ChatSource, since: Date) {
  try {
    return readRaw(s, since);
  } catch (error) {
    log("source.read", { ...errorOf(error), ok: false, source: s.name });
  }
}

/** Everything before the hand-off: the draft as its path takes it, and that path, or why nothing goes (`sendDraft`). */
async function readySend(
  draft: StoredDraft,
  { onStep, since }: { onStep?: OnStep; since: Date },
  sources: Descriptor[]
) {
  const s = sources.find((x) => x.name === draft.channel);
  if (draft.sendBlocked) {
    throw never(
      `Life couldn't send into it when asked (${draft.sendBlocked}): his to copy`
    );
  }
  if (!isSendable(draft)) {
    throw never("the card has no chat to send into");
  }
  if (!s?.send) {
    throw never(s ? `${s.label} doesn't send` : `${draft.channel} is off`);
  }
  const block = await s.send.block();
  if (block) {
    throw new Error(`not sent: ${block}`);
  }
  const bytes: Uint8Array[] = [];
  for (const f of draft.files ?? []) {
    // biome-ignore lint/performance/noAwaitInLoops: one at a time, as they were stamped
    bytes.push(await readVerifiedFile(f));
  }
  const outgoing = outgoingOf(draft, bytes);
  const refusal =
    draft.reaction && !isOneEmoji(draft.reaction)
      ? "a reaction is one emoji"
      : await s.send.refusal(outgoing);
  if (refusal) {
    throw never(refusal);
  }
  if (isChat(s)) {
    const [read] = wroteSince([{ draft, since }], [s]);
    if (!read) {
      throw new Error(
        `not sent: ${s.label} can't be read now to check no one wrote in ${draft.to} since this card was asked`
      );
    }
    const wrote = read.at(-1);
    if (wrote) {
      throw Object.assign(
        new Error(
          `not sent: someone wrote in ${draft.to} since this card was asked`
        ),
        {
          wrote: {
            at: wrote.at,
            by: wrote.fromMe ? (await readPeople()).nameOf(OWNER) : draft.to,
            text: oneLineOf(redact(wrote.text), 120),
          },
        }
      );
    }
    onStep?.(STEP.chatChecked);
  }
  return { outgoing, path: s.send };
}

/**
 * Sends a stored draft once per `txn` (its decision's id, `<id>.v<n>` once an answer of his was voided, `answerRevisionOf`; `.<i>` after it for a batch's later drafts), exactly as the card showed it: a file's bytes are read now and
 * must hash to its stamp, and a chat nobody wrote in since `since` (the card's asking, or his last attempt that went
 * nowhere; his own messages count) else nothing goes. `onStep` hears `chat_checked` (a chat only), `handed` (the
 * network took it) and `confirmed` (with its event ids). Returns the sent messages' ids, in order (Life's own where the path knows them). Throws why not:
 * anything that fails before the hand-off is `not sent:` (nothing left), whatever it says.
 */
export async function sendDraft(
  draft: StoredDraft,
  txn: string,
  steps: { onStep?: OnStep; since: Date },
  sources = enabledSources()
) {
  const sent = (outcome: string) =>
    log("draft.send", {
      channel: draft.channel,
      id: txn,
      ok: outcome === "sent",
      outcome,
    });
  try {
    refuseOutwardInCopy("a send");
    const { outgoing, path } = await readySend(draft, steps, sources).catch(
      (e: Error) => {
        throw e.message.startsWith("not sent:")
          ? e
          : new Error(`not sent: ${e.message}`);
      }
    );
    const ids = await path.send(outgoing, txn, () =>
      steps.onStep?.(STEP.handed)
    );
    sent("sent");
    steps.onStep?.(STEP.confirmed, sentIdsOf(ids));
    return ids;
  } catch (e) {
    // Its class only (the error's words name the chat): anything but `not sent:` may have gone, as the app shows it.
    sent(
      (e as Error).message.startsWith("not sent:")
        ? "not sent"
        : "may have gone"
    );
    throw e;
  }
}

/** The send path of `draft`'s channel, when it can delete what it sent (`SendPath.unsend`). */
const unsendingOf = (draft: StoredDraft, sources: Descriptor[]) => {
  const path = sources.find((x) => x.name === draft.channel)?.send;
  return path?.unsend && path.unsendLine
    ? { unsend: path.unsend, unsendLine: path.unsendLine }
    : undefined;
};

/** What the other side will see when his Undo deletes the message `eventId`, sent at `sentAt`, now; none when its chat allows no delete now. */
export function unsendLineOf(
  draft: StoredDraft,
  sentAt: string,
  now = clock(),
  sources = enabledSources()
) {
  return draft.chat
    ? unsendingOf(draft, sources)?.unsendLine(draft.chat, sentAt, now)
    : undefined;
}

const NOT_DELETED = /^not deleted: /;

/** Deletes the messages `eventIds` his answer sent with `draft` (its parts, in order), for everyone, once its chat allows it now (`unsendLineOf`); the last part first, so a failure leaves the first one, the card's message; resolves once its network confirmed each. Throws `not deleted: …`. */
export async function unsendDraft(
  draft: StoredDraft,
  eventIds: readonly string[],
  sentAt: string,
  sources = enabledSources()
) {
  refuseOutwardInCopy("a delete of a sent message");
  const path = unsendingOf(draft, sources);
  const { chat } = draft;
  if (!(chat && path?.unsendLine(chat, sentAt, clock()))) {
    throw new Error("not deleted: this chat allows no delete now");
  }
  for (const [i, eventId] of eventIds.entries().toArray().reverse()) {
    // biome-ignore lint/performance/noAwaitInLoops: one at a time, the last part first
    await path.unsend(chat, eventId).catch((e: Error) => {
      const why = e.message.replace(NOT_DELETED, "");
      const done = eventIds.length - 1 - i;
      throw new Error(
        `not deleted: ${why}${done > 0 ? ` (${done} of its ${eventIds.length} parts were deleted)` : ""}`
      );
    });
    log("draft.send", {
      channel: draft.channel,
      id: eventId,
      ok: true,
      outcome: "deleted",
    });
  }
}

/**
 * Who a decision's draft goes to, as a person ref: its stored chat's handle (its source's `handleOf`), or a mail's `to`,
 * read through `resolve`. Null for a source whose chat keys hold no handle, a draft not yet resolved to a chat, or a
 * handle no one has.
 */
function draftPersonOf(people: Pick<People, "resolve">, d: StoredDraft) {
  const source = d.channel ? sourceOf(d.channel as SourceName) : undefined;
  const handle =
    source?.kind === "mail" ? d.to : d.chat && source?.handleOf?.(d.chat);
  return handle && d.channel
    ? people.resolve(handle, d.channel as SourceName)
    : null;
}

/** Each card with its `confirm`: on a decision whose draft goes to someone Life only guesses (`draftPersonOf`), that guess's card, one check asked beside it; none on every other card. */
export function withDraftConfirms<
  C extends { draft?: StoredDraft | null; group: string; ref: string },
>(cards: C[], people: Pick<People, "refOf" | "resolve">) {
  const guessed = new Map(
    cards
      .filter((x) => x.group === "guessed person")
      .map((x) => [people.refOf(x.ref), { ...x, confirm: [] }])
  );
  return cards.map((x) => {
    const person = x.draft && draftPersonOf(people, x.draft);
    const guess = person && guessed.get(people.refOf(person));
    return { ...x, confirm: guess ? [guess] : [] };
  });
}
