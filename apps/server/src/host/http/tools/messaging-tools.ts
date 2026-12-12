import { join } from "node:path";
import { z } from "zod";
import type { FilePart } from "../../../core/chat-file-token";
import { chatFileTokenOf } from "../../../core/chat-file-token";
import { clock } from "../../../core/clock";
import { reportToDeveloper } from "../../../core/developer-reporting";
import { readJson } from "../../../core/files";
import {
  CHAT_LEASES,
  LIFE_STATE_DIR,
  QUICK_SUGGESTIONS,
  SUGGESTION_PUSHES,
} from "../../../core/paths";
import { notDone, Refused } from "../../../core/refused";
import { secretIn } from "../../../core/secret";
import {
  chatFileShownOf,
  chatVersionsShownOf,
  isChatMessageCut,
} from "../../../memory/corrections/chat-deletions";
import { messageRefOf } from "../../../memory/corrections/deletions";
import { chatRefOf, parseRef } from "../../../memory/refs/refs";
import {
  ChatSearchCursor,
  chatsNamedOf,
  searchChatIndex,
} from "../../../memory/search/chat-search-index";
import { decode, encode } from "../../../memory/store/page-cursor";
import { idPartsOfSource } from "../../../memory/units/sources";
import { readChatVoiceNoteWords } from "../../../sources/voice-server/voice-notes";
import { voiceNoteOf } from "../../../wire/chat-message";
import { actInChatByHisWord, ChatAct } from "../../messaging/chat-acts";
import type { ChatReadDeps } from "../../messaging/chat-fold";
import { chatFoldReader, chatReadDepsNow } from "../../messaging/chat-fold";
import { takeChatLease } from "../../messaging/chat-leases";
import {
  chatListReader,
  chatPictureOf,
  chatSearchHeadsOf,
} from "../../messaging/chat-list";
import type { MessagingOf } from "../../messaging/chat-marks";
import {
  ChatMarksChange,
  changeChatMarks,
  chatOf,
} from "../../messaging/chat-marks";
import { chatPageReader } from "../../messaging/chat-page";
import type { SuggestionDeps } from "../../messaging/quick-suggestions";
import {
  answerOf,
  chatHeadOf,
  readSuggestedChats,
  readSuggestionPushes,
  StoredSuggestions,
  suggestionDepsNow,
  suggestionsFor,
} from "../../messaging/quick-suggestions";
import type { TranslateDeps } from "../../messaging/translate-text";
import {
  TranslateRequest,
  translateDepsNow,
  translateText,
} from "../../messaging/translate-text";
import { connectorTool, IfNot } from "../mcp-tool";
import { sharedWrite } from "./shared-write";

// Messaging's reads, his chat marks and his chat acts (the Messaging tab), his token only: any of his apps, never a paired agent
// (`isHisOnly`; agents keep `read_chat_history`). Offered while a messaging source is on, but `read_chat_list`, always there so
// his phone's first read answers "no chats yet" rather than an unknown tool. A page's files go out as chat file tokens
// (`core/chat-file-token.ts`), never a Mac path; `/chat-files` serves them. One fold kept per process, read by the list,
// the pages and search (`chatFoldReader`).

const SEARCH_MAX = 30;
const ChatRef = z.string().startsWith("chat:");
const MessageRef = z.string().startsWith("msg:");

/** A message ref's source and read id; refused with words when `ref` is none. */
function messageOf(ref: string) {
  const r = parseRef(ref);
  if ("error" in r || r.kind !== "message") {
    throw notDone(`"${ref}" is not a message ref.`);
  }
  return { id: r.message, source: r.source as string };
}

type PageMessage = Awaited<
  ReturnType<ReturnType<typeof chatPageReader>>
>["messages"][number];

