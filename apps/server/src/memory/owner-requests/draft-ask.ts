import { stat } from "node:fs/promises";
import { basename } from "node:path";

import { clock, DAY, readEndOf } from "../../core/clock";
import { redact } from "../../core/redact";
import { notAsked, notDone } from "../../core/refused";
import { ME } from "../../records/people-file";
import type { SourceEvent, SourceFile } from "../../records/source";
import type { SendPath } from "../../sources/shared/chat-contract";
import type { SentMail } from "../../sources/shared/contract";
import { isMailAddress, messageIdOfMail } from "../../sources/shared/normalize";
import type {
  Cursor,
  MessageDraft,
  RecentMessage,
  StoredDraft,
} from "../asks/draft";
import {
  cursorAt,
  draftProblemOf,
  refuseGoneTarget,
  secondOf,
  shownRecentFileNameOf,
} from "../asks/draft";
import type { People } from "../people/read-people";
import { readPeople } from "../people/read-people";
import { fileKindOf, messageWordsOf } from "../units/read-files";
import { enabledSources } from "../units/sources";
import { oneLineOf, speakerOf } from "../units/units";
import {
  archiveOnlyOf,
  checkForwardDigest,
  forwardedOf,
  isRecordedGroup,
  KNOWN_FOR,
  mentionProblemOf,
  normalizedProposalWords,
  resolveDraftChat,
  stampFile,
  UnsendableChat,
  withoutNeedlessTranslation,
} from "./draft-ask-parts";
import type { Sending } from "./draft-send-parts";
import { isSending, readPathRefusal, readRaw } from "./draft-send-parts";
import { readEditOriginal } from "./edit-original";

export {
  chatTakesLinesOf,
  draftPersonOf,
  isDraftRecipientGuessOf,
  resolveStandingChatTarget,
  withDraftConfirms,
  withoutNeedlessTranslation,
} from "./draft-ask-parts";

// A card's draft as it is asked (.claude/rules/acts-and-sends.md, "Life sends only…"): which chat it names and what of it
// the chat takes, checked and stamped when the card is asked (`resolveDraft`), and what the card shows beside it. The
// send itself, on his answer, is `sendDraft` (draft-send.ts).

/** How far back his card shows a chat's last messages (`recent`), and how many. */
const RECENT_FOR = 90 * DAY;
const RECENT = 3;

/** A recent message's file as his card shows it: its kind, its readable name (never a UUID or source ref), its size when it is on this Mac. */
const recentFileOf = async (f: SourceFile) => {
  const size =
    typeof f.path === "string" && f.path !== ""
      ? await stat(f.path).then(
          (x) => x.size,
          () => undefined
        )
      : undefined;
  const kind = fileKindOf(f.mime);
  const raw =
    f.name ??
    (typeof f.path === "string" && f.path !== ""
      ? basename(f.path)
      : undefined);
  return {
    kind,
    name: redact(shownRecentFileNameOf(raw, kind)),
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
          e.phoneCall === undefined &&
          e.deleted !== true &&
          e.isReaction !== true &&
          (messageWordsOf(e.text) !== "" || (e.files?.length ?? 0) > 0)
      )
      .toSorted((a, b) => a.at.localeCompare(b.at))
      .slice(-RECENT)
      .map(async (e) => {
        const words = messageWordsOf(e.text);
        // The body line is chosen, then redacted whole, then cut.
        const text = mail ? mailLineOf(e, redact) : redact(words);
        const file = mail ? undefined : e.files?.[0];
        return {
          at: e.at,
          ...(mail ? {} : { id: e.id }),
          ...(file ? { file: await recentFileOf(file) } : {}),
          sender: people.partyOf(speakerOf(e.source, e, people.resolve)),
          ...(text ? { text } : {}),
        };
      })
  );
}

/** The line of a mail its card shows, its own words: redacted whole, then cut, by whoever gives it to a model. */
export const mailLineOf = (
  e: Pick<SourceEvent, "chatName" | "text">,
  shown: (words: string) => string = (words) => words
) => oneLineOf(shown(bodyOf(messageWordsOf(e.text), e.chatName)), 200);

/** A mail's first body line: its text opens with its subject line when it has one. */
const bodyOf = (text: string, subject?: string) => {
  const [first = "", ...rest] = text.split("\n");
  return (
    (typeof subject === "string" && subject !== "" && first.includes(subject)
      ? rest
      : [first, ...rest]
    ).find((l) => l.trim()) ?? ""
  );
};

/**
 * Where a draft goes and the message it answers: a chat's (`resolveDraftChat`), or a mail's, which has no chat (`to` is
 * addresses) and reads the source only for the message a reply quotes. `there` are the events a mention may name.
 */
