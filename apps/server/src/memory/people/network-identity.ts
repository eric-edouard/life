import { redact } from "../../core/redact";
import type { SourceName } from "../../core/source-name";
import type { Unit } from "../../records/unit";
import { isPhoneNumber } from "../../sources/archive/archived";
import { isMailAddress } from "../../sources/shared/normalize";
import { shownRecipientOf } from "../asks/draft";
import type { Party } from "../identity/party";
import { OWNER } from "../identity/read-truth";
import { isReadableHandle } from "../identity/readable-handle";
import { readUnitsFor } from "../units/read-units";
import { isDirect, SOURCES, sourceOf } from "../units/sources";
import { unitLines } from "../units/unit-lines";
import type { Message } from "../units/units";
import { conversationKeyOf, oneLineOf, UNKNOWN } from "../units/units";
import type { People } from "./people-types";
import {
  chatUnitsFor,
  groupChatUnitsFor,
  readPersonUnits,
} from "./person-units";
import { samePersonPairOf } from "./same-person";

// The network identity (docs/glossary.md): who a person check is about as their messaging network shows them, read from
// their newest one-to-one chat Life holds. A person check asks "Is this <whole name>?" under it, and its context says in
// one sentence why Life thinks so (the card's "Why X?"). Read when the open requests are read, never stored.

/** Who someone is on their network: their newest 1:1 chat's network, handle, the name it shows, the chat, its newest message and the network's own link to it. */
export interface NetworkIdentity {
  /** The chat as `read_chat_history` takes it (its key). */
  chat: string;
  /** Their number or address on that network as he can read it (`isReadableHandle`); null when the chat holds none, or only the network's own id. */
  handle: string | null;
  /** Life only guesses who `party` is (`isGuess`), on a draft's chat alone, whether or not that guess is asked beside it (`confirm`): no picture on its notification. */
  isPartyGuessed?: true;
  /** The network, as he calls it (its source's `label`): WhatsApp, iMessage, LINE… */
  network: string;
  /** The chat's newest message Life holds: who wrote it, when, its text on one line. */
  newest: { at: string; by: string; text: string } | null;
  /** The network's own link that opens the chat (`chatLinkOf`: `https://wa.me/<digits>` for WhatsApp); null when it has none. */
  openUrl: string | null;
  /** Who Life holds the account to be (`partyOf`): a person check's person, or whoever a draft's chat handle resolves to; absent when no one. */
  party?: Party;
  /** The name the network shows for the chat (its contact or chat name); null when it shows none. */
  shownName: string | null;
}

/** A check's `networkIdentity`: who a person check is about as their network shows them (`withNetworkIdentities`); null when none was found, and for other kinds. */
export interface NetworkIdentified {
  /** Who a mail draft goes to (`mailPartyOf`), beside `networkIdentity`, which names a chat and which a mail never has; absent when Life can't name exactly one. */
  mailParty?: Party;
  networkIdentity?: NetworkIdentity | null;
}

/** The parts of a check this reads: a person check (`kind` `person`) has a network identity, and so does a request whose draft names a chat. */
interface PersonCheck {
  about: string[];
  confirm: PersonCheck[];
  kind: string;
  ref: string;
}

/** A draft as Life stamped it: its resolved chat, the source it sends through and the chat's name (`to`). */
interface DraftChat {
  cc?: string;
  channel?: string;
  chat?: string;
  to: string;
}

/** How many of one person's newest chat units the index lists: enough to hold a few 1:1 chat-days among groups' days. */
const READ = 30;
/** A newest message's text, cut to one line. */
const LINE_CHARS = 120;

/**
 * A network identity from someone's 1:1 chat-day and its messages (`readBuiltFor`: only that chat's). `ownerName` names
 * his own newest message. Pure.
 */