/** A page's message with each file, link image and sticker as a chat file token sealed under `key`. */
function sealedOf(m: PageMessage, key?: string) {
  const { files, link, sticker } = m;
  let seal = (_: FilePart) => "";
  if (files.length > 0 || link?.hasImage || sticker) {
    const { id, source } = messageOf(m.id);
    const { chat } = chatOf(m.chat);
    seal = (p) => chatFileTokenOf({ c: chat, i: id, p, s: source }, key);
  }
  return {
    ...m,
    files: files.map(({ part, ...f }) => ({ ...f, token: seal(part) })),
    link: link && {
      description: link.description,
      image: link.hasImage ? seal("preview") : null,
      title: link.title,
      url: link.url,
    },
    sticker: sticker && { ...sticker, token: seal("sticker") },
  };
}

/**
 * His Life-only chat marks through their one writer (`changeChatMarks`): his tap in his app at the connector, or his
 * words of this ask at Ask Life's agent tool server (`said`); `bun life chat-marks` is the terminal's agent tool server.
 */
const changeChatMarksOf = (
  messagingOf: MessagingOf,
  isOffered: () => boolean
) =>
  sharedWrite({
    access: "reversible",
    connector: { omit: ["said"] },
    agentTool: { fields: { said: z.string().min(1).max(2000) } },
    allowedAgentRoles: ["main"],
    input: ChatMarksChange.extend({
      said: z
        .string()
        .min(1)
        .max(2000)
        .optional()
        .describe("His words of this ask, verbatim"),
    }),
    isHisOnly: true,
    isOffered,
    name: "change_local_chat_state",
    run: async ({ said, ...change }, caller) => {
      const done = await changeChatMarks(
        change,
        caller.byOf(said),
        messagingOf
      );
      caller.acted({ kind: "done" });
      return done;
    },
    says: [
      "Life-only chat marks: pin, mute, archive, hide.",
      "On his tap, or (Ask Life only) on his words. Changes Life-only marks, never the network's: for `chats` (one, or a merged row's members) pin (an order), mute until, archive, marked unread, hide or unhide messages, read in Life through; for a `person` or a `source` only `notify` (`null`: back to the default). Exactly one scope. Each mark is one line in his action log naming the app or his words.",
    ],
  });

/** His chat marks over the messaging sources of `deps` (a test's, or his live ones). */
export const changeChatMarksOver = (deps: ChatReadDeps) =>
  changeChatMarksOf(
    (source) => deps.sources().find((s) => s.name === source)?.messaging,
    () => deps.sources().length > 0
  );

/** His chat marks over his live sources, at the connector and Ask Life's agent tool server (`SHARED_WRITES`). */
export const CHANGE_CHAT_MARKS = changeChatMarksOver(chatReadDepsNow);

/** What the model-calling reads use beside the chat reads (`SuggestionDeps`, `TranslateDeps`), a test's or Life's. */
interface ModelReads {
  pushes: string;
  suggestions: SuggestionDeps;
  translate: TranslateDeps;
}

const isAsked = (
  sources: readonly string[] | null | undefined,
  source: string
): boolean => !sources || sources.includes(source);

