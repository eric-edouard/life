import { clock } from "../../core/clock";
import { digitsOf } from "../../core/phone-digits";
import type { SourceName } from "../../core/source-name";
import type { DirectoryParty } from "../../records/people-file";
import { contactKeyOf } from "../../sources/contacts/contacts";
import type { MessagingReads } from "../../sources/shared/chat-contract";
import type { ReachHandles } from "../../sources/shared/networks";
import type { Contact } from "../../sources/shared/normalize";
import { PHONE_WRITTEN } from "../../sources/shared/normalize";
import { chatRefOf, deepLinkOf } from "../refs/refs";
import { enabledSources, SOURCES, sourceOf } from "../units/sources";
import { readPersonUnitFiles } from "./person-units";

// How to reach someone (docs/glossary.md, "reach"): per app, the accounts Life knows for them, each with the link that
// opens it on his phone, in the app or, where no link opens that, in Life's own Messaging. Worked out when read, from his directory, his Contacts and their chats; never stored.

/** One account on an app: what it shows as (`title`), its handle, the link that opens it and their last chat there. */
export interface ReachAccount {
  handle: string;
  lastAt?: string;
  open: { lands: "call" | "chat"; url: string };
  /** The name they show on that app where Life saw the account in a chat, else his Contacts' label ("Mobile"); absent: the handle is its title. */
  title?: string;
}

/** An app and their accounts on it, newest chat first. */
export interface Reach {
  accounts: ReachAccount[];
  label: string;
  network: SourceName | "call";
}

/** A 1:1 chat Life holds with them: where, by which handle, the name it showed, and when it last held a message. */
export interface SeenAccount {
  /** The chat's ref, when Life's Messaging opens it (its source is on and has messaging reads). */
  chat?: string;
  handle: string;
  lastAt: string;
  shownName?: string;
  source: SourceName;
}

/** How many of their newest chat-days are read for the accounts they write from. */
const SEEN_UNITS = 60;

/** A phone's call link, `tel:+<digits>`; none for anything that is no phone. */
const callLinkOf = (handle: string) =>
  PHONE_WRITTEN.test(handle) && digitsOf(handle).length >= 7
    ? `tel:${handle.startsWith("+") ? "+" : ""}${digitsOf(handle)}`
    : undefined;

/** The apps a person can be reached on: `Descriptor.reach` in its order, then every other network Life's Messaging opens (its accounts come from their chats alone), then a call. */
const APPS: {
  handles: (d: ReachHandles) => string[];
  network: SourceName | "call";
}[] = [
  ...SOURCES.flatMap((s) =>
    s.reach || s.messaging
      ? [
          {
            handles: s.reach?.handles ?? (() => []),
            network: s.name,
            order: s.reach?.order ?? SOURCES.length,
          },
        ]
      : []
  )
    .sort((a, b) => a.order - b.order)
    .map(({ handles, network }) => ({ handles, network })),
  {
    handles: (d) => [...d.phone, ...d.whatsapp, ...d.cardPhones],
    network: "call",
  },
];

type Handles = ReachHandles;

/** A handle once however it is written: a phone or an email by its contact key. */
const keyOf = (h: string) => contactKeyOf(h) ?? h;

/** When something was last used, as a sort key: never used last. */
const usedAt = (x: { lastAt?: string } | undefined) =>
  x?.lastAt ? Date.parse(x.lastAt) : 0;

/** Apps by their newest account's last chat, a call second, the never used last in `APPS`' order. */
function byLastUse(apps: Reach[]) {
  const [first, ...rest] = apps
    .filter((r) => r.network !== "call")
    .toSorted((a, b) => usedAt(b.accounts[0]) - usedAt(a.accounts[0]));
  const call = apps.filter((r) => r.network === "call");
  return first ? [first, ...call, ...rest] : call;
}

/**
 * Their reach: per app (`APPS`), every account his directory, his Contacts or their own 1:1 chats give, once each, that
 * opens (the source's `chatLinkOf`, else its chat in Life's Messaging, a call's `tel:`); its title the name they showed
 * there, else Contacts' label; the last used first, accounts and apps alike, a call second (`byLastUse`). An app with no
 * account that opens is left out. Pure.
 */
