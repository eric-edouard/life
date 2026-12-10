import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
} from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { writeWhole } from "../core/files";
import { digest } from "../core/hash";
import { log } from "../core/log";
import { OWNER_DATA_DIR } from "../core/paths";
import { ShapeReport, shapeKeysOf, shapeOf } from "../core/shape-report";
import type { SourceEvent } from "../records/source";
import type {
  Descriptor,
  ExportDoor,
  Holding,
  JudgedImportPlan,
  Newest,
} from "./contract";

// His conversations with AI assistants, from the exports of claude.ai and ChatGPT (~/Life/docs/
// claude-import-scope-2026-10-21.md). Each export is kept as it came in `imports/<source>/` in his data (an export
// copy, never replaced or merged); a conversation reads from the copy holding its latest version. Memory takes his own
// messages only, pruned by code: every pruned message is searched, and only the conversations the import step kept as
// about his life become memory (the `not-kept` rule, units.ts). `fetch` gives one back whole, the assistant's turns too.

export type Assistant = "chatgpt" | "claude";

/** A message of a conversation as both exports reduce to: who wrote it, its words, and the files it carried as tags. */
export interface ExportMessage {
  at: string;
  fromMe: boolean;
  id: string;
  tags?: string[];
  text: string;
}

/** A conversation as both exports reduce to: its turns in order, and when the export says it was last updated. */
export interface Conversation {
  id: string;
  messages: ExportMessage[];
  title: string;
  updatedAt: string;
}

const iso = (s: number | string) =>
  new Date(typeof s === "number" ? s * 1000 : s).toISOString();

/** When a conversation was last updated: the export's word, or its newest turn if that is later. */
const updatedOf = (
  stated: number | string | null | undefined,
  turns: ExportMessage[]
) =>
  [...(stated ? [iso(stated)] : []), ...turns.map((m) => m.at)].sort().at(-1) ??
  "";

// The exports are undocumented and change: only the fields read here are checked, the rest pass.
const ClaudeExport = z.array(
  z.looseObject({
    chat_messages: z.array(
      z.looseObject({
        content: z
          .array(
            z.looseObject({ text: z.string().nullish(), type: z.string() })
          )
          .nullish(),
        created_at: z.string(),
        files: z
          .array(z.looseObject({ file_name: z.string().nullish() }))
          .nullish(),
        sender: z.string(),
        text: z.string().nullish(),
        uuid: z.string(),
      })
    ),
    name: z.string().nullish(),
    updated_at: z.string().nullish(),
    uuid: z.string(),
  })
);

/** A message's files as tags, a file with no name left out. */
const tagsOf = (files?: { file_name?: string | null }[] | null) => {
  const tags = (files ?? []).flatMap((f) =>
    f.file_name ? [`[file ${f.file_name}]`] : []
  );
  return tags.length ? { tags } : {};
};

/** claude.ai's `conversations.json`: an array of conversations, each its `chat_messages` (`sender` human or assistant). */
function parseClaude(json: unknown): Conversation[] {
  return ClaudeExport.parse(json).map((c) => {
    const messages = c.chat_messages.map(
      (m): ExportMessage => ({
        at: iso(m.created_at),
        fromMe: m.sender === "human",
        id: m.uuid,
        ...tagsOf(m.files),
        // Newer exports carry the text in `content` blocks too; `text` is the whole message.
        text: (
          m.text ||
          (m.content ?? [])
            .flatMap((b) => (b.type === "text" && b.text ? [b.text] : []))
            .join("\n")
        ).trim(),
      })
    );
    return {
      id: c.uuid,
      messages,
      title: c.name || "(untitled)",
      updatedAt: updatedOf(c.updated_at, messages),
    };
  });
}

const Node = z.looseObject({
  message: z
    .looseObject({
      author: z.looseObject({ role: z.string() }),
      content: z.looseObject({
        content_type: z.string(),
        parts: z.array(z.unknown()).nullish(),
      }),
      create_time: z.number().nullish(),
      id: z.string(),
      metadata: z
        .looseObject({
          is_visually_hidden_from_conversation: z.boolean().nullish(),
        })
        .nullish(),
    })
    .nullish(),
  parent: z.string().nullish(),
});
const ChatgptExport = z.array(
  z.looseObject({
    conversation_id: z.string().nullish(),
    create_time: z.number(),
    current_node: z.string().nullish(),
    id: z.string().nullish(),
    mapping: z.record(z.string(), Node),
    title: z.string().nullish(),
    update_time: z.number().nullish(),
  })
);