async function readWhere(
  draft: MessageDraft,
  s: Sending,
  send: SendPath,
  now: Date,
  origin: "typed" | "proposal" = "proposal"
) {
  const mail = s.kind === "mail";
  const people = await readPeople();
  const { chat, events, name } = mail
    ? {
        chat: undefined,
        events:
          typeof draft.onMessage === "string" && draft.onMessage !== ""
            ? readRaw(s, new Date(now.getTime() - KNOWN_FOR))
            : [],
        name: draft.to,
      }
    : await resolveDraftChat(draft, s, send, now, people);
  const there = mail ? events : events.filter((e) => e.chat === chat);
  const found = there.find((e) => e.id === draft.onMessage);
  if (typeof draft.onMessage === "string" && draft.onMessage !== "" && !found) {
    throw new Error(
      mail
        ? `Not done: \`onMessage\` ${draft.onMessage} isn't a message of ${s.label}: give the id \`search\` cites for that mail, after \`msg:${s.name}|\` (\`read_chat_history\` reads no mail).`
        : `Not done: \`onMessage\` ${draft.onMessage} isn't a message of ${name}: give an id from \`read_chat_history\` for that chat.`
    );
  }
  refuseGoneTarget(found, name, now);
  let original: string | undefined;
  if (draft.replacesMessage !== undefined && chat !== undefined) {
    try {
      original = readEditOriginal(s, chat, draft.replacesMessage, now);
    } catch (error) {
      throw notAsked(error instanceof Error ? error.message : String(error));
    }
    if (origin === "typed") original = undefined;
    else if (redact(original) !== original)
      throw notAsked("Life can't show the full original text for approval.");
  }
  const stranger = draft.mentions?.find(
    (m) => !there.some((e) => !e.fromMe && e.sender === m.sender)
  );
  if (stranger) {
    throw notDone(
      `${stranger.sender} never wrote in ${name}: \`mentions\` takes the \`sender\` of a message there.`
    );
  }
  for (const mention of draft.mentions ?? []) {
    const problem = mentionProblemOf(mention, there, name, people);
    if (problem !== undefined) {
      throw notDone(problem);
    }
  }
  // His own message is `me` (a mail's `sender` stays his address: never read it when `fromMe`); anyone else's is the
  // name his card shows elsewhere (`recent`), never a raw handle.
  const quoted = found && {
    sender: found.fromMe
      ? ME
      : people.partyOf(speakerOf(found.source, found, people.resolve)).name,
    ...(mail && typeof found.chatName === "string" && found.chatName !== ""
      ? { subject: redact(found.chatName) }
      : {}),
    // A reaction's message is shown whole (it is all he sees); a reply's, its first 300 characters.
    text:
      typeof draft.reaction === "string" && draft.reaction !== ""
        ? redact(messageWordsOf(found.text))
        : redact(messageWordsOf(found.text)).slice(0, 300),
    // Its first file, as a recent message's: a photo sent alone is all there is of it.
    ...(!mail && found.files?.[0]
      ? { file: await recentFileOf(found.files[0]) }
      : {}),
  };
  const shown = mail ? [found].filter((e) => e !== undefined) : there;
  const recent = await recentOf(shown, mail, people, now);
  const since = cursorAt(now);
  since.sameSecond = there
    .filter(
      (e) =>
        !e.isReaction &&
        secondOf(e.at) === secondOf(since.at) &&
        Date.parse(e.at) <= now.getTime()
    )
    .map((e) => e.id);
  return {
    chat,
    name,
    quoted: original !== undefined ? { sender: ME, text: original } : quoted,
    recent,
    since,
  };
}

async function readStoredDraftCopy(
  draft: MessageDraft,
  s: Sending,
  send: SendPath,
  block: string,
  now: Date,
  origin: "typed" | "proposal" = "proposal"
): Promise<StoredDraft> {
  if (
    draft.files ||
    (typeof draft.reaction === "string" && draft.reaction !== "") ||
    (typeof draft.onMessage === "string" && draft.onMessage !== "") ||
    draft.mentions ||
    draft.forwards ||
    (typeof draft.replacesMessage === "string" && draft.replacesMessage !== "")
  ) {
    throw notDone(
      `${block}, so the draft is his to copy and send himself: text only.`
    );
  }
  const { chat, name, recent } = await readWhere(
    draft,
    s,
    archiveOnlyOf(send),
    now
  );
  const { files: _none, ...rawFields } = await withoutNeedlessTranslation(
    draft,
    recent
  );
  const formatting = send.takes(chat ?? draft.to, draft.from).formatting;
  const fields =
    origin === "proposal"
      ? normalizedProposalWords(rawFields, formatting, s.name)
      : rawFields;
  return {
    ...fields,
    channel: s.name,
    ...(typeof chat === "string" && chat !== "" ? { chat } : {}),
    ...(formatting && formatting.length > 0
      ? { formatting: [...formatting] }
      : {}),
    recent,
    sendBlocked: block,
    to: name,
  };
}