export function networkIdentityOf(
  unit: Pick<Unit, "key" | "source" | "title">,
  messages: readonly Pick<Message, "at" | "fromMe" | "sender" | "text">[],
  ownerName: string
): NetworkIdentity {
  const source = sourceOf(unit.source);
  // The chat's handle, else its last sender's; of the two, one the network opens first (a WhatsApp `@lid` opens nothing).
  const handles = [
    source.handleOf?.(unit.key),
    messages.findLast((m) => !m.fromMe)?.sender,
  ].filter((h): h is string => typeof h === "string" && h !== "");
  const handle =
    handles.find((h) => (source.chatLinkOf?.(h) ?? "") !== "") ??
    handles[0] ??
    null;
  // A chat-day's title is its chat's name, else its key: a key is no name; then the name the network shows the sender by.
  const shownName = unit.title === unit.key ? null : unit.title;
  const last = messages.at(-1);
  return {
    chat: unit.key,
    handle,
    network: source.label,
    newest: last
      ? {
          at: last.at,
          by: last.fromMe ? ownerName : (shownName ?? handle ?? unit.key),
          text: oneLineOf(redact(last.text), LINE_CHARS),
        }
      : null,
    openUrl:
      (handle !== null && handle !== "" ? source.chatLinkOf?.(handle) : null) ??
      null,
    shownName,
  };
}

/**
 * A member's network identity from a group chat-day, when they have no 1:1 chat Life holds: the group as the chat,
 * their own newest message in it (`isTheirs` tells their messages), their handle and the name the network shows them
 * by (never the group's title); none when they wrote nothing there. Pure but for `shownNameOf`.
 */
export function groupIdentityOf(
  unit: Pick<Unit, "key" | "source">,
  messages: readonly Pick<Message, "at" | "fromMe" | "sender" | "text">[],
  isTheirs: (sender: string) => boolean
): NetworkIdentity | null {
  const last = messages.findLast((m) => !m.fromMe && isTheirs(m.sender));
  if (!last) {
    return null;
  }
  const source = sourceOf(unit.source);
  return {
    chat: unit.key,
    handle: last.sender,
    network: source.label,
    newest: {
      at: last.at,
      by: last.sender,
      text: oneLineOf(redact(last.text), LINE_CHARS),
    },
    openUrl: source.chatLinkOf?.(last.sender) ?? null,
    shownName: null,
  };
}

/** What the index files a check's person as: their ref now, and each of their handles while no one is known by it. */
const refsOf = (c: PersonCheck, refOf: People["refOf"]) =>
  new Set([
    // A same person card's ref is the pair: its chat is the guess's.
    refOf(samePersonPairOf(c.ref).guess || c.ref),
    ...c.about.map((h) => `${UNKNOWN}${h}`),
  ]);

/**
 * Each person check's network identity, by its ref (a request's `confirm` guesses too). Reads one bounded query of
 * the index for each check's chat-days, the unit files of at most three of them each (`chatUnitsFor`), and the chosen chat-day
 * again from its source (`unitLines`) once: never a whole source. A check with no 1:1 chat Life holds has none.
 */
export function readNetworkIdentities(
  checks: readonly PersonCheck[],
  people: Pick<People, "nameOf" | "partyOf" | "refOf" | "resolve">
): Promise<Map<string, NetworkIdentity>> {
  return Promise.try(() => {
    const asked = [
      ...new Map(
        checks
          .flatMap((c) => [c, ...c.confirm])
          .filter((c) => c.kind === "person")
          .map((c) => [c.ref, c])
      ).values(),
    ];
    if (asked.length === 0) {
      return new Map<string, NetworkIdentity>();
    }
    const wanted = asked.map((c) => ({
      check: c,
      refs: refsOf(c, people.refOf),
    }));
    const tried = wanted.map((w) => {
      const listed = readPersonUnits([...w.refs], {
        count: READ,
        kinds: ["chat"],
      });
      return {
        ...w,
        groupIds: groupChatUnitsFor(listed, w.refs).map((u) => u.id),
        ids: chatUnitsFor(listed, w.refs).map((u) => u.id),
      };
    });
    const units = new Map(
      readUnitsFor([
        ...new Set(tried.flatMap((t) => [...t.ids, ...t.groupIds])),
      ]).map((u) => [u.id, u])
    );
    const owner = people.nameOf(OWNER);
    const found = tried.map((t) => {
      const unit = t.ids
        .map((id) => units.get(id))
        .find((u) => u !== undefined && isDirect(u.source, u.key, 1));
      const read = unit && unitLines(unit, people);
      const identity = read
        ? withShownName(
            networkIdentityOf(read.built.unit, read.built.messages, owner),
            read.built.unit.source
          )
        : groupIdentityIn(t.groupIds, units, t.refs, people);
      return identity
        ? ([
            t.check.ref,
            {
              ...identity,
              party: people.partyOf(
                samePersonPairOf(t.check.ref).guess || t.check.ref
              ),
            },
          ] as const)
        : null;
    });
    return new Map(found.flatMap((f) => (f ? [f] : [])));
  });
}

