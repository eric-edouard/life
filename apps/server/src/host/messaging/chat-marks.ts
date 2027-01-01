import { join } from "node:path";

import { z } from "zod";

import { clock } from "../../core/clock";
import { readJson, writeJson } from "../../core/files";
import { oneAtATimeAcross } from "../../core/lock";
import type { NotificationSound } from "../../core/notification-sound";
import { SoundInput } from "../../core/notification-sound";
import {
  keepSound,
  listNotificationSounds,
} from "../../core/notification-sounds";
import { LIFE_STATE_DIR } from "../../core/paths";
import { notDone } from "../../core/refused";
import type { GroupNotifications } from "../../core/settings-schema";
import { SourceName } from "../../core/source-name";
import { readPeople } from "../../memory/people/read-people";
import { chatRefOf, parseRef } from "../../memory/refs/refs";
import { enabledSources } from "../../memory/units/sources";
import type { ChatMarks, PersonMarks } from "../../records/chat-mark";
import {
  CHANGED_KEPT,
  ChatMarksFile,
  ChatNotify,
  HIDDEN_MAX,
} from "../../records/chat-mark";
import { ChatReadThroughFile } from "../../records/chat-read-through";
import { isoDateTime } from "../../records/fields";
import type { MessagingReads } from "../../sources/shared/chat-contract";
import type { ChatCursor } from "../../wire/chat-message";
import { clientNameOf } from "../connector/oauth-store";
import { recordOwnerChange } from "../health/owner-changes";
import {
  ChatFilterChange,
  chatFiltersOf,
  filtersAfter,
} from "./chat-filter-change";

/**
 * One change of chat marks (`change_local_chat_state`): exactly one scope, `chats`, `person`, `matter`, `source` or `filter`.
 * Each field applies to every chat listed but `readInLifeThrough` (a `msg:` ref), which each chat carries; `null` clears a
 * pin, a mute, a sound or a notify (back to the default: a chat's person's, then its network's, then `on`). `hiddenInLife` toggles
 * reversible visibility for a chat, person or matter without altering data, capture or independent marks. `filter`, alone,
 * changes one of his chat filters (`ChatFilterChange`).
 */
export const ChatMarksChange = z
  .object({
    archived: z.boolean().optional(),
    chats: z
      .array(
        z
          .object({
            chat: z.string().startsWith("chat:"),
            readInLifeThrough: z.string().startsWith("msg:").nullish(),
          })
          .strict()
      )
      .min(1)
      .nullish(),
    filter: ChatFilterChange.optional(),
    hide: z.array(z.string().startsWith("msg:")).optional(),
    hiddenInLife: z.boolean().optional(),
    markedUnread: z.boolean().optional(),
    matter: z.string().startsWith("matter_").nullish(),
    mutedUntil: z.union([isoDateTime, z.literal("always")]).nullish(),
    notify: ChatNotify.nullish(),
    person: z.string().startsWith("person:").nullish(),
    pinned: z.int().min(1).nullish(),
    sound: SoundInput.nullish(),
    source: SourceName.nullish(),
    unhide: z.array(z.string().startsWith("msg:")).optional(),
  })
  .strict();
export type ChatMarksChange = z.infer<typeof ChatMarksChange>;

// Chat marks (glossary, `records/chat-mark.ts`): Life-only state of a chat, person or network, written by one writer,
// `changeLocalChatState`, under one cross-process lock. `chat-marks.json` holds the marks; `chat-read-through.json` where Life
// read each chat through, apart so a chat opened never rewrites the marks (nor wakes the held poll waiting on them).
// Each mark he sets is one owner change naming his tap's app or his words; a read and an unhide are none. Stored keys are chat
// refs folded through their source's chat key rule (`readChatKeyOf`) when read; a write folds the stored keys and its own refs first, so a
// key that drifted (a WhatsApp `@lid` now known by its phone JID) merges into its chat and a mark under it can be undone.

