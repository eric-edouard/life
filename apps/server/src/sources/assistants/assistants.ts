import { MIN } from "../../core/clock";
import type { SourceEvent } from "../../records/source";
import type { Descriptor, Holding, Newest } from "../shared/contract";
import {
  assistantExportDoor,
  exportCopiesOf,
  exportsDir,
  hasExportCopy,
  latestVersions,
} from "./assistants-exports";
import type { Assistant, Conversation } from "./assistants-parse";
import { FORMATS, pruned } from "./assistants-parse";
import { readAssistantRecords } from "./assistants-records";

// His conversations with AI assistants, from the exports of claude.ai and ChatGPT (~/Life/docs/
// claude-import-scope-2026-10-21.md). Each export is kept as it came in `imports/<source>/` in his data (an export
// copy, never replaced or merged); a conversation reads from the copy holding its latest version. Memory takes his own
// messages only, pruned by code: every pruned message is searched, and only the conversations the import step kept as
// about his life become memory (the `not-kept` rule, units.ts). `fetch` gives one back whole, the assistant's turns too.

interface IndexedTurn {
  atMs: number;
  event: SourceEvent;
}

const CACHE_IDLE_MS = 3 * MIN;
const mergedMemo = new Map<
  string,
  { conversationCount: number; signature: string; turns: IndexedTurn[] }
>();
let mergedIdleTimer: ReturnType<typeof setTimeout> | undefined;
const touchMergedMemo = () => {
  clearTimeout(mergedIdleTimer);
  if (mergedMemo.size === 0) {
    mergedIdleTimer = undefined;
    return;
  }
  mergedIdleTimer = setTimeout(() => {
    mergedMemo.clear();
    mergedIdleTimer = undefined;
  }, CACHE_IDLE_MS);
  mergedIdleTimer.unref();
};

function mergedOf(source: Assistant, dir = exportsDir(source)) {
  const copies = exportCopiesOf(source, dir);
  const key = `${source}\0${dir}`;
  const signature = copies.map((c) => `${c.path}\0${c.hash}`).join("\n");
  const hit = mergedMemo.get(key);
  if (hit?.signature === signature) {
    touchMergedMemo();
    return hit;
  }
  const result = pruned(
    [...latestVersions(copies).values()].map((v) => v.latest)
  );
  const { label } = FORMATS[source];
  const turns: IndexedTurn[] = result
    .flatMap((c) =>
      c.messages.map((m): IndexedTurn => ({
        atMs: Date.parse(m.at),
        event: {
          at: m.at,
          chat: `${source}:${c.id}`,
          chatName: `Chat with ${label}: ${c.title}`,
          fromMe: true,
          id: `${source}:${c.id}/${m.id}`,
          sender: "me",
          source,
          text: m.text,
        },
      }))
    )
    .sort((a, b) => a.atMs - b.atMs || a.event.at.localeCompare(b.event.at));
  const entry = { conversationCount: result.length, signature, turns };
  mergedMemo.set(key, entry);
  touchMergedMemo();
  return entry;
}

const turnLowerBound = (turns: readonly IndexedTurn[], targetMs: number) => {
  let lo = 0;
  let hi = turns.length;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if ((turns[mid]?.atMs ?? 0) < targetMs) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  return lo;
};

/**
 * The conversations as memory reads them: each at its latest version, pruned.
 */
export const conversationsOf = (source: Assistant, dir = exportsDir(source)) =>
  pruned(
    [...latestVersions(exportCopiesOf(source, dir)).values()].map(
      (v) => v.latest
    )
  );

let lastRead: {
  conversation: Conversation;
  latest: Conversation;
} | null = null;
let lastReadIdleTimer: ReturnType<typeof setTimeout> | undefined;
const touchLastRead = () => {
  clearTimeout(lastReadIdleTimer);
  if (lastRead === null) {
    lastReadIdleTimer = undefined;
    return;
  }
  lastReadIdleTimer = setTimeout(() => {
    lastRead = null;
    lastReadIdleTimer = undefined;
  }, CACHE_IDLE_MS);
  lastReadIdleTimer.unref();
};
/**
 * One conversation whole, every turn of its latest version (`<source>:<id>`, as search cites it), or none. Parsed on
 * demand from the copy holding it; the last one is kept, so paging through it does not read the copy again.
 */
const ASSISTANTS: readonly Assistant[] = ["chatgpt", "claude"];

export function readImportedConversation(key: string, dir?: string) {
  const source = ASSISTANTS.find((a) => key.startsWith(`${a}:`));
  const found = source
    ? latestVersions(exportCopiesOf(source, dir)).get(
        key.slice(`${source}:`.length)
      )
    : undefined;
  if (!(source && found)) {
    return undefined;
  }
  if (lastRead?.latest !== found.latest) {
    const conversation = readAssistantRecords(found.path)
      .map((record) => FORMATS[source].parse([record])[0])
      .find((c) => c?.id === found.latest.id);
    lastRead = conversation ? { conversation, latest: found.latest } : null;
  }
  touchLastRead();
  return lastRead?.conversation;
}

/**
 * His pruned messages since `since`, as events, oldest first: a conversation is a chat (its title says it was with an
 * assistant, so the memory steps read it as such), cut into a unit per local day. Binary-searches the time-sorted
 * projection in O(log N + K).
 */
export const readAssistant =
  (source: Assistant) =>
  (
    since: Date,
    before?: Date,
    { dir }: { dir?: string } = {}
  ): SourceEvent[] => {
    const { turns } = mergedOf(source, dir);
    const start = turnLowerBound(turns, since.getTime());
    const end =
      before === undefined
        ? turns.length
        : turnLowerBound(turns, before.getTime());
    return turns.slice(start, end).map((t) => t.event);
  };

/** What an export holds: how many conversations and the first message among them. */
export const readAssistantHolding = (source: Assistant): Holding => {
  const { conversationCount, turns } = mergedOf(source);
  return {
    count: conversationCount,
    earliest: turns[0]?.event.at ?? null,
    noun: "conversations",
  };
};

/** When his newest imported message was. */
export function newestAssistant(source: Assistant): Newest {
  return {
    at: mergedOf(source).turns.at(-1)?.event.at ?? null,
  };
}

// His claude.ai and ChatGPT history, imported from their exports (memory/intake/imports.ts): it gets new items only when he
// imports a newer export, so its card is never amber; its newest is his newest imported message.
const MAP_ORDER = { chatgpt: 1, claude: 2 } as const;
export const assistantSources = (["claude", "chatgpt"] as const).map(
  (name): Descriptor => {
    const { label } = FORMATS[name];
    return {
      exports: assistantExportDoor(name),
      holding: () => readAssistantHolding(name),
      imported: true,
      integration: {
        privacy: `Read from the ${label} export file you drop in; nothing new is fetched. What Life reads goes to the AI you chose.`,
        requirements: [],
        value: {
          answer:
            "You asked whether to raise the base price; it suggested testing it on new customers.",
          ask: `What did I ask ${label} about pricing?`,
        },
      },
      kind: "own_writing",
      label,
      onMap: {
        about: `Your past conversations with ${label}.`,
        group: 3,
        noun: "conversation",
        order: MAP_ORDER[name],
      },
      activity: { saved: `${label} conversation` },
      missing: () => (hasExportCopy(name) ? undefined : "not imported"),
      name,
      newest: () => newestAssistant(name),
      read: readAssistant(name),
      readConversation: (id) =>
        id.startsWith(`${name}:`) ? readImportedConversation(id) : undefined,
      silentAfter: Number.POSITIVE_INFINITY,
    };
  }
);