/**
 * The network identity from the group chat-days `ids` (a day the index files with them alone may still be a group's: its
 * key tells), by the newest message `refs` wrote across all of them (`groupIdentityOf`); null when they wrote in none.
 */
function groupIdentityIn(
  ids: readonly string[],
  units: ReadonlyMap<string, Unit>,
  refs: ReadonlySet<string>,
  people: Pick<People, "resolve">
) {
  const groups = ids
    .map((id) => units.get(id))
    .filter((u): u is Unit => !!u && !isDirect(u.source, u.key, 1));
  const found = groups.map((unit) => {
    const read = unitLines(unit, people);
    if (!read) {
      return null;
    }
    const { messages, unit: built } = read.built;
    const identity = groupIdentityOf(built, messages, (sender) => {
      const ref = people.resolve(
        sender,
        built.source,
        conversationKeyOf(built)
      );
      return refs.has(ref ?? `${UNKNOWN}${sender}`);
    });
    return identity && withShownName(identity, built.source);
  });
  return (
    found
      .filter((f): f is NetworkIdentity => !!f)
      .toSorted((a, b) =>
        (b.newest?.at ?? "").localeCompare(a.newest?.at ?? "")
      )[0] ?? null
  );
}

/** An identity read live with the name the network shows its handle by (`shownNameOf`) when its chat names none; a stored draft's never reads it. */
function withShownName(identity: NetworkIdentity, source: SourceName) {
  const name =
    (typeof identity.shownName !== "string" || identity.shownName === "") &&
    typeof identity.handle === "string" &&
    identity.handle !== ""
      ? sourceOf(source).shownNameOf?.(identity.handle)
      : undefined;
  if (typeof name !== "string" || name === "") {
    return identity;
  }
  const { newest } = identity;
  return {
    ...identity,
    newest:
      newest && newest.by === identity.handle
        ? { ...newest, by: name }
        : newest,
    shownName: name,
  };
}

/** Who the identities name, as `withNetworkIdentity` reads them. */
type IdentityPeople = Pick<
  People,
  "holdersOf" | "isGuess" | "nameOf" | "partyOf" | "resolve"
>;

/** Who a mail draft goes to: the one person or organization holding its one address, no one copied; undefined when unknown, shared, only a guess, or his own. */
function mailPartyOf(d: DraftChat | null | undefined, people: IdentityPeople) {
  const source = SOURCES.find(
    (s) => s.name === d?.channel && s.kind === "mail"
  );
  const address =
    d && source && (d.cc ?? "") === "" && isMailAddress(d.to)
      ? d.to
      : undefined;
  const [holder, ...others] =
    address === undefined ? [] : people.holdersOf(address);
  // The resolver has the last word: his corrections can say the address is not theirs.
  return address !== undefined &&
    holder !== undefined &&
    others.length === 0 &&
    holder !== OWNER &&
    !people.isGuess(holder) &&
    people.resolve(address, source?.name) === holder
    ? people.partyOf(holder)
    : undefined;
}