export const CHAT_MARKS = join(LIFE_STATE_DIR, "chat-marks.json");
export const CHAT_READ_THROUGH = join(LIFE_STATE_DIR, "chat-read-through.json");
/** How many chats may carry a mark; past it a new mark is refused (read-through doesn't count). */
export const MARKED_CHATS_MAX = 4000;

/** The one turn of every writer of the marks, the read-through and the filter readings, across processes. */
export const inChatMarksTurn = oneAtATimeAcross(
  join(LIFE_STATE_DIR, "chat-marks.lock")
);

/** A source's messaging reads, by its name: the source he turned on, none for another. */
export type MessagingOf = (source: string) => MessagingReads | undefined;
export const messagingNow: MessagingOf = (source) =>
  enabledSources().find((d) => d.name === source)?.messaging;

/** `messagingOf` for one call: each source looked up once, its chat key rule read once (one lid-map read, not one per key). */
export function readOnceEach(messagingOf: MessagingOf): MessagingOf {
  const kept = new Map<string, MessagingReads | undefined>();
  return (source) => {
    if (!kept.has(source)) {
      const m = messagingOf(source);
      let rule: ((key: string) => string) | undefined;
      kept.set(
        source,
        m && {
          ...m,
          readChatKeyOf: () => {
            rule ??= m.readChatKeyOf();
            return rule;
          },
        }
      );
    }
    return kept.get(source);
  };
}

/** `chat-marks.json` as written, keys unfolded: its `seq` and `changed` are the held poll's (`pollChatChanges`). */
export const readMarksFile = () =>
  ChatMarksFile.parse(
    readJson(CHAT_MARKS) ?? {
      changed: [],
      chats: {},
      people: {},
      seq: 0,
      sources: {},
    }
  );
const readReadThroughFile = () =>
  ChatReadThroughFile.parse(
    readJson(CHAT_READ_THROUGH) ?? { chats: {}, seq: 0 }
  );

/** A chat ref's source and chat key; refused with words when `ref` is no chat ref. */
export function chatOf(ref: string) {
  const r = parseRef(ref);
  if ("error" in r || r.kind !== "chat") {
    throw notDone(`"${ref}" is not a chat ref.`);
  }
  return r;
}

/** A stored chat ref as its source names the chat now (a WhatsApp `@lid` folded to its phone JID). */
export function foldedRefOf(ref: string, messagingOf: MessagingOf) {
  const { chat, source } = chatOf(ref);
  return chatRefOf(source, messagingOf(source)?.readChatKeyOf()(chat) ?? chat);
}

/** Whether cursor `a` is past `b` in its chat. */
export const isPast = (a: ChatCursor, b: ChatCursor) =>
  Date.parse(a.at) > Date.parse(b.at) ||
  (Date.parse(a.at) === Date.parse(b.at) && a.id > b.id);

/** A chat's marks as they hold at `now`: a mute that lapsed reads as none; undefined when nothing is left. */
function liveMarksOf(m: ChatMarks, now: Date): ChatMarks | undefined {
  const { mutedUntil, ...rest } = m;
  const live =
    mutedUntil === "always" ||
    (mutedUntil !== undefined && Date.parse(mutedUntil) > now.getTime())
      ? { ...rest, mutedUntil }
      : rest;
  return Object.keys(live).length > 0 ? live : undefined;
}

/** Several chats' archived as one: archived when every one is, else unarchived when one was, else unset. */
const isFoldedArchivedOf = (
  list: readonly ChatMarks[]
): boolean | undefined => {
  if (list.every((m) => m.archived === true)) {
    return true;
  }
  return list.some((m) => m.archived === false) ? false : undefined;
};

/**
 * Several chats' marks as one (a merged row, or stored keys that fold to one chat): the smallest pin, the latest mute
 * (`"always"` wins), marked unread if any is, archived only when every one is (else unarchived when one was), every
 * hidden message, the first notify and sound.
 */