/** A ChatGPT message part's words: a string, or what voice mode heard him say (`audio_transcription`); else none. */
const partText = (p: unknown) =>
  typeof p === "string"
    ? p
    : (z
        .object({
          content_type: z.literal("audio_transcription"),
          text: z.string(),
        })
        .safeParse(p).data?.text ?? "");

/** A ChatGPT message part that is a file, not words, as a tag. */
const partTag = (p: unknown) =>
  typeof p === "string" || partText(p)
    ? []
    : [
        z
          .object({ content_type: z.literal("image_asset_pointer") })
          .safeParse(p).success
          ? "[image]"
          : "[attachment]",
      ];

/**
 * ChatGPT's `conversations.json`: each conversation a tree of messages (`mapping`); the one he saw is the branch from
 * `current_node` back to the root (edited and regenerated turns are other branches). His are `author.role` user, the
 * assistant's `assistant`; a hidden one is his custom instructions, not a message.
 */
function parseChatgpt(json: unknown): Conversation[] {
  return ChatgptExport.parse(json).map((c) => {
    const branch: z.infer<typeof Node>[] = [];
    for (
      let node = c.current_node ? c.mapping[c.current_node] : undefined;
      node;
      node = node.parent ? c.mapping[node.parent] : undefined
    ) {
      branch.unshift(node);
    }
    const messages = branch.flatMap(({ message: m }): ExportMessage[] => {
      if (
        !(m && ["assistant", "user"].includes(m.author.role)) ||
        m.metadata?.is_visually_hidden_from_conversation ||
        !["multimodal_text", "text"].includes(m.content.content_type)
      ) {
        return [];
      }
      const parts = m.content.parts ?? [];
      const tags = parts.flatMap(partTag);
      return [
        {
          at: iso(m.create_time ?? c.create_time),
          fromMe: m.author.role === "user",
          id: m.id,
          ...(tags.length ? { tags } : {}),
          text: parts.map(partText).filter(Boolean).join("\n").trim(),
        },
      ];
    });
    return {
      id: c.conversation_id ?? c.id ?? String(c.create_time),
      messages,
      title: c.title || "(untitled)",
      updatedAt: updatedOf(c.update_time, messages),
    };
  });
}

/** Each export's reader, and how its conversations are told apart (both name their file `conversations`). */
export const FORMATS: Record<
  Assistant,
  {
    label: string;
    parse: (json: unknown) => Conversation[];
    test: (c: Record<string, unknown>) => boolean;
  }
> = {
  chatgpt: {
    label: "ChatGPT",
    parse: parseChatgpt,
    test: (c) => "mapping" in c,
  },
  claude: {
    label: "Claude",
    parse: parseClaude,
    test: (c) => "chat_messages" in c,
  },
};

/** Which export a parsed `conversations.json` is, from its first conversation. */
export const formatOf = (json: unknown) =>
  (Object.keys(FORMATS) as Assistant[]).find((a) => {
    const first = Array.isArray(json) ? json[0] : undefined;
    return first && typeof first === "object" && FORMATS[a].test(first);
  });

