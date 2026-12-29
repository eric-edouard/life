import { PUSH_ID } from "@life/push-relay/push";
import { z } from "zod";

import type { FilePart } from "../../../core/chat-file-token";
import { chatFileTokenOf } from "../../../core/chat-file-token";
import { clock } from "../../../core/clock";
import { reportToDeveloper } from "../../../core/developer-reporting";
import { CHAT_LEASES, LIFE_STATE_DIR } from "../../../core/paths";
import { redact } from "../../../core/redact";
import { notDone, Refused } from "../../../core/refused";
import { secretIn } from "../../../core/secret";
import {
  chatFileShownOf,
  chatVersionsShownOf,
  isChatMessageCut,
} from "../../../memory/corrections/chat-deletions";
import { messageRefOf } from "../../../memory/corrections/deletions";
import { chatRefOf, parseRef } from "../../../memory/refs/refs";
import type { ChatSearchHit } from "../../../memory/search/search";
import {
  ChatSearchCursor,
  chatsNamedOf,
  searchChatIndex,
} from "../../../memory/search/search";
import { decode, encode } from "../../../memory/store/page-cursor";
import { idPartsOfSource } from "../../../memory/units/sources";
import { readChatVoiceNoteWords } from "../../../voice-server/voice-notes";
import { voiceNoteOf } from "../../../wire/chat-message";
import {
  PHONE_RECONNECT_REFUSAL,
  PHONE_REMOVE_REFUSAL,
  PhoneNetworkReconnect,
  PhoneNetworkRemove,
  reconnectMessagingNetwork,
  removeMessagingNetworkFromApp,
} from "../../bridges/network-sign-in";
import { isOwnersApp, refuseHiddenToAgent } from "../../connector/tool-call";
import { actInChatByHisWord, ChatAct } from "../../messaging/chat-acts";
import type { ChatReadDeps } from "../../messaging/chat-fold";
import { chatFoldReader, chatReadDepsNow } from "../../messaging/chat-fold";
import { takeChatLease } from "../../messaging/chat-leases";
import {
  chatListReader,
  chatPictureOf,
  chatSearchHeadsOf,
  isEntryHiddenInLife,
  partyKindOf,
} from "../../messaging/chat-list";
import type { MessagingOf } from "../../messaging/chat-marks";
import {
  ChatMarksChange,
  changeLocalChatState,
  chatOf,
} from "../../messaging/chat-marks";
import { readChatNotificationOf } from "../../messaging/chat-notification-read";
import { chatPageReader } from "../../messaging/chat-page";
import {
  hasAnyHidden,
  isGroupSenderHidden,
  NO_HIDDEN,
} from "../../messaging/hidden-in-life";
import type { TranslateDeps } from "../../messaging/translate-text";
import {
  adaptMessageToChatLanguage,
  TranslateRequest,
  translateDepsNow,
} from "../../messaging/translate-text";
import { connectorTool, IfNot } from "../mcp-tool";
import { sharedWrite } from "./shared-write";

// Messaging's reads, his chat marks and his chat acts (the Messaging tab), his token only: any of his apps, never a paired agent
// (`isHisOnly`; agents keep `read_chat_history`). Offered while a messaging source is on, but `read_chat_list`, always there so
// his phone's first read answers "no chats yet" rather than an unknown tool. A page's files go out as chat file tokens
// (`core/chat-file-token.ts`), never a Mac path; `/chat-files` serves them. One fold kept per process, read by the list,
// the pages and search (`chatFoldReader`).

const SEARCH_MAX = 30;
/** Indexed matches read at a time while filling a page of shown ones. */
const SEARCH_BATCH = 100;
const ChatRef = z.string().startsWith("chat:");
const MessageRef = z.string().startsWith("msg:");