export function foldedMarksOf(list: readonly ChatMarks[]): ChatMarks {
  const pins = list.flatMap((m) => m.pinned ?? []);
  const mutes = list.flatMap((m) => m.mutedUntil ?? []);
  const hidden = [...new Set(list.flatMap((m) => m.hidden ?? []))];
  const notify = list.find((m) => m.notify)?.notify;
  const sound = list.find((m) => m.sound !== undefined)?.sound;
  let mutedUntil: ChatMarks["mutedUntil"];
  if (mutes.includes("always")) {
    mutedUntil = "always";
  } else if (mutes.length > 0) {
    mutedUntil = mutes.reduce((a, b) =>
      Date.parse(a) > Date.parse(b) ? a : b
    );
  }
  const archived = isFoldedArchivedOf(list);
  return {
    ...(archived === undefined ? {} : { archived }),
    ...(hidden.length > 0 ? { hidden } : {}),
    ...(list.some((m) => m.hiddenInLife) ? { hiddenInLife: true } : {}),
    ...(list.some((m) => m.markedUnread) ? { markedUnread: true } : {}),
    ...(mutedUntil !== undefined && mutedUntil !== "" ? { mutedUntil } : {}),
    ...(notify ? { notify } : {}),
    ...(pins.length > 0 ? { pinned: Math.min(...pins) } : {}),
    ...(sound === undefined ? {} : { sound }),
  };
}

/**
 * Stored keys that fold to one chat as one chat's marks, its hidden messages kept within `HIDDEN_MAX` (the last listed),
 * so a fold never makes the file one its schema refuses.
 */
function withinHiddenMax(list: readonly ChatMarks[]): ChatMarks {
  const m = foldedMarksOf(list);
  // ponytail: "last listed" is the later stored key's newest; a fold past the ceiling shows its oldest hidden ids again.
  return m.hidden && m.hidden.length > HIDDEN_MAX
    ? { ...m, hidden: m.hidden.slice(-HIDDEN_MAX) }
    : m;
}

/** The chat marks now: each chat's under its chat ref as its source names it now, lapsed mutes dropped. */
export function readChatMarks(now = clock(), messaging = messagingNow) {
  const messagingOf = readOnceEach(messaging);
  const file = readMarksFile();
  const grouped = new Map<string, ChatMarks[]>();
  for (const [ref, m] of Object.entries(file.chats)) {
    const live = liveMarksOf(m, now);
    if (live) {
      const key = foldedRefOf(ref, messagingOf);
      grouped.set(key, [...(grouped.get(key) ?? []), live]);
    }
  }
  const chats = Object.fromEntries(
    [...grouped].map(([ref, list]) => [
      ref,
      list.length === 1 ? (list[0] as ChatMarks) : withinHiddenMax(list),
    ])
  );
  return { ...file, chats };
}

/**
 * How a chat notifies now for drafts (`chatNotifyOf`, spec §8.2): `off` while Life mutes it (`readChatMarks` drops a
 * lapsed mute), else its own notify, its person's, its network's, else `on`. Pure.
 */
export const chatNotifyOf = (
  marks: Pick<ChatMarksFile, "chats" | "people" | "sources">,
  ref: string,
  person: string | null,
  source: string
): ChatNotify => {
  const chat = marks.chats[ref];
  if (chat?.mutedUntil !== undefined && chat.mutedUntil !== "") {
    return "off";
  }
  return (
    chat?.notify ??
    (person !== null && person !== ""
      ? marks.people[person]?.notify
      : undefined) ??
    marks.sources[source]?.notify ??
    "on"
  );
};

/**
 * How a chat notifies for incoming messages (decoupled from the network's draft level `sources[source].notify`):
 * `off` while Life mutes it, else its own chat pick, else its 1:1 person's pick, else (for groups) `groupDefault`,
 * else `on`. Caller checks `messaging.messageNotifications[source]` separately. Pure.
 */
export const messageNotifyOf = (
  marks: Pick<ChatMarksFile, "chats" | "people">,
  ref: string,
  person: string | null,
  isGroup: boolean,
  groupDefault: GroupNotifications = "all"
): ChatNotify => {
  const chat = marks.chats[ref];
  if (chat?.mutedUntil !== undefined && chat.mutedUntil !== "") {
    return "off";
  }
  if (chat?.notify !== undefined) {
    return chat.notify;
  }
  if (!isGroup && person !== null && person !== "") {
    const personNotify = marks.people[person]?.notify;
    if (personNotify !== undefined) {
      return personNotify;
    }
  }
  if (isGroup) {
    return groupDefault === "all" ? "on" : groupDefault;
  }
  return "on";
};

