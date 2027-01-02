import { redact } from "../../core/redact";
import { readOwnerName } from "../../models/prompt-parts";
import type { SourceEvent } from "../../records/source";
import {
  isPhoneNumber,
  shownChatNameOf,
  shownPhoneOf,
} from "../../sources/archive/archived";
import { shownRecentFileNameOf } from "../asks/draft";
import type { Hit, SharedReads } from "../lookups/find-refs";
import { findRef, readsOnce } from "../lookups/find-refs";
import type { FetchOptions } from "../lookups/words";
import { readChatsPage, readFetch } from "../lookups/words";
import { noAskPageOf } from "../owner-requests/owner-request-pages";
import { readPaymentSlip } from "../owner-requests/payment-slip";
import type { Ref } from "../refs/refs";
import { parseRef } from "../refs/refs";
import { episodeLine } from "../search/index-rows";
import {
  lifeNameWords,
  lifeNamesOfEpisodes,
  lifeNamesOfTurns,
} from "../search/named-by-life";
import { readIndex } from "../store/read-index";
import { zoneAt } from "../time/zone-store";
import {
  fileKindOf,
  isFileDeleted,
  messageWordsOf,
  readFiles,
} from "../units/read-files";
import type { Within } from "../units/recording-cut";
import { WITHIN_REFUSED } from "../units/recording-cut";
import { isDirect, sourceOf } from "../units/sources";
import { asData } from "../units/unit-lines";
import { textOf, UNKNOWN } from "../units/units";
import { readMatterThread } from "./matter-thread";
import { readPaymentDays } from "./payments-read";

/**
 * `fetch`'s one entry, over the one ref grammar (`parseRef`): a malformed ref says why; a person's read part opens by
 * its reader (someone only heard has evidence and no part); any other ref is looked for first (`findRef`), a miss says
 * why, and a hit is shown: an ask page (how to ask a card's part, or the calling server's tool page, `toolPages`; a miss names them all), a matter, an episode, an observation, a message or a file's
 * reading; his payments of some days are `readPaymentDays`'s, a paid card's slip `readPaymentSlip`'s, a matter's thread `readMatterThread`'s, a conversation, unit or
 * turn `readFetch`'s. `fromTurn` and `limit` page a conversation only, and `within` (`at`, `until`) cuts a recording only.
 */
export async function openById(
  given: string,
  from: number | undefined,
  limit: number | undefined,
  readPerson: (
    name: string,
    o: { before?: string; byId: true; part: string; span?: string }
  ) => Promise<string | Record<string, unknown>>,
  reads = readsOnce(),
  within: FetchOptions = {},
  toolPages: ReadonlyMap<string, string> = new Map()
): Promise<string | Record<string, unknown>> {
  // A card, a goal or an answer links a ref as `life:<ref>`: the link opens like the ref.
  const id = given.startsWith("life:") ? given.slice(5) : given;
  const ref = parseRef(id);
  if ("error" in ref) {
    return asData([`(${ref.error})`]);
  }
  const isRecording =
    ref.kind === "conversation" || ref.kind === "unit" || ref.kind === "turn";
  const refused = refusalOf(ref, isRecording, within, from, limit);
  if (typeof refused === "string" && refused !== "") {
    return asData([`(${refused})`]);
  }
  const own = ownReadOf(ref, readPerson);
  if (own !== undefined) {
    return await own;
  }
  // A conversation, unit or turn is looked up and shown by its own reader (`readFetch`, over `findUnit` and `findTurn`).
  if (isRecording) {
    return await readFetch(id, from, limit, undefined, {
      ...within,
      withLifeNames: true,
    });
  }
  const page = ref.kind === "ask" ? toolPages.get(id.slice(4)) : undefined;
  if (typeof page === "string" && page !== "") {
    return `Life's help on \`${id.slice(4)}\`, how to use it:\n\n${page.replaceAll("{{owner}}", () => readOwnerName())}`;
  }
  const found = await findRef(ref, reads);
  if (!found.found) {
    const why =
      ref.kind === "ask" ? noAskPageOf(id, [...toolPages.keys()]) : found.why;
    return asData([`(${why})`]);
  }
  return await shownOf(
    found,
    () =>
      readFetch(id, from, limit, undefined, {
        maxChars: within.maxChars,
        withLifeNames: true,
      }),
    reads
  );
}