const FENCE =
  /```|^(\+\+\+|---|@@) |^diff --git|Traceback \(most recent call last\)|^\s+at .+:\d+:\d+\)?$/m;
const STRUCTURED = /^\s*(#{1,6} |[-*] |\d+\. |\|)/gm;
const TAG_LED = /^\s*<[a-z][\w-]*>/;
const BRIEF = /^Background \(from the session/;

/**
 * Whether a message of his is kept (the scope's measured rules): no code, diffs, stack traces or logs; nothing over
 * 6,000 characters, nor over 2,000 that is a pasted document (5 or more headings, list items or table rows); no
 * tag-led line (a tool's notice) and no brief an agent wrote.
 */
export function kept(text: string) {
  if (
    !text ||
    text.length > 6000 ||
    FENCE.test(text) ||
    TAG_LED.test(text) ||
    BRIEF.test(text)
  ) {
    return false;
  }
  return text.length <= 2000 || (text.match(STRUCTURED)?.length ?? 0) < 5;
}

/** Conversations (his messages only) with the kept ones (an identical message seen before dropped: a resend, a fork). */
export function pruned(all: Conversation[]) {
  const seen = new Set<string>();
  return all.flatMap((c) => {
    const messages = c.messages.filter((m) => {
      const fresh = kept(m.text) && !seen.has(m.text);
      seen.add(m.text);
      return fresh;
    });
    return messages.length > 0 ? [{ ...c, messages }] : [];
  });
}

/**
 * An export as read: its conversations with his messages only (the assistant's turns are not memory). One whose
 * structure is not recognized is a `ShapeReport` (its keys alone: the export's words are his).
 */
export function parsedExport(source: Assistant, json: unknown) {
  try {
    return FORMATS[source]
      .parse(json)
      .map((c) => ({ ...c, messages: c.messages.filter((m) => m.fromMe) }));
  } catch {
    // biome-ignore lint/style/useErrorCause: the parser's own error can quote the export's words; its shape alone leaves
    throw shapeOf("assistant-export", { keys: shapeKeysOf(json) });
  }
}

/** Where an assistant's export copies are kept in his data. */
export const exportsDir = (source: Assistant, data = OWNER_DATA_DIR) =>
  join(data, "imports", source);

/** An export copy's file: `conversations.json`, or `conversations.<12 hex of its bytes>.json` for a later one. */
const COPY = /^conversations(\.[0-9a-f]{12})?\.json$/;

/** Whether an export copy is kept, from its file alone: a check that never parses an export, so it never throws. */
export const hasExportCopy = (source: Assistant, dir = exportsDir(source)) =>
  existsSync(dir) && readdirSync(dir).some((f) => COPY.test(f));

/** A file of a ChatGPT export too large for one: `conversations-000.json`, `-001`… */
const PART = /^conversations-\d+\.json$/;

/** An export folder's conversation files: its `conversations.json`, else a large ChatGPT export's parts by their number; none for anything else. */
function exportFilesOf(folder: string) {
  if (!statSync(folder, { throwIfNoEntry: false })?.isDirectory()) {
    return [];
  }
  if (existsSync(join(folder, "conversations.json"))) {
    return ["conversations.json"];
  }
  return readdirSync(folder)
    .filter((f) => PART.test(f))
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
}

/** An export folder's conversations as JSON, and the one file kept of them (`copy`): its `conversations.json`, or its parts joined. */
function exportJsonOf(folder: string, files = exportFilesOf(folder)) {
  if (files[0] === "conversations.json") {
    const copy = readFileSync(join(folder, files[0]));
    return { copy, json: JSON.parse(copy.toString("utf8")) as unknown };
  }
  const json = files.flatMap((f): unknown =>
    JSON.parse(readFileSync(join(folder, f), "utf8"))
  );
  return { copy: Buffer.from(JSON.stringify(json)), json };
}

/** An export folder's conversations: which assistant's they are, his messages only, and the one file kept of them (`copy`). */
export function readAssistantExport(folder: string) {
  const { copy, json } = exportJsonOf(folder);
  const source = formatOf(json);
  if (!source) {
    throw new Error(`${folder} is neither a claude.ai nor a ChatGPT export`);
  }
  return { conversations: parsedExport(source, json), copy, source };
}

const sameAssistantMessages = (a: Conversation | undefined, b: Conversation) =>
  a?.messages.length === b.messages.length &&
  b.messages.every(
    (m, i) => m.id === a.messages[i]?.id && m.text === a.messages[i]?.text
  );

/** Plans what importing `folder` into assistant `name` would change, merged across existing export copies. */
function planAssistantExport(
  name: Assistant,
  folder: string
): JudgedImportPlan {
  const { conversations, copy, source } = readAssistantExport(folder);
  if (source !== name) {
    throw new Error(`${folder} is a ${source} export, not ${name}`);
  }
  const copies = exportCopiesOf(source);
  const have = copies.find(
    (c) =>
      statSync(c.path).size === copy.length && readFileSync(c.path).equals(copy)
  );
  // Without the copy holding these bytes, so a rerun after a crash plans the same changes again.
  const others = copies.filter((c) => c !== have);
  const before = latestVersions(others);
  const after = latestVersions([
    ...others,
    copyOf(have?.path ?? "", conversations),
  ]);
  const merged = pruned([...after.values()].map((v) => v.latest));
  const changed = [...after]
    .filter(
      ([id, v]) => !sameAssistantMessages(before.get(id)?.latest, v.latest)
    )
    .map(([id, v]) => ({ before: before.get(id)?.latest, now: v.latest }));
  return { after, changed, have: Boolean(have), merged, source };
}

/**
 * An assistant's export through `import`: a folder holding its conversations in its own format. Kept as a copy of its
 * own beside the older ones, never replacing or merging one; the import's judging (`memory/imports.ts`) runs before.
 * ponytail: each check parses the export again (a one-off command); keep one parse if a large export is slow.
 */
const assistantExportDoor = (name: Assistant): ExportDoor => ({
  isExport(folder) {
    const files = exportFilesOf(folder);
    return (
      files.length > 0 && formatOf(exportJsonOf(folder, files).json) === name
    );
  },
  judgeable: {
    isKeptText: kept,
    plan: (folder) => planAssistantExport(name, folder),
  },
  keep(folder) {
    const { copy } = exportJsonOf(folder);
    const dir = exportsDir(name);
    mkdirSync(dir, { recursive: true });
    const file = hasExportCopy(name, dir)
      ? `conversations.${digest("sha256", copy, 12)}.json`
      : "conversations.json";
    writeWhole(join(dir, file), copy);
    return {};
  },
  paused: (dirs) => unreadableCopiesOf(name, exportsDir(name, dirs.data)),
});

export interface Copy {
  conversations: Conversation[];
  path: string;
  updatedAt: string;
}

/** An export copy from its conversations: its update time is the newest any holds, which is where copy order starts. */
export const copyOf = (path: string, conversations: Conversation[]): Copy => ({
  conversations,
  path,
  updatedAt:
    conversations
      .map((c) => c.updatedAt)
      .sort()
      .at(-1) ?? "",
});

const memo = new Map<string, Copy & { mtime: number }>();
/** Oldest first by the newest update each copy holds, never by name: the one definition of copy order. */
const inCopyOrder = (copies: Copy[]) =>
  [...copies].sort(
    (a, b) =>
      a.updatedAt.localeCompare(b.updatedAt) || a.path.localeCompare(b.path)
  );

/** The copies Life cannot read, by path: their mtime and shape. Skipped as they are, read again when the file or Life changes. */
const unreadable = new Map<string, { mtime: number; report: ShapeReport }>();

/** One copy Life does not recognize, said once and skipped: its shape alone (its own words never reach the log). */
function reportUnknownCopy(
  source: Assistant,
  file: string,
  error: unknown
): ShapeReport {
  const shape =
    error instanceof ShapeReport
      ? error.fields
      : shapeOf("assistant-export").fields;
  const report = shapeOf(shape.format, {
    ...shape,
    files: [file, ...shape.files],
  });
  log("run.error", { ...report.fields, source, step: "import.shape" });
  return report;
}

/** The shape reports of an assistant's copies Life cannot read now, each with when it was copied (`exportCopiesOf` finds them as it reads). */
function unreadableCopiesOf(source: Assistant, dir = exportsDir(source)) {
  exportCopiesOf(source, dir);
  return [...unreadable]
    .filter(([path]) => path.startsWith(join(dir, "/")))
    .map(([, { mtime, report }]) => ({
      at: new Date(mtime).toISOString(),
      report,
    }));
}

/**
 * The export copies kept for an assistant, in copy order, each with his messages and update times. Each is parsed once
 * per process (and again only when its file changes): a unit's `builtFor` reads its source again. A copy whose
 * structure is not recognized is skipped, never a failed night: nothing is stored, and the next process (an update)
 * reads it again, so a fixed parser resumes it by itself.
 */
export function exportCopiesOf(source: Assistant, dir = exportsDir(source)) {
  if (!existsSync(dir)) {
    return [];
  }
  return inCopyOrder(
    readdirSync(dir)
      .filter((f) => COPY.test(f))
      .flatMap((f): Copy[] => {
        const path = join(dir, f);
        const { mtimeMs } = statSync(path);
        const hit = memo.get(path);
        if (hit?.mtime === mtimeMs) {
          return [hit];
        }
        if (unreadable.get(path)?.mtime === mtimeMs) {
          return [];
        }
        try {
          const copy = {
            ...copyOf(
              path,
              parsedExport(source, JSON.parse(readFileSync(path, "utf8")))
            ),
            mtime: mtimeMs,
          };
          memo.set(path, copy);
          return [copy];
        } catch (error) {
          unreadable.set(path, {
            mtime: mtimeMs,
            report: reportUnknownCopy(source, f, error),
          });
          return [];
        }
      })
  );
}

/**
 * Each conversation once: its latest version (the export says it was updated last; a tie goes to the later copy) with
 * the path of the copy holding it, and its first version. Where it sits is where the oldest copy holding it has it,
 * new ones following in their copy's order, so one copy reads exactly as itself.
 */
export function latestVersions(copies: Copy[]) {
  const versions = new Map<
    string,
    { first: Conversation; latest: Conversation; path: string }
  >();
  for (const { conversations, path } of inCopyOrder(copies)) {
    for (const c of conversations) {
      const have = versions.get(c.id);
      if (!have || c.updatedAt >= have.latest.updatedAt) {
        versions.set(c.id, { first: have?.first ?? c, latest: c, path });
      }
    }
  }
  return versions;
}

interface IndexedTurn {
  atMs: number;
  event: SourceEvent;
}

const mergedMemo = new Map<
  string,
  { copies: Copy[]; result: Conversation[]; turns: IndexedTurn[] }
>();

function mergedOf(source: Assistant, dir = exportsDir(source)) {
  const copies = exportCopiesOf(source, dir);
  const key = `${source}\0${dir}`;
  const hit = mergedMemo.get(key);
  if (
    hit &&
    hit.copies.length === copies.length &&
    hit.copies.every((c, i) => c === copies[i])
  ) {
    return hit;
  }
  const result = pruned(
    [...latestVersions(copies).values()].map((v) => v.latest)
  );
  const { label } = FORMATS[source];
  const turns: IndexedTurn[] = result
    .flatMap((c) =>
      c.messages.map(
        (m): IndexedTurn => ({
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
        })
      )
    )
    .sort((a, b) => a.atMs - b.atMs || a.event.at.localeCompare(b.event.at));
  const entry = { copies, result, turns };
  mergedMemo.set(key, entry);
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
 * The conversations as memory reads them: each at its latest version, pruned. Merged again only when a copy was added
 * or changed (the copies are the memoised ones, so identity says so): status, search and every unit read this.
 */
export const conversationsOf = (source: Assistant, dir = exportsDir(source)) =>
  mergedOf(source, dir).result;

let lastRead: {
  conversation: Conversation;
  key: string;
  mtime: number;
} | null = null;
/**
 * One conversation whole, every turn of its latest version (`<source>:<id>`, as search cites it), or none. Parsed on
 * demand from the copy holding it; the last one is kept, so paging through it does not read the copy again.
 */
export function readImportedConversation(key: string, dir?: string) {
  const source = (Object.keys(FORMATS) as Assistant[]).find((a) =>
    key.startsWith(`${a}:`)
  );
  const found = source
    ? latestVersions(exportCopiesOf(source, dir)).get(
        key.slice(`${source}:`.length)
      )
    : undefined;
  if (!(source && found)) {
    return;
  }
  const { mtimeMs } = statSync(found.path);
  if (lastRead?.key !== found.path + key || lastRead.mtime !== mtimeMs) {
    const conversation = FORMATS[source]
      .parse(JSON.parse(readFileSync(found.path, "utf8")))
      .find((c) => c.id === found.latest.id);
    lastRead = conversation
      ? { conversation, key: found.path + key, mtime: mtimeMs }
      : null;
  }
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
  const { result, turns } = mergedOf(source);
  return {
    count: result.length,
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

// His claude.ai and ChatGPT history, imported from their exports (memory/imports.ts): it gets new items only when he
// imports a newer export, so its card is never amber; its newest is his newest imported message.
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