/**
 * The sound chosen for a chat's messages: its own, else its 1:1 person's, else its network's; none when nothing is chosen,
 * and the kind's (`phone.notificationSounds`) or the phone's own plays. Never a level: what is silent stays silent. Pure.
 */
export const chatSoundOf = (
  marks: Pick<ChatMarksFile, "chats" | "people" | "sources">,
  ref: string,
  person: string | null,
  source: SourceName
): NotificationSound | undefined =>
  marks.chats[ref]?.sound ??
  (person !== null ? marks.people[person]?.sound : undefined) ??
  marks.sources[source]?.sound;

/** Where Life read each chat through, under its chat ref as its source names it now; two stored keys of one chat take the later. */
export function readChatReadThrough(messaging = messagingNow) {
  const messagingOf = readOnceEach(messaging);
  const file = readReadThroughFile();
  const chats: Record<string, ChatCursor> = {};
  for (const [ref, at] of Object.entries(file.chats)) {
    const key = foldedRefOf(ref, messagingOf);
    const kept = chats[key];
    chats[key] = kept && isPast(kept, at) ? kept : at;
  }
  return { chats, seq: file.seq };
}

/** A change whose sound is one Life keeps (`keepSound`). */
type KeptChange = Omit<ChatMarksChange, "sound"> & {
  sound?: NotificationSound | null;
};

/** Refuses `c` with words when its shape is wrong, before anything is read. */
function checkChange(c: ChatMarksChange) {
  const scopes = [c.chats, c.person, c.matter, c.source, c.filter].filter(
    Boolean
  ).length;
  if (scopes !== 1) {
    throw notDone(
      "name exactly one of chats, person, matter, source or filter."
    );
  }
  if ((c.hide || c.unhide) && c.chats?.length !== 1) {
    throw notDone("hide and unhide take exactly one chat.");
  }
  const isChatOnly = [
    c.archived,
    c.hide,
    c.markedUnread,
    c.mutedUntil,
    c.pinned,
    c.unhide,
  ].some((v) => v !== undefined);
  const isNotifying = c.notify !== undefined || c.sound !== undefined;
  if (c.filter && (isChatOnly || isNotifying || c.hiddenInLife !== undefined)) {
    throw notDone("filter takes no other scope or mark.");
  }
  if (
    c.matter !== undefined &&
    c.matter !== "" &&
    (isChatOnly || isNotifying || c.hiddenInLife === undefined)
  ) {
    throw notDone("matter takes only hiddenInLife.");
  }
  if (
    c.source !== undefined &&
    c.source !== null &&
    c.source !== "" &&
    c.hiddenInLife !== undefined
  ) {
    throw notDone("source takes only notify and sound.");
  }
  if (c.person === "person:me" && c.hiddenInLife === true) {
    throw notDone("you cannot hide yourself in Life.");
  }
  if (!c.chats && isChatOnly) {
    throw notDone(
      "Marks are per chat; a person or a network takes only notify and sound."
    );
  }
}

/** A message ref's read id, refused when it is not a message of `source`. */
export function readIdOf(ref: string, source: string) {
  const r = parseRef(ref);
  if ("error" in r || r.kind !== "message" || r.source !== source) {
    throw notDone(`"${ref}" is not a message of this chat.`);
  }
  return r.message;
}