/** A ref its own reader opens with no lookup: a person's read part, a matter's thread. */
function ownReadOf(
  ref: Ref,
  readPerson: Parameters<typeof openById>[3]
):
  | ReturnType<typeof readMatterThread>
  | ReturnType<NonNullable<typeof readPerson>>
  | undefined {
  if (ref.kind === "person" && ref.read.subject.startsWith("person:")) {
    const { subject, ...o } = ref.read;
    return readPerson(subject.slice("person:".length), { ...o, byId: true });
  }
  if (ref.kind === "matter" && ref.thread) {
    return readMatterThread(ref.thread.matter, ref.thread.before);
  }
  return undefined;
}

/** Why `fetch` refuses ref `ref` with these options: `within` cuts a recording only, and a read part takes no paging. */
function refusalOf(
  ref: Exclude<ReturnType<typeof parseRef>, { error: string }>,
  isRecording: boolean,
  within: Within,
  from: number | undefined,
  limit: number | undefined
): string | undefined {
  if (
    ((typeof within.at === "string" && within.at !== "") ||
      (typeof within.until === "string" && within.until !== "")) &&
    !isRecording
  ) {
    return WITHIN_REFUSED;
  }
  const isPart =
    ref.kind === "person" ||
    (ref.kind === "matter" && ref.thread !== undefined);
  return isPart && (from !== undefined || limit !== undefined)
    ? "a read part takes no fromTurn and no limit: it is one bounded piece; its next reads are at its end"
    : undefined;
}

/** Who Life names the unnamed voice a fact was heard from. */
const heardAs = ({
  ref,
  speaker,
}: Extract<Hit, { kind: "observation" }>["observation"]) => {
  const name =
    typeof ref === "string" &&
    ref !== "" &&
    speaker?.startsWith("unknown:") === true
      ? readIndex((db) => lifeNamesOfTurns(db, [ref]).get(ref)?.[0])
      : undefined;
  return name ? ` heard as ${lifeNameWords(name)}` : "";
};

/** A hit as `fetch` shows it: a person's, a conversation's, a unit's or a turn's opened before, by its reader. */
function shownOf(
  hit: Hit,
  open: () => Promise<string | Record<string, unknown>>,
  reads: SharedReads
) {
  switch (hit.kind) {
    case "appointment":
      return hit.appointment;
    case "ask":
      return asData([hit.page]);
    case "chat":
      return readChatShown(hit);
    case "matter":
      return matterShownOf(hit);
    case "episode": {
      const { episode } = hit;
      return asData([
        episodeLine(
          episode,
          readIndex((db) => lifeNamesOfEpisodes(db, [episode])) ?? undefined
        ),
        ...(episode.what ? [episode.what] : []),
        `(its units, to fetch: ${episode.units.join(" ")})`,
      ]);
    }
    case "observation":
      return asData([
        `${hit.observation.date}: ${hit.observation.text} (${hit.observation.id})${heardAs(hit.observation)}`,
        `(its evidence: read_observation ${hit.observation.id})`,
      ]);
    case "message":
      // Redacted as every reader of a chat shows it, with resolved sender/chat names and readable local time.
      return readMessageShown(hit.event, reads);
    case "file":
      return asData([
        `File ${hit.file.ref}`,
        ...[hit.file.description, hit.file.text].flatMap((t) =>
          t === undefined ? [] : [redact(t)]
        ),
      ]);
    case "payments":
      return readPaymentDays(hit);
    case "slip": {
      const slip = readPaymentSlip(hit.card);
      return "refused" in slip ? asData([`(${slip.refused})`]) : slip;
    }
    case "visual":
      return { kind: "visual", visual: hit.visual };
    case "question":
      return { entry: hit.entry, kind: "question", questions: hit.questions };
    case "conversation":
    case "person":
    case "turn":
    case "unit":
      return open();
    default:
      return hit satisfies never;
  }
}

/** An instant formatted cleanly in the owner's local time zone at that instant (e.g. "Dec 17, 2026, 10:45 AM"). */
function readableTimeOf(iso: string): string {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) {
    return iso;
  }
  return new Intl.DateTimeFormat("en-US", {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZone: zoneAt(iso),
    timeZoneName: "short",
  }).format(new Date(ms));
}

function knownPartyNameOf(
  people: Awaited<ReturnType<SharedReads["people"]>>,
  ref: string | null | undefined
): string | undefined {
  if (ref === null || ref === undefined || ref === "") {
    return undefined;
  }
  const party = people.partyOf(ref);
  return party.ref.startsWith(UNKNOWN) ? undefined : party.name;
}