/** The Messaging tools over `deps` (his live sources by default); `key`, the chat file key (a test's); `model`, the reads that call a model. */
export function messagingToolsOf(
  deps: ChatReadDeps = chatReadDepsNow,
  key?: string,
  model: ModelReads = {
    pushes: SUGGESTION_PUSHES,
    suggestions: suggestionDepsNow,
    translate: translateDepsNow,
  },
  readFold = chatFoldReader(deps),
  readList = chatListReader(readFold, () =>
    readSuggestedChats(model.suggestions.dir)
  )
) {
  const readPage = chatPageReader(readFold);
  let searchHeads:
    | { stamp: string; rows: ReturnType<typeof chatSearchHeadsOf> }
    | undefined;
  const isOffered = () => deps.sources().length > 0;
  const messagingOf = (source: string) =>
    deps.sources().find((s) => s.name === source)?.messaging;
  return [
    connectorTool({
      access: "read",
      input: z.object({
        archived: z.boolean().optional(),
        before: z.string().nullish(),
        ifNot: IfNot.nullish(),
        limit: z.int().min(1).max(100).optional(),
        merged: z.boolean().optional(),
        sources: z.array(z.string()).nullish(),
      }),
      isHisOnly: true,
      name: "read_chat_list",
      run: (a, { isHisPhone }) => readList(a, isHisPhone === true),
      says: [
        "His chats on every app but mail, as Messaging lists them.",
        "His chats on every messaging app but mail, newest first (pinned first), as the Messaging tab lists them: each row's last message, unread, marks and open draft; `networkReach` per app. `merged`: one row per person. Paged by `earlier`. With no messaging source on: no chats.",
      ],
      surfaces: ["connector"],
    }),
    connectorTool({
      access: "read",
      input: z.object({
        after: z.string().nullish(),
        around: MessageRef.nullish(),
        before: z.string().nullish(),
        chat: ChatRef.nullish(),
        limit: z.int().min(1).max(60).optional(),
        person: z.string().startsWith("person:").nullish(),
        watch: z.boolean().optional(),
      }),
      // His open chat's lease (`takeChatLease`): Life-side state, not a write.
      effects: [CHAT_LEASES],
      isHisOnly: true,
      isOffered,
      name: "read_messaging_chat_page",
      run: async ({ watch, ...a }) => {
        const page = await readPage(a);
        // The page is open on his phone: its lease drives what only an open chat gets (iMessage typing).
        if (watch && a.chat) {
          takeChatLease(a.chat);
        }
        let pageKey = key;
        return {
          ...page,
          messages: page.messages.map((m) => {
            if (m.files.length || m.link?.hasImage || m.sticker) {
              pageKey ??= secretIn("chatFileKey");
            }
            return sealedOf(m, pageKey);
          }),
        };
      },
      says: [
        "One chat's messages, or one person's chats merged.",
        "One chat's messages (`chat`), or one person's 1:1 chats merged (`person`), newest first, before or after a cursor or `around` a message: text, files (as tokens for `/chat-files`), reactions, replies, edits, deletions by their sender, calls, read points, the chat's Life-only marks (a merged page's folded) and its open draft. `watch: true`: the page is open (a 60 s lease, renewed while it stays open).",
      ],
      surfaces: ["connector"],
    }),
    connectorTool({
      access: "read",
      input: z.object({ message: MessageRef }),
      isHisOnly: true,
      isOffered,
      name: "read_message_versions",
      run: ({ message }) => {
        const { id, source } = messageOf(message);
        const m = messagingOf(source);
        if (!m) {
          throw notDone(`${source} is not on in Messaging.`);
        }
        const versions = m.versions(
          idPartsOfSource(source, id)?.chat ?? "",
          id
        );
        return Promise.resolve({
          versions: chatVersionsShownOf(source, id, versions, deps.deletions()),
        });
      },
      says: "An edited chat message's texts, oldest first.",
      surfaces: ["connector"],
    }),
    connectorTool({
      access: "read",
      input: z
        .object({
          chat: ChatRef.optional(),
          pushId: z.string().min(1).max(64).optional(),
        })
        .strict(),
      // Its suggestions kept for a while (`suggestionsFor`): Life-side state, not a write.
      effects: [QUICK_SUGGESTIONS],
      isHisOnly: true,
      isOffered,
      name: "read_quick_suggestions",
      run: async (a) => {
        if (a.chat) {
          const { file: _, ...answer } = await suggestionsFor(
            a.chat,
            model.suggestions
          );
          return answer;
        }
        if (!a.pushId) {
          throw new Refused(
            "invalid_arguments",
            "Not read: give a chat or a pushId."
          );
        }
        const push = readSuggestionPushes(model.pushes)[a.pushId];
        const found = push && (await model.suggestions.chat(push.chat));
        if (!(push && found)) {
          return { chat: null, state: "gone" };
        }
        const head = chatHeadOf(found.chat);
        const [newest] = found.chat.messages;
        const stored = StoredSuggestions.safeParse(
          readJson(join(model.suggestions.dir, push.file))
        );
        if (
          !(newest && stored.success) ||
          messageRefOf(found.chat.source, newest.id) !== push.forMessage
        ) {
          return { chat: head, state: "gone" };
        }
        // The notification's strip: the chat's last three messages, oldest first.
        const page = await readPage({ chat: push.chat, limit: 3 });
        return {
          ...answerOf(head, stored.data),
          recent: page.messages.toReversed().map((m) => sealedOf(m, key)),
        };
      },
      says: [
        "Life's quick suggestions for a chat.",
        "Up to three replies Life drafted for a chat he has not answered (`chat`), in his style there, or the ones its notification named (`pushId`, with the chat's last three messages as `recent`). Made on his provider from the chat's last 30 messages and its style (off: mute or archive the chat, or set its notifications off). Answers `ready` with `suggestions` (each its `bubbles` and, when the chat's language is translated for him, `translations`), `none` with `why`, `being made` while the chat's style is, or `gone` once the chat moved on.",
      ],
      surfaces: ["connector"],
    }),
    connectorTool({
      access: "read",
      input: TranslateRequest,
      isHisOnly: true,
      isOffered,
      name: "adapt_message_to_chat_language",
      run: (a) => translateText(a, model.translate),
      says: [
        "His words in a chat's language, as he writes there.",
        "On his tap of Better wording: his `text` written in `into` (a BCP 47 code) the way he writes in `chat`. His words, the target, the chat's last 10 messages and its style go to his provider (off: don't tap it). Answers `{text}`; nothing is stored.",
      ],
      surfaces: ["connector"],
    }),
    connectorTool({
      access: "read",
      input: z.object({ message: MessageRef }),
      isHisOnly: true,
      isOffered,
      name: "read_voice_note_transcript",
      run: async ({ message }) => {
        const { id, source } = messageOf(message);
        const reads = messagingOf(source);
        const chat =
          idPartsOfSource(source, id)?.chat ?? reads?.chatOfMessage?.(id);
        const m = chat
          ? reads?.page(chat, { around: id }, 1).find((x) => x.id === id)
          : undefined;
        const file = m && voiceNoteOf(m);
        // What he deleted or cut is never heard: no words, nothing sent.
        const d = deps.deletions();
        const shown =
          m &&
          file &&
          (isChatMessageCut(source, id, d)
            ? undefined
            : chatFileShownOf(
                source,
                id,
                file,
                { file: m.files.indexOf(file) },
                d
              ));
        if (!(m && shown?.path && shown.present)) {
          return { text: "", words: [] };
        }
        const heard = await readChatVoiceNoteWords(
          { mime: shown.mime, path: shown.path },
          m.at
        );
        if (!heard) {
          throw new Refused(
            "not_done",
            "Not now: the voice server can't hear it right now; try again in a minute."
          );
        }
        return heard;
      },
      says: [
        "A voice note's words with their times.",
        "A chat voice note's words (`message`) and each word's times (`words`: [start, end, length] in ms from the note's start and UTF-16 units of `text`, with the spacing before it), for lighting them as it plays. Heard by the voice server once; a note heard before times were kept is heard again once, by its transcription provider (ElevenLabs Scribe for Thai), off with the voice server's transcription switch. A note he deleted or cut words from, or not on this Mac: no words.",
      ],
      surfaces: ["connector"],
    }),
    connectorTool({
      access: "read",
      input: z.object({
        before: z.string().nullish(),
        chat: ChatRef.nullish(),
        limit: z.int().min(1).max(SEARCH_MAX).optional(),
        q: z.string().min(1),
        sources: z.array(z.string()).nullish(),
      }),
      isHisOnly: true,
      isOffered,
      name: "search_chat_messages",
      run: async ({ before, chat, limit, q, sources }, caller) => {
        const started = clock().getTime();
        const fold = await readFold();
        if (searchHeads?.stamp !== fold.stamp) {
          searchHeads = { rows: chatSearchHeadsOf(fold), stamp: fold.stamp };
        }
        const rows = new Map(
          searchHeads.rows.flatMap((r) =>
            r.ref && isAsked(sources, r.source) ? [[r.ref, r] as const] : []
          )
        );
        const headOf = (ref: string, source: string, name: string) => {
          const row = rows.get(ref);
          const entry = fold.entries.get(ref);
          return {
            name: row?.name ?? name,
            picture: entry ? chatPictureOf(entry, fold) : null,
            ref,
            source,
          };
        };
        const found = searchChatIndex(
          q,
          fold.sources.filter((s) => isAsked(sources, s.name)),
          fold.deletions,
          {
            ...(before ? { before: decode(before, ChatSearchCursor) } : {}),
            ...(chat ? { chat: chatOf(chat) } : {}),
          },
          limit ?? SEARCH_MAX
        );
        if (caller.isHisPhone && !before) {
          reportToDeveloper(LIFE_STATE_DIR, "messages_searched", started);
        }
        return {
          chats: chatsNamedOf(q, [...rows.values()]).map((r) =>
            headOf(r.ref as string, r.source, r.name)
          ),
          earlier: found.earlier && encode(found.earlier),
          hits: found.hits.flatMap(({ message: m, snippet, source }) => {
            const ref = chatRefOf(source, m.chat);
            // His hidden messages are never hits.
            return fold.marks[ref]?.hidden?.includes(m.id)
              ? []
              : [
                  {
                    chat: headOf(ref, source, m.chat),
                    message: {
                      at: m.at,
                      fromMe: m.fromMe,
                      id: messageRefOf(source, m.id),
                      senderName: m.fromMe ? "You" : m.senderName,
                      snippet,
                    },
                  },
                ];
          }),
        };
      },
      says: [
        "Searches his chat messages.",
        "His chat messages holding every word of `q`, newest first, each with its chat and a snippet (matches between \\u0002 and \\u0003), and up to 5 chats named like `q`. Narrow by `sources` or one `chat`; page by `earlier`.",
      ],
      surfaces: ["connector"],
    }),
    connectorTool({
      access: "write",
      input: ChatAct,
      isHisOnly: true,
      isOffered,
      name: "act_in_chat",
      run: (a, caller) =>
        actInChatByHisWord(a, {
          clientId: caller.reader.kind === "app" ? caller.reader.clientId : "",
          isHisPhone: caller.isHisPhone === true,
        }),
      says: [
        "His chat acts, from his phone's app only.",
        "His phone's Life app only, on his tap; no words leave. `act`: `unreact` (`message`, `key`: his own reaction removed), `unsend` (`message`, `confirmed: true`: his own message deleted for everyone, within the chat's window), `read` (`message`: read in Life through it at once, then his read receipt when he turned receipts on for that network), `typing` (`typing` true or false, when he turned typing on). Answers `{done: true}`, `{done: false, skipped}`, `{done: false, unsure}` or `{refused}`.",
      ],
      surfaces: ["connector"],
    }),
  ];
}

const liveFold = chatFoldReader();
const liveList = chatListReader(liveFold, () =>
  readSuggestedChats(suggestionDepsNow.dir)
);
export const MESSAGING_TOOLS = messagingToolsOf(
  undefined,
  undefined,
  undefined,
  liveFold,
  liveList
);

/** The live fold read once at the gateway's start, so Life's start pays the whole read, never his first open of Messaging. */
export const warmChatFold = () =>
  liveList({}, true).then(
    () => undefined,
    (e: Error) => console.warn(`Life: chat fold not warmed: ${e.message}`)
  );