/** `refs` pinned from `at` on in the order listed (null: unpinned), every other pin moved to keep one order 1, 2, 3… */
function pin(
  chats: Record<string, ChatMarks>,
  refs: readonly string[],
  at: number | null
) {
  const order = Object.entries(chats)
    .filter(
      ([ref, m]) =>
        m.pinned !== undefined && m.pinned !== 0 && !refs.includes(ref)
    )
    .sort((a, b) => (a[1].pinned ?? 0) - (b[1].pinned ?? 0))
    .map(([ref]) => ref);
  for (const ref of refs) {
    const { pinned: _, ...rest } = chats[ref] ?? {};
    chats[ref] = rest;
  }
  if (at !== null) {
    order.splice(at - 1, 0, ...refs);
  }
  for (const [i, ref] of order.entries()) {
    chats[ref] = { ...chats[ref], pinned: i + 1 };
  }
}

/** One chat's marks after `c` (every field but the pin, which is the order's). */
function chatMarksAfter(
  m: ChatMarks,
  c: KeptChange,
  source: string
): ChatMarks {
  const next: ChatMarks = { ...m };
  if (c.mutedUntil !== undefined) {
    next.mutedUntil = c.mutedUntil ?? undefined;
  }
  // Unarchived is kept (false), not cleared: his word on this chat beats every filter, later ones too.
  if (c.archived !== undefined) {
    next.archived = c.archived;
  }
  if (c.markedUnread !== undefined) {
    next.markedUnread = c.markedUnread || undefined;
  }
  if (c.notify !== undefined) {
    next.notify = c.notify ?? undefined;
  }
  if (c.sound !== undefined) {
    next.sound = c.sound ?? undefined;
  }
  if (c.hiddenInLife !== undefined) {
    next.hiddenInLife = c.hiddenInLife ? true : undefined;
  }
  if (c.hide || c.unhide) {
    const out = new Set((c.unhide ?? []).map((r) => readIdOf(r, source)));
    const hidden = [
      ...new Set([
        ...(m.hidden ?? []),
        ...(c.hide ?? []).map((r) => readIdOf(r, source)),
      ]),
    ].filter((id) => !out.has(id));
    if (hidden.length > HIDDEN_MAX) {
      throw notDone(
        `a chat hides at most ${HIDDEN_MAX} messages; unhide some first.`
      );
    }
    next.hidden = hidden.length > 0 ? hidden : undefined;
  }
  return JSON.parse(JSON.stringify(next));
}

/** The lines an action log shows for `c` over `before`, one per mark he set; a read (with its unread mark cleared) and an unhide show none. */
function ownerChangeLinesOf(c: KeptChange, before: ChatMarksFile) {
  const isRead =
    c.chats?.some(
      (x) =>
        x.readInLifeThrough !== undefined &&
        x.readInLifeThrough !== null &&
        x.readInLifeThrough !== ""
    ) === true;
  const lines: string[] = [];
  if (c.pinned !== undefined) {
    lines.push(c.pinned === null ? "unpinned" : `pinned at ${c.pinned}`);
  }
  if (c.mutedUntil === null) {
    lines.push("unmuted");
  } else if (c.mutedUntil !== undefined) {
    lines.push(
      c.mutedUntil === "always"
        ? "muted until unmuted"
        : `muted until ${c.mutedUntil}`
    );
  }
  if (c.archived !== undefined) {
    lines.push(c.archived ? "archived" : "unarchived");
  }
  if (c.markedUnread === true || (c.markedUnread === false && !isRead)) {
    lines.push(c.markedUnread ? "marked unread" : "marked read");
  }
  if (c.hide !== undefined && c.hide.length > 0) {
    lines.push(`hid ${c.hide.length} message(s)`);
  }
  if (c.hiddenInLife !== undefined) {
    lines.push(c.hiddenInLife ? "hidden in Life" : "shown in Life");
  }
  if (c.notify !== undefined) {
    lines.push(`notify set to ${c.notify ?? "default"}`);
  }
  if (c.sound !== undefined) {
    const name =
      listNotificationSounds().find((s) => s.id === c.sound)?.name ?? c.sound;
    lines.push(name === null ? "sound cleared" : `sound set to ${name}`);
  }
  if (c.filter) {
    lines.push(filtersAfter(chatFiltersOf(before), c.filter).line);
  }
  return lines;
}