/** A message ref's source and read id; refused with words when `ref` is none. */
function messageOf(ref: string) {
  const r = parseRef(ref);
  if ("error" in r || r.kind !== "message") {
    throw notDone(`"${ref}" is not a message ref.`);
  }
  return { id: r.message, source: r.source };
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

const AGENT_LIST_DEFAULT = 25;
const AGENT_LIST_MAX = 30;

/** Refuses worker chat-mark writes outside notification/triage marks (`notify`, `mutedUntil`, `archived`, `filter`). */
function assertWorkerChatMarksAllowed(change: ChatMarksChange) {
  const hasReadThrough = change.chats?.some(
    (c) => c.readInLifeThrough !== undefined
  );
  if (
    change.pinned !== undefined ||
    change.markedUnread !== undefined ||
    change.hide !== undefined ||
    change.unhide !== undefined ||
    change.hiddenInLife !== undefined ||
    change.matter !== undefined ||
    hasReadThrough === true
  ) {
    throw notDone(
      "workers may only change notify, mutedUntil, archived, or chat filters (never pin, unread, hide, matter, or read position)."
    );
  }
}

/**
 * Redacts previews/filter reasons and strips UI-only fields on a fresh copy so `/reads` callers stay within
 * `READ_BUDGET` and never receive unredacted message text or mutate `chatListReader`'s cached owner answer.
 */
function budgetedChatListOf(
  answer: Awaited<ReturnType<ReturnType<typeof chatListReader>>>
) {
  if ("unchanged" in answer) {
    return answer;
  }
  return {
    ...answer,
    chats: answer.chats.map(
      ({
        open: _open,
        picture: _picture,
        signals: _signals,
        takes: _takes,
        ...row
      }) => ({
        ...row,
        caught: row.caught.map((c) => ({ ...c, why: redact(c.why) })),
        draft: row.draft
          ? { ...row.draft, preview: redact(row.draft.preview) }
          : null,
        last: { ...row.last, preview: redact(row.last.preview) },
        merged:
          row.merged?.map(({ signals: _s, takes: _t, ...m }) => m) ?? null,
      })
    ),
    networkReach: answer.networkReach.map(
      ({ signals: _s, takes: _t, ...reach }) => reach
    ),
  };
}

/**
 * His Life-only chat marks through their one writer (`changeLocalChatState`): his tap in his app at the connector, his
 * words of this ask at Ask Life's agent tool server (`said`), or a registered worker quoting his assignment's words
 * (scoped to `notify`, `mutedUntil`, `archived`, and `filter`); `bun life chat-marks` is the terminal's door.
 */
const changeLocalChatStateOf = (
  messagingOf: MessagingOf,
  isOffered: () => boolean
) =>
  sharedWrite({
    access: "reversible",
    connector: { omit: ["said"] },
    // Never infer a hide from a conversation: hiddenInLife and matter scope are app-tap/CLI only.
    agentTool: {
      fields: { said: z.string().min(1).max(2000) },
      omit: ["hiddenInLife", "matter"],
    },
    allowedAgentRoles: ["main", "worker"],
    input: ChatMarksChange.extend({
      said: z
        .string()
        .min(1)
        .max(2000)
        .optional()
        .describe("{{owner}}'s words of this ask, verbatim"),
    }),
    isHisOnly: true,
    isOffered,
    name: "change_local_chat_state",
    run: async ({ said, ...change }, caller) => {
      if (caller.can.word === "agent") {
        assertWorkerChatMarksAllowed(change);
      }
      const { changed, ...done } = await changeLocalChatState(
        change,
        caller.byOf(said),
        messagingOf
      );
      if (changed) {
        caller.acted({ kind: "done", what: "Changed chat marks in Life" });
      }
      return done;
    },
    says: [
      "Life-only chat marks: notify, mute, archive, filter.",
      "On {{owner}}'s tap, Ask Life on {{owner}}'s words, or a worker quoting {{owner}}'s assignment words (workers: only `notify`, `mutedUntil`, `archived`, and `filter`). Changes Life-only marks, never the network's: for `chats` (one, or a merged row's members) notify, mute until, archive (Ask Life/app also pin, marked unread, hide or unhide messages, read in Life through); for a `person` or a `source` only `notify` (`null`: back to the default); `filter` alone changes one of {{owner}}'s chat filters, {{owner}}'s words for what to keep out of {{owner}}'s list: `words` adds one; with its `id`, new `words`, `on` or `remove`. A chat {{owner}} unarchives stays listed whatever they say. Exactly one scope. Each is one action log line naming the app or {{owner}}'s words.",
    ],
  });

/** His chat marks over the messaging sources of `deps` (a test's, or his live ones). */
export const changeLocalChatStateOver = (deps: ChatReadDeps) =>
  changeLocalChatStateOf(
    (source) => deps.sources().find((s) => s.name === source)?.messaging,
    () => deps.sources().length > 0
  );

/** His chat marks over his live sources, at the connector and Ask Life's agent tool server (`SHARED_WRITES`). */
export const CHANGE_LOCAL_CHAT_STATE =
  changeLocalChatStateOver(chatReadDepsNow);

/** What the model-calling reads use beside the chat reads (`TranslateDeps`), a test's or Life's. */
interface ModelReads {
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
  model: ModelReads = { translate: translateDepsNow },
  readFold = chatFoldReader(deps),
  readList = chatListReader(readFold),
  reconnect = reconnectMessagingNetwork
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
        filter: z.string().startsWith("cf_").nullish(),
        ifNot: IfNot.nullish(),
        includeHidden: z.boolean().optional(),
        limit: z.int().min(1).max(100).optional(),
        merged: z.boolean().optional(),
        sources: z.array(z.string()).nullish(),
      }),
      isHisOnly: true,
      name: "read_chat_list",
      run: async (a, caller) => {
        refuseHiddenToAgent(caller, a.includeHidden);
        if (caller.isBudgeted !== true) {
          return await readList(a, isOwnersApp(caller));
        }
        const limit = Math.min(a.limit ?? AGENT_LIST_DEFAULT, AGENT_LIST_MAX);
        return budgetedChatListOf(await readList({ ...a, limit }, false));
      },
      says: [
        "{{owner}}'s chats on every app but mail, as Messaging lists them.",
        "{{owner}}'s chats on every messaging app but mail, newest first (pinned first), as the Messaging tab lists them: each row's last message, unread, marks and open draft, and `reaction`, the newest someone put on a message of {{owner}}'s since; `networkReach` per app; `filters`, what {{owner}} wants kept out of the list in {{owner}}'s own words, with how many each keeps out (`caught`) and has still to read (`toRead`); `filter`, an id, lists those, each with `why`. `merged`: one row per person. Paged by `earlier`. With no messaging source on: no chats.",
      ],
      surfaces: ["connector", "reads"],
    }),
    connectorTool({
      access: "read",
      input: z.object({
        after: z.string().nullish(),
        around: MessageRef.nullish(),
        before: z.string().nullish(),
        chat: ChatRef.nullish(),
        includeHidden: z.boolean().optional(),
        limit: z.int().min(1).max(60).optional(),
        person: z.string().startsWith("person:").nullish(),
        watch: z.boolean().optional(),
      }),
      // His open chat's lease (`takeChatLease`): Life-side state, not a write.
      effects: [CHAT_LEASES],
      isHisOnly: true,
      isOffered,
      name: "read_messaging_chat_page",
      run: async ({ watch, ...a }, caller) => {
        const page = await readPage(a, isOwnersApp(caller));
        // The page is open in his app: its lease drives what only an open chat gets (iMessage typing).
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
        "One chat's messages (`chat`), or one person's 1:1 chats merged (`person`), newest first, before or after a cursor or `around` a message: text, files (as tokens for `/chat-files`), reactions, replies, edits, deletions by their sender, calls, read points, the chat's Life-only marks (a merged page's folded), every open draft whole (`drafts`: on a person's page every network's, each with the `cardVersion` an answer names). `watch: true`: the page is open (a 60 s lease, renewed while it stays open).",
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
      input: TranslateRequest,
      isHisOnly: true,
      isOffered,
      name: "adapt_message_to_chat_language",
      run: (a) => adaptMessageToChatLanguage(a, model.translate),
      says: [
        "{{owner}}'s words in a chat's language, as {{owner}} writes there.",
        "On {{owner}}'s tap of Send in a chat {{owner}} writes to in another language, before anything goes: {{owner}}'s `text` written in `into` (a BCP 47 code) the way {{owner}} writes in `chat`. {{owner}}'s words, the target, the chat's last 10 messages and its style go to {{owner}}'s provider (off: don't tap it). Answers `{text, back}`: the translation and what it says back in {{owner}}'s language, with `differs` when a reader would take something else from it, and `withoutChatStyle: true` when the chat's style is still being made and only its messages guided the wording; nothing is stored.",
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
        "A chat voice note's words (`message`) and each word's times (`words`: [start, end, length] in ms from the note's start and UTF-16 units of `text`, with the spacing before it), for lighting them as it plays. The voice server reuses stored text. Older notes without timings return empty words and are never transcribed again. New notes follow the transcription switch and language mode. Cloud transcription uses Microsoft MAI on Azure via OpenRouter with zero data retention. A note {{owner}} deleted or cut words from, or not on this Mac: no words.",
      ],
      surfaces: ["connector"],
    }),
    connectorTool({
      access: "read",
      input: z.object({
        before: z.string().nullish(),
        chat: ChatRef.nullish(),
        includeHidden: z.boolean().optional(),
        limit: z.int().min(1).max(SEARCH_MAX).optional(),
        q: z.string().min(1),
        sources: z.array(z.string()).nullish(),
      }),
      isHisOnly: true,
      isOffered,
      name: "search_chat_messages",
      run: async (
        { before, chat, includeHidden, limit, q, sources },
        caller
      ) => {
        refuseHiddenToAgent(caller, includeHidden);
        const started = clock().getTime();
        const fold = await readFold();
        const hidden = includeHidden === true ? NO_HIDDEN : fold.hidden;
        const canon = fold.people.canon ?? ((ref: string) => ref);
        const searchKey = `${fold.stamp}:${includeHidden === true ? 1 : 0}`;
        if (searchHeads?.stamp !== searchKey) {
          searchHeads = {
            rows: chatSearchHeadsOf(fold, hidden),
            stamp: searchKey,
          };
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
            ...(entry ? partyKindOf(entry, fold.people) : {}),
            picture: entry ? chatPictureOf(entry, fold) : null,
            ref,
            source,
          };
        };
        // His hidden messages, hidden chats/people and hidden group senders are never hits.
        const isShown = ({ message: m, source }: ChatSearchHit) => {
          const ref = chatRefOf(source, m.chat);
          if (fold.marks[ref]?.hidden?.includes(m.id)) {
            return false;
          }
          if (!hasAnyHidden(hidden)) {
            return true;
          }
          const entry = fold.entries.get(ref);
          if (
            hidden.chats.has(ref) ||
            (entry !== undefined && isEntryHiddenInLife(fold, entry, hidden))
          ) {
            return false;
          }
          return !(
            entry?.summary.isGroup === true &&
            !m.fromMe &&
            isGroupSenderHidden(
              hidden,
              canon,
              fold.people.resolve(m.sender, entry.source)
            )
          );
        };
        // One shown hit past the page says whether there is more, so a cursor never points at a hidden or deleted one.
        const max = limit ?? SEARCH_MAX;
        const shown: ChatSearchHit[] = [];
        let from = before ? decode(before, ChatSearchCursor) : null;
        do {
          const found = searchChatIndex(
            q,
            fold.sources.filter((s) => isAsked(sources, s.name)),
            fold.deletions,
            {
              ...(from ? { before: from } : {}),
              ...(chat ? { chat: chatOf(chat) } : {}),
            },
            SEARCH_BATCH
          );
          shown.push(...found.hits.filter(isShown));
          from = found.earlier;
        } while (from && shown.length <= max);
        const hits = shown.slice(0, max);
        const last = shown.length > max ? hits.at(-1)?.message : undefined;
        if (caller.isHisPhone && !before) {
          reportToDeveloper(LIFE_STATE_DIR, "messages_searched", started);
        }
        return {
          chats: chatsNamedOf(q, [...rows.values()]).map((r) =>
            headOf(r.ref, r.source, r.name)
          ),
          earlier: last ? encode({ at: last.at, id: last.id }) : null,
          hits: hits.map(({ message: m, snippet, source }) => ({
            chat: headOf(chatRefOf(source, m.chat), source, m.chat),
            message: {
              at: m.at,
              fromMe: m.fromMe,
              id: messageRefOf(source, m.id),
              senderName: m.fromMe ? "You" : m.senderName,
              snippet,
            },
          })),
        };
      },
      says: "Find chat messages by their exact words, across every chat: those holding every word of `q`, newest first, each with its chat and a snippet (matches between \\u0002 and \\u0003), and up to 5 chats named like `q`. Narrow by `sources` or one `chat` (`{source, chat}`); `earlier` as `before` pages back. By meaning: `search`; what was said around one: `read_chat_history`.",
      surfaces: ["connector", "reads"],
    }),
    connectorTool({
      access: "read",
      input: z
        .object({
          chat: z.string().min(1).optional(),
          pushId: z.string().regex(PUSH_ID).optional(),
        })
        .refine(
          (a) =>
            (a.chat !== undefined && a.pushId === undefined) ||
            (a.chat === undefined && a.pushId !== undefined),
          "name exactly one of chat or pushId."
        ),
      isHisOnly: true,
      isOffered,
      name: "read_chat_notification",
      ownerAppOnly: "phoneOrMac",
      run: async (a) => readChatNotificationOf(await readFold(), a),
      says: "Compact conversation context for one incoming message notification on {{owner}}'s phone or Mac app (looked up by opaque `pushId` or `chat` ref, zero model calls).",
      surfaces: ["connector"],
    }),
    connectorTool({
      access: "write",
      input: ChatAct,
      isHisOnly: true,
      isOffered,
      name: "act_in_chat",
      ownerAppOnly: "phoneOrMac",
      run: (a, caller) =>
        actInChatByHisWord(a, {
          clientId: caller.reader.kind === "app" ? caller.reader.clientId : "",
          isOwnersApp: isOwnersApp(caller),
        }),
      says: [
        "{{owner}}'s own chat acts from {{owner}}'s phone or Mac app, on {{owner}}'s tap: unreact, unsend, mark read, typing. Never a send.",
        "{{owner}}'s phone or Mac app only, on {{owner}}'s tap; no words leave. `act`: `unreact` (`message`, `key`: {{owner}}'s own reaction removed), `unsend` (`message`, `confirmed: true`: {{owner}}'s own message deleted for everyone, within the chat's window), `read` (`message`: read in Life through it at once, then {{owner}}'s read receipt when {{owner}} turned receipts on for that network), `typing` (`typing` true or false, when {{owner}} turned typing on). Answers `{done: true}`, `{done: false, skipped}`, `{done: false, unsure}` or `{refused}`.",
      ],
      surfaces: ["connector"],
    }),
    // His phone or Mac app only, on his tap: a network's sign-in, one step at a time, its bridge added first where it
    // isn't yet. Never takes app keys (`PhoneNetworkReconnect`).
    connectorTool({
      access: "write",
      input: PhoneNetworkReconnect,
      isHisOnly: true,
      name: "reconnect_messaging_network",
      ownerAppOnly: "phoneOrMac",
      ownerAppRefusal: PHONE_RECONNECT_REFUSAL,
      run: (a, caller) =>
        reconnect(a, { isOwnersApp: isOwnersApp(caller) }, caller.report),
      says: "Connects a messaging app from {{owner}}'s phone or Mac app.",
      surfaces: ["connector"],
    }),
    // His phone or Mac app only, on his confirming tap: removes a bridged messaging network while keeping archived messages.
    connectorTool({
      access: "write",
      input: PhoneNetworkRemove,
      isHisOnly: true,
      name: "remove_messaging_network",
      ownerAppOnly: "phoneOrMac",
      ownerAppRefusal: PHONE_REMOVE_REFUSAL,
      run: (a, caller) =>
        removeMessagingNetworkFromApp(a, { isOwnersApp: isOwnersApp(caller) }),
      says: "Removes a bridged messaging network from {{owner}}'s phone or Mac app (requires confirmed: true); already-archived messages stay.",
      surfaces: ["connector"],
    }),
  ];
}

export const liveFold = chatFoldReader();
const liveList = chatListReader(liveFold);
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
    (e: unknown) =>
      console.warn(
        `Life: chat fold not warmed: ${e instanceof Error ? e.message : String(e)}`
      )
  );
