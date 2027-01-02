import { z } from "zod";

import { shapeKeysOf, shapeOf } from "../../core/shape-report";

// What the assistants' exports hold, parsed: each format's conversations, the words kept and the words pruned.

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
  [
    ...(stated !== null && stated !== undefined && stated !== "" && stated !== 0
      ? [iso(stated)]
      : []),
    ...turns.map((m) => m.at),
  ]
    .sort()
    .at(-1) ?? "";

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
    f.file_name !== null && f.file_name !== undefined && f.file_name !== ""
      ? [`[file ${f.file_name}]`]
      : []
  );
  return tags.length ? { tags } : {};
};

/** claude.ai's `conversations.json`: an array of conversations, each its `chat_messages` (`sender` human or assistant). */
function parseClaude(json: unknown): Conversation[] {
  return ClaudeExport.parse(json).map((c) => {
    const messages = c.chat_messages.map((m): ExportMessage => {
      const rawText =
        m.text !== null && m.text !== undefined && m.text !== ""
          ? m.text
          : (m.content ?? [])
              .flatMap((b) =>
                b.type === "text" &&
                b.text !== null &&
                b.text !== undefined &&
                b.text !== ""
                  ? [b.text]
                  : []
              )
              .join("\n");
      return {
        at: iso(m.created_at),
        fromMe: m.sender === "human",
        id: m.uuid,
        ...tagsOf(m.files),
        // Newer exports carry the text in `content` blocks too; `text` is the whole message.
        text: rawText.trim(),
      };
    });
    return {
      id: c.uuid,
      messages,
      title:
        c.name !== null && c.name !== undefined && c.name !== ""
          ? c.name
          : "(untitled)",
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
    const seen = new Set<string>();
    let id = c.current_node ?? undefined;
    while (id !== undefined && id !== "" && !seen.has(id)) {
      seen.add(id);
      const node = Object.hasOwn(c.mapping, id) ? c.mapping[id] : undefined;
      if (!node) {
        break;
      }
      branch.push(node);
      id = node.parent ?? undefined;
    }
    branch.reverse();
    const messages = branch.flatMap(({ message: m }): ExportMessage[] => {
      if (
        !(m && ["assistant", "user"].includes(m.author.role)) ||
        m.metadata?.is_visually_hidden_from_conversation === true ||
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
      title:
        c.title !== null && c.title !== undefined && c.title !== ""
          ? c.title
          : "(untitled)",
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

const ASSISTANTS: readonly Assistant[] = ["chatgpt", "claude"];
const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null;

/** Which export a parsed `conversations.json` is, from its first conversation. */
export const formatOf = (json: unknown) =>
  ASSISTANTS.find((a) => {
    const first: unknown = Array.isArray(json) ? json[0] : undefined;
    return isRecord(first) && FORMATS[a].test(first);
  });

const FENCE =
  /```|^(\+\+\+|---|@@) |^diff --git|Traceback \(most recent call last\)|^\s+at .+:\d+:\d+\)?$/m;
const STRUCTURED = /^\s*(#{1,6} |[-*] |\d+\. |\|)/gm;
const TAG_LED = /^\s*<[a-z][\w-]*>/;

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
    text.startsWith("Background (from the session")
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
    throw shapeOf("assistant-export", { keys: shapeKeysOf(json) });
  }
}