/** Each chat's read through in `c` as a cursor, its message read through its source (refused when there is none). */
function advancesOf(c: ChatMarksChange, messagingOf: MessagingOf) {
  return (c.chats ?? []).flatMap(({ chat, readInLifeThrough }) => {
    if (
      readInLifeThrough === undefined ||
      readInLifeThrough === null ||
      readInLifeThrough === ""
    ) {
      return [];
    }
    const { chat: key, source } = chatOf(chat);
    const id = readIdOf(readInLifeThrough, source);
    const messaging = messagingOf(source);
    const canonical = messaging?.readChatKeyOf()(key) ?? key;
    const found = messaging
      ?.page(canonical, { around: id }, 1)
      .find((m) => m.id === id);
    if (!found) {
      throw notDone(`${readInLifeThrough} is not in ${chat}.`);
    }
    return [{ at: { at: found.at, id }, ref: chat }];
  });
}

/**
 * Read-through after `advances`, each entry at or behind the network's own read through dropped (one read per source).
 * A network whose store can't be read keeps its entries, so one unreadable store never blocks reads in the others.
 */
function readThroughAfter(
  file: ChatReadThroughFile,
  advances: { at: ChatCursor; ref: string }[],
  messagingOf: MessagingOf
) {
  const chats = { ...file.chats };
  for (const { at, ref } of advances) {
    const kept = chats[ref];
    chats[ref] = kept && isPast(kept, at) ? kept : at;
  }
  const bySource = Map.groupBy(Object.keys(chats), (ref) => chatOf(ref).source);
  const advanced = new Set(advances.map((a) => chatOf(a.ref).source));
  for (const [source, refs] of bySource) {
    if (!advanced.has(source)) {
      continue;
    }
    const messaging = messagingOf(source);
    if (!messaging) {
      continue;
    }
    const rule = messaging.readChatKeyOf();
    const keyOf = (ref: string) => rule(chatOf(ref).chat);
    let network: ReturnType<MessagingReads["readThrough"]>;
    try {
      network = messaging.readThrough([...new Set(refs.map(keyOf))]);
    } catch {
      continue;
    }
    for (const ref of refs) {
      const mine = network.get(keyOf(ref))?.mine;
      const at = chats[ref];
      if (mine && at && !isPast(at, mine)) {
        Reflect.deleteProperty(chats, ref);
      }
    }
  }
  return { chats, seq: file.seq + 1 };
}

/** Drops empty mark keys from one person's record, returning undefined when nothing remains. */
function compactPersonMarks(m: PersonMarks): PersonMarks | undefined {
  const next: PersonMarks = {
    ...(m.hiddenInLife ? { hiddenInLife: true } : {}),
    ...(m.notify ? { notify: m.notify } : {}),
    ...(m.sound === undefined ? {} : { sound: m.sound }),
  };
  return Object.keys(next).length > 0 ? next : undefined;
}