function messageChatNameOf(
  event: SourceEvent,
  source: ReturnType<typeof sourceOf>,
  people: Awaited<ReturnType<SharedReads["people"]>>
): string | undefined {
  const rawChat = shownChatNameOf(event.chatName);
  const chatHandle = source.handleOf?.(event.chat);
  const displayChat =
    rawChat !== null &&
    !isPhoneNumber(rawChat) &&
    rawChat !== event.chat &&
    (chatHandle === undefined ||
      rawChat.toLowerCase() !== chatHandle.toLowerCase())
      ? rawChat
      : undefined;
  return (
    displayChat ??
    knownPartyNameOf(
      people,
      chatHandle !== undefined ? people.resolve(chatHandle, event.source) : null
    ) ??
    (rawChat !== null && rawChat !== event.chat ? rawChat : undefined)
  );
}

function messageWhoOf(
  event: SourceEvent,
  source: ReturnType<typeof sourceOf>,
  owner: string,
  senderName: string,
  chatName: string | undefined
): string {
  if (event.fromMe) {
    if (chatName === undefined) {
      return owner;
    }
    const direct = isDirect(event.source, event.chat, 1);
    return direct && source.kind === "chat"
      ? `${owner} to ${chatName}`
      : `${owner} in ${chatName}`;
  }
  return chatName !== undefined && chatName !== senderName
    ? `${senderName} in ${chatName}`
    : senderName;
}

function messageAttachmentsOf(event: SourceEvent): string[] {
  const files = (event.files?.length ?? 0) > 0 ? readFiles() : undefined;
  return (event.files ?? []).flatMap((f) => {
    const label = redact(shownRecentFileNameOf(f.name, fileKindOf(f.mime)));
    if (isFileDeleted(f.ref)) {
      return [`[${label}]`];
    }
    const entry = files?.get(f.ref);
    const details = [entry?.description, entry?.text]
      .filter((t): t is string => t !== undefined && t.trim() !== "")
      .map((t) => redact(t));
    details.unshift(`[${label}]`);
    return details;
  });
}

/** A cited message as `fetch` and the phone's evidence page show it: resolved sender/chat name, source, readable local time, and redacted words/attachments (never raw internal refs or ISO timestamps). */
async function readMessageShown(
  event: SourceEvent,
  reads: SharedReads
): Promise<string> {
  const people = await reads.people();
  const source = sourceOf(event.source);
  // `fetch` is agents' read too: the owner by name, never "You", which an agent would read as itself.
  const owner = readOwnerName();
  const senderName = event.fromMe
    ? owner
    : (knownPartyNameOf(people, people.resolve(event.sender, event.source)) ??
      shownChatNameOf(event.sender) ??
      shownPhoneOf(event.sender));
  const chatName = messageChatNameOf(event, source, people);
  const who = messageWhoOf(event, source, owner, senderName, chatName);
  const heading = `${redact(who)} · ${source.label} · ${readableTimeOf(event.at)}`;
  const words =
    event.reaction || event.phoneCall
      ? redact(textOf(event, true, people.resolve))
      : redact(messageWordsOf(event.text));
  const parts = [words, ...messageAttachmentsOf(event)].filter(Boolean);
  const suffix = event.deleted === true ? " (deleted)" : "";
  const body =
    parts.length > 0
      ? `${parts.join("\n")}${suffix}`
      : event.deleted === true
        ? "(deleted)"
        : "(empty message)";
  return asData([heading, body]);
}

/** A matter as `fetch` shows it: its status, goal, next step and steps. */
function matterShownOf({ matter }: Extract<Hit, { kind: "matter" }>) {
  return asData([
    `Matter "${matter.name}" (${matter.id}): ${matter.status}`,
    ...(matter.goal ? [`Goal: ${matter.goal.text}`] : []),
    ...(matter.nextStep ? [`Next step: ${matter.nextStep.text}`] : []),
    // Newest first: an agent's cut drops the oldest.
    ...matter.steps.toReversed().map((s) => `- ${s.day} ${s.text} (${s.ref})`),
  ]);
}

/**
 * A chat (`chat:<source>|<chat>`, a `life:` link in Life's own words) as agents read chats: its name and source, then
 * `read_chat_history`' own answer for it (`readChatsPage`: redacted, its newest page). Never a Messaging read (no reactions,
 * receipts or file tokens): his app opens a chat with `read_messaging_chat_page`.
 */
export async function readChatShown(hit: Extract<Hit, { kind: "chat" }>) {
  // `read_chat_history`' own lines, under its heading's place: the chat's name first.
  const read =
    (await readChatsPage({ chat: hit.chat }, { [hit.source]: hit.table })) ??
    "";
  return asData([
    `Chat "${redact(hit.name)}" on ${hit.label} (${hit.ref})`,
    ...read.split("\n").slice(2),
  ]);
}