/** A check with its network identity, and each guess it confirms with theirs; null where none was found. A draft's card also gets its head. */
export function withNetworkIdentity<
  C extends {
    confirm: C[];
    draft?: DraftChat | null;
    head?: ReturnType<typeof draftHeadOf>;
    mailParty?: Party;
    networkIdentity?: NetworkIdentity | null;
    ref: string;
  },
>(
  c: C,
  identities: ReadonlyMap<string, NetworkIdentity>,
  people: IdentityPeople
): C {
  const draftChat = draftChatOf(c.draft, people);
  const mailParty =
    c.confirm.length === 0 ? mailPartyOf(c.draft, people) : undefined;
  return {
    ...c,
    confirm: c.confirm.map((x) => withNetworkIdentity(x, identities, people)),
    ...(c.draft ? { head: draftHeadOf(c.draft, draftChat) } : {}),
    ...(mailParty ? { mailParty } : {}),
    networkIdentity: shownOf(identities.get(c.ref) ?? draftChat),
  };
}

/** An identity as he is shown it: a handle only he can read (a WhatsApp `@lid` is an id no one knows them by). */
const shownOf = (identity: NetworkIdentity | null) =>
  identity !== null &&
  identity.handle !== null &&
  identity.handle !== "" &&
  !isReadableHandle(identity.handle)
    ? { ...identity, handle: null }
    : identity;

/**
 * A draft's chat as its network shows it, from what the draft stored (`networkIdentityOf` over no messages: reads
 * nothing), with the party its handle resolves to; null for mail and a draft with no chat.
 */
function draftChatOf(d: DraftChat | null | undefined, people: IdentityPeople) {
  if (
    !(
      d !== null &&
      d !== undefined &&
      typeof d.chat === "string" &&
      d.chat !== "" &&
      typeof d.channel === "string" &&
      d.channel !== "" &&
      SOURCES.some((s) => s.name === d.channel)
    )
  ) {
    return null;
  }
  const source = d.channel;
  const recipient = shownRecipientOf(d);
  const shown = networkIdentityOf(
    { key: d.chat, source, title: recipient },
    [],
    people.nameOf(OWNER)
  );
  const ref =
    (shown.handle !== null && shown.handle !== ""
      ? people.resolve(shown.handle, source)
      : null) ??
    (isPhoneNumber(recipient) ? people.resolve(recipient, source) : null);
  return typeof ref === "string" && ref !== ""
    ? {
        ...shown,
        ...(people.isGuess(ref) ? { isPartyGuessed: true as const } : {}),
        party: people.partyOf(ref),
      }
    : shown;
}

/**
 * A draft card's head, the chat as his card names it, from the stored draft: its network (the source's label) and
 * the chat's name (resolving a phone number, chat key, or handle to the known person's name when `chat.party` knows
 * them); null for a draft that resolved no source. A group's people are the stored draft's `people`.
 */
export function draftHeadOf(
  d: DraftChat,
  chat?: Pick<NetworkIdentity, "handle" | "party"> | null
) {
  const source = SOURCES.find((s) => s.name === d.channel);
  if (!source) {
    return null;
  }
  const shown = shownRecipientOf(d);
  const known =
    chat?.party && !chat.party.ref.startsWith(UNKNOWN)
      ? chat.party.name
      : undefined;
  const isHandleLike =
    isPhoneNumber(shown) ||
    shown === d.chat ||
    (typeof chat?.handle === "string" &&
      shown.toLowerCase() === chat.handle.toLowerCase());
  return {
    name:
      typeof known === "string" && known !== "" && isHandleLike ? known : shown,
    network: source.label,
  };
}

/** The checks as the open requests show them: each with its network identity (`readNetworkIdentities`), null where none. */
export async function withNetworkIdentities<
  C extends PersonCheck & {
    confirm: C[];
    draft?: DraftChat | null;
    head?: ReturnType<typeof draftHeadOf>;
    networkIdentity?: NetworkIdentity | null;
  },
>(checks: C[], people: People) {
  const identities = await readNetworkIdentities(checks, people);
  return checks.map((c) => withNetworkIdentity(c, identities, people));
}