/** The marks after `c` over `before`, refused with words as a whole (a scope, a hide, the ceiling). */
function marksAfter(
  before: ChatMarksFile,
  c: KeptChange,
  canonOf?: (ref: string) => string
): ChatMarksFile {
  checkChange(c);
  const after: ChatMarksFile = structuredClone(before);
  const refs = [...new Set((c.chats ?? []).map((x) => x.chat))];
  for (const ref of refs) {
    after.chats[ref] = chatMarksAfter(
      after.chats[ref] ?? {},
      c,
      chatOf(ref).source
    );
  }
  if (c.pinned !== undefined) {
    pin(after.chats, refs, c.pinned);
  }
  after.chats = Object.fromEntries(
    Object.entries(after.chats).filter(([, m]) => Object.keys(m).length > 0)
  );
  if (c.person !== undefined && c.person !== null) {
    const canon = canonOf ?? ((ref: string) => ref);
    const target = c.hiddenInLife !== undefined ? canon(c.person) : c.person;
    if (c.hiddenInLife === false) {
      // Clear hiddenInLife on the canonical key and any merged aliases while preserving each key's notify and sound.
      for (const [key, entry] of Object.entries(after.people)) {
        if (key === target || canon(key) === target) {
          const { hiddenInLife: _, ...rest } = entry;
          const compact = compactPersonMarks(rest);
          if (compact) {
            after.people[key] = compact;
          } else {
            Reflect.deleteProperty(after.people, key);
          }
        }
      }
    }
    const existing = after.people[target] ?? {};
    const updated: PersonMarks = {
      ...existing,
      ...(c.notify !== undefined ? { notify: c.notify ?? undefined } : {}),
      ...(c.sound !== undefined ? { sound: c.sound ?? undefined } : {}),
      ...(c.hiddenInLife === true ? { hiddenInLife: true } : {}),
    };
    const compact = compactPersonMarks(updated);
    if (compact) {
      after.people[target] = compact;
    } else {
      Reflect.deleteProperty(after.people, target);
    }
  }
  if (
    c.matter !== undefined &&
    c.matter !== null &&
    c.hiddenInLife !== undefined
  ) {
    const matters = { ...after.matters };
    if (c.hiddenInLife) {
      matters[c.matter] = { hiddenInLife: true };
    } else {
      Reflect.deleteProperty(matters, c.matter);
    }
    if (Object.keys(matters).length > 0) {
      after.matters = matters;
    } else {
      Reflect.deleteProperty(after, "matters");
    }
  }
  if (c.filter) {
    after.filters = [...filtersAfter(chatFiltersOf(before), c.filter).filters];
  }
  if (
    c.source !== undefined &&
    c.source !== null &&
    c.source !== "" &&
    (c.notify !== undefined || c.sound !== undefined)
  ) {
    const { [c.source]: was, ...sources } = after.sources;
    // Each alone: a sound chosen never touches the drafts' level, nor the level the sound.
    const notify = c.notify === undefined ? was?.notify : c.notify;
    const sound = c.sound === undefined ? was?.sound : (c.sound ?? undefined);
    after.sources =
      notify || sound !== undefined
        ? {
            ...sources,
            [c.source]: {
              ...(notify ? { notify } : {}),
              ...(sound === undefined ? {} : { sound }),
            },
          }
        : sources;
  }
  const marked = (f: ChatMarksFile): number => Object.keys(f.chats).length;
  if (marked(after) > MARKED_CHATS_MAX && marked(after) > marked(before)) {
    throw notDone(
      `too many chats marked (${MARKED_CHATS_MAX} at most); unmark some first.`
    );
  }
  return after;
}

/** The scope a `filter` change names: the whole list. */
export const LIST_SCOPE = "list";

/** The scopes `c` names: its chats as listed, or its one person, matter or network, or the list. */
const scopesOf = (c: KeptChange) => {
  if (c.chats) {
    return [...new Set(c.chats.map((x) => x.chat))];
  }
  return [c.filter ? LIST_SCOPE : (c.person ?? c.matter ?? c.source ?? "")];
};

/**
 * Who allowed a change of chat marks: his tap in an app (`clientId`, the sign-in's OAuth client), or his words (`said`,
 * verbatim), typed or spoken to Ask Life, or given to `bun life chat-marks` in the terminal.
 */
export type ChatMarksBy =
  | { clientId: string }
  | { from: "agent" | "spoken" | "terminal" | "typed"; said: string };

/** The owner change's `allowedBy` and `from` for `by`: his tap names the app (its registered name, else its id). */
const allowedOf = (by: ChatMarksBy) =>
  "said" in by
    ? { allowedBy: by.said, from: by.from }
    : {
        allowedBy: `his tap in ${clientNameOf(by.clientId) ?? `the app ${by.clientId}`}`,
        from: "tap" as const,
      };

/** Writes `file` with its `seq` raised and `scopes` in `changed`, for the held poll to tell; only in `inChatMarksTurn`. */
export function raiseChatMarks(file: ChatMarksFile, scopes: readonly string[]) {
  const seq = file.seq + 1;
  writeJson(CHAT_MARKS, {
    ...file,
    changed: [
      ...file.changed,
      ...scopes.map((scope) => ({ scope, seq })),
    ].slice(-CHANGED_KEPT),
    seq,
  });
}