export function reachOf({
  cards,
  party,
  seen,
}: {
  cards: readonly Contact[];
  party?: Pick<DirectoryParty, "handles">;
  seen: readonly SeenAccount[];
}): Reach[] {
  const handles = cards.flatMap((c) => c.handles);
  const directory: Handles = {
    cardMails: handles.filter((h) => h.includes("@")),
    cardPhones: handles.filter((h) => !h.includes("@")),
    email: party?.handles.email ?? [],
    phone: party?.handles.phone ?? [],
    telegram: party?.handles.telegram,
    whatsapp: party?.handles.whatsapp ?? [],
  };
  const labels = new Map(
    cards.flatMap((c) =>
      Object.entries(c.labels).map(([h, label]) => [keyOf(h), label] as const)
    )
  );
  const apps = APPS.flatMap(({ handles: of, network }): Reach[] => {
    const theirs = seen.filter((s) => s.source === network);
    const found = new Map<string, ReachAccount>();
    for (const handle of [...theirs.map((s) => s.handle), ...of(directory)]) {
      const key = keyOf(handle);
      const account = found.has(key)
        ? undefined
        : accountOf(network, handle, theirs, labels.get(key));
      if (account) {
        found.set(key, account);
      }
    }
    const accounts = [...found.values()].toSorted(
      (a, b) => usedAt(b) - usedAt(a)
    );
    return accounts.length > 0
      ? [
          {
            accounts,
            label: network === "call" ? "Call" : sourceOf(network).label,
            network,
          },
        ]
      : [];
  });
  return byLastUse(apps);
}

/** One account on `network`, with its newest chat among `theirs` and its Contacts label; none when nothing opens it. */
function accountOf(
  network: Reach["network"],
  handle: string,
  theirs: readonly SeenAccount[],
  label: string | undefined
): ReachAccount | undefined {
  const [chat] = theirs
    .filter((s) => keyOf(s.handle) === keyOf(handle))
    .toSorted((a, b) => usedAt(b) - usedAt(a));
  const url =
    network === "call"
      ? callLinkOf(handle)
      : (sourceOf(network).chatLinkOf?.(handle) ??
        (chat?.chat === undefined ? undefined : deepLinkOf(chat.chat)));
  if (!url) {
    return;
  }
  const title = chat?.shownName ?? label;
  return {
    handle,
    ...(chat ? { lastAt: chat.lastAt } : {}),
    open: { lands: network === "call" ? "call" : "chat", url },
    ...(title ? { title } : {}),
  };
}

/** The one other member of each of `chats` that is a 1:1. A network whose store can't be read gives none: the page is still read. */
function readMembersOf(reads: MessagingReads, chats: readonly string[]) {
  try {
    return reads
      .chatList(clock(), undefined, { chats: [...new Set(chats)], only: true })
      .flatMap(({ chat, isGroup, members }) =>
        isGroup || members.length !== 1
          ? []
          : members.map((handle) => ({ chat, handle }))
      );
  } catch {
    return [];
  }
}

/**
 * The accounts `ref` wrote from in their newest 1:1 chat-days (`SEEN_UNITS`): one query of the index, then those units'
 * files. A key that holds no handle (a bridged network's room) takes its one member from its network's messaging reads,
 * for those chats alone; a group, whoever wrote that day, or a chat whose member can't be told is left out.
 */
export function readSeenAccounts(ref: string): SeenAccount[] {
  const chats = readPersonUnitFiles([ref], {
    count: SEEN_UNITS,
    kinds: ["chat"],
  }).units.flatMap(({ direct, unit }) => (direct ? [unit] : []));
  const on = new Map(enabledSources().map((s) => [s.name, s.messaging]));
  const members = new Map(
    [...Map.groupBy(chats, (u) => u.source)].flatMap(([source, units]) => {
      const reads = sourceOf(source).handleOf ? undefined : on.get(source);
      return reads
        ? readMembersOf(
            reads,
            units.map((u) => u.key)
          ).map(
            ({ chat, handle }) => [chatRefOf(source, chat), handle] as const
          )
        : [];
    })
  );
  return chats.flatMap((u) => {
    const chat = chatRefOf(u.source, u.key);
    const handle = sourceOf(u.source).handleOf?.(u.key) ?? members.get(chat);
    return handle !== undefined
      ? [
          {
            ...(on.get(u.source) ? { chat } : {}),
            handle,
            lastAt: u.end,
            ...(u.title === u.key ? {} : { shownName: u.title }),
            source: u.source,
          },
        ]
      : [];
  });
}