/**
 * The draft as it is stored when its card is asked: the one chat it names, on the source `channel` names (`to` a chat
 * key there, or a person with exactly one 1:1 chat there the source can send into, else a chat the source can open: a
 * new 1:1 chat by its id), the message it replies to or reacts to, how many people a group holds, the chat's last messages (`recentOf`), its files as read now, the chat's own refusal of
 * anything it can't take. A forward is the message it names, copied now (`forwardedOf`), its digest stamped only when
 * it is still the one his preview showed; an edit names his own message still in the chat. A send path blocked now (its bridge isn't on this Mac), or one that doesn't hold a chat named by its key, still stores a text draft, its chat read
 * from the archive alone, with `sendBlocked`: his to copy, never sent. Throws `Not done: …` in words the asking agent can fix.
 */
export async function resolveDraft(
  asked: MessageDraft,
  now = clock(),
  sources = enabledSources(),
  onSeen?: (since: Cursor) => void,
  origin: "typed" | "proposal" = "proposal"
): Promise<StoredDraft> {
  const sending = sources.filter(
    (x): x is Sending => Boolean(x.send) && isSending(x)
  );
  const s = sending.find((x) => x.name === asked.channel);
  if (!s?.send) {
    throw notDone(
      `a draft's \`channel\` is the source it goes through: one of ${sending.map((x) => x.name).join(", ") || "none on this Mac"}.`
    );
  }
  const problem = draftProblemOf(asked, s.kind === "mail" ? "mail" : "chat");
  if (typeof problem === "string" && problem !== "") {
    throw notDone(`${problem}.`);
  }
  const draft = asked.forwards
    ? forwardedOf({ ...asked, forwards: asked.forwards }, sources)
    : asked;
  const block = await s.send.block();
  if (typeof block === "string" && block !== "") {
    return await readStoredDraftCopy(draft, s, s.send, block, now, origin);
  }
  const where = await readWhere(draft, s, s.send, now, origin).catch(
    (error: unknown) => {
      if (error instanceof UnsendableChat) {
        return error;
      }
      throw error;
    }
  );
  if (where instanceof UnsendableChat) {
    return await readStoredDraftCopy(
      draft,
      s,
      s.send,
      where.message,
      now,
      origin
    );
  }
  const { chat, name, quoted, recent, since } = where;
  onSeen?.(since);
  const { files: paths, ...rawFields } = await withoutNeedlessTranslation(
    draft,
    recent
  );
  const formatting = s.send.takes(chat ?? draft.to, draft.from).formatting;
  const fields =
    origin === "proposal" && !draft.forwards
      ? normalizedProposalWords(rawFields, formatting, s.name)
      : rawFields;
  const files: Awaited<ReturnType<typeof stampFile>>[] = [];
  for (const path of paths ?? []) {
    files.push(await stampFile(path));
  }
  checkForwardDigest(
    draft,
    files.map((f) => f.sha256)
  );
  // Kept on a group's draft only, so a phone reads any count as "Send to group": over 2 with him, or a group by its
  // id or its bridge's record, however few are left.
  const people =
    typeof chat === "string" && chat !== "" ? (s.send.people?.(chat) ?? 0) : 0;
  const isGroup =
    people > 2 ||
    (chat !== undefined && chat !== "" && isRecordedGroup(s, chat));
  const stored: StoredDraft = {
    ...fields,
    channel: s.name,
    ...(typeof chat === "string" && chat !== "" ? { chat } : {}),
    ...(formatting && formatting.length > 0
      ? { formatting: [...formatting] }
      : {}),
    ...(isGroup ? { people: Math.max(people, 1) } : {}),
    ...(files.length > 0 ? { files } : {}),
    ...(quoted ? { quoted } : {}),
    recent,
    to: name,
  };
  const refusal = await readPathRefusal(s.send, stored);
  if (refusal !== undefined && refusal !== "") {
    throw notDone(
      `${s.label} can't send this: ${typeof refusal === "string" ? refusal : refusal.words}.`
    );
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
  const addresses =
    d !== undefined && typeof d.subject === "string" && d.subject !== ""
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