/** Writes `after` over `before` (`raiseChatMarks`), and one owner change per mark he set, allowed by `by`. */
function writeMarks(
  before: ChatMarksFile,
  after: ChatMarksFile,
  c: KeptChange,
  by: ChatMarksBy
) {
  const scopes = scopesOf(c);
  raiseChatMarks(after, scopes);
  for (const what of ownerChangeLinesOf(c, before)) {
    recordOwnerChange({
      act: "chat-marks",
      ...allowedOf(by),
      ref: scopes.join(" "),
      what,
    });
  }
}

/**
 * Changes chat marks (`change_local_chat_state`), the one writer of `chat-marks.json` and `chat-read-through.json`: the whole
 * change lands at once on every scope listed, or nothing does. `by`, his tap in an app or his words (`ChatMarksBy`),
 * named in each owner change. Its doors: the connector (his tap), Ask Life (his words) and `bun life chat-marks`.
 * Answers each listed scope's marks now.
 */
export async function changeLocalChatState(
  change: ChatMarksChange,
  by: ChatMarksBy,
  messaging: MessagingOf = messagingNow,
  canonOf?: (ref: string) => string
) {
  if (
    change.hiddenInLife !== undefined &&
    "said" in by &&
    by.from !== "terminal"
  ) {
    throw notDone("Hide in Life can only be changed directly from your app.");
  }
  const hasPerson = change.person !== undefined && change.person !== null;
  const resolvedCanon =
    hasPerson && change.hiddenInLife !== undefined
      ? (canonOf ?? (await readPeople()).canon)
      : canonOf;
  checkChange(change);
  // Kept before the marks' turn: reading and converting a file takes a while.
  const sound =
    change.sound === undefined || change.sound === null
      ? change.sound
      : await keepSound(change.sound, { canReadFiles: "said" in by });
  const normalizedChange: KeptChange =
    hasPerson &&
    change.person !== undefined &&
    change.person !== null &&
    change.hiddenInLife !== undefined &&
    resolvedCanon !== undefined
      ? { ...change, person: resolvedCanon(change.person), sound }
      : { ...change, sound };
  return await inChatMarksTurn(() => {
    const messagingOf = readOnceEach(messaging);
    // Stored keys and the change's refs both as their sources name the chats now, so the write lands on the keys a read shows.
    const c: KeptChange = normalizedChange.chats
      ? {
          ...normalizedChange,
          chats: normalizedChange.chats.map((x) => ({
            ...x,
            chat: foldedRefOf(x.chat, messagingOf),
          })),
        }
      : normalizedChange;
    const before = readChatMarks(clock(), messagingOf);
    const after = marksAfter(before, c, resolvedCanon);
    const advances = advancesOf(c, messagingOf);
    // Every read that can throw runs before the first write, so the change lands whole or not at all.
    const kept = readChatReadThrough(messagingOf);
    const through =
      advances.length > 0
        ? readThroughAfter(kept, advances, messagingOf)
        : kept;
    const stored = (f: ChatMarksFile): string =>
      JSON.stringify([
        chatFiltersOf(f),
        f.chats,
        f.people,
        f.matters ?? {},
        f.sources,
      ]);
    const isMarked = stored(before) !== stored(after);
    if (isMarked) {
      writeMarks(before, after, c, by);
    }
    if (advances.length > 0) {
      writeJson(CHAT_READ_THROUGH, through);
    }
    return Promise.resolve({
      // Whether anything stored changed: a write receipt only then.
      changed: isMarked || JSON.stringify(kept) !== JSON.stringify(through),
      marks: scopesOf(c).map((scope) => ({
        scope,
        ...(scope === LIST_SCOPE && c.filter
          ? { filters: chatFiltersOf(after) }
          : {}),
        ...((after.chats[scope] ??
          after.people[scope] ??
          after.matters?.[scope] ??
          after.sources[scope] ??
          {}) as ChatMarks),
        ...(through.chats[scope]
          ? { readInLifeThrough: through.chats[scope] }
          : {}),
      })),
    });
  });
}
