import { PushLevel } from "@life/push-relay/push";
import { INVALID_PARAMS, ProtocolError } from "@modelcontextprotocol/server";
import { z } from "zod";

import { byInstant, clock } from "../../core/clock";
import { CHAT_CHANGES } from "../../core/paths";
import { withReadOnlyDb } from "../../core/sqlite";
import type { Reader } from "../../memory/corrections/corrections";
import { readDraftLaterChanges } from "../../memory/owner-requests/defer-owner-request";
import { deliveredAtOf } from "../../memory/owner-requests/owner-request-delivery";
import { agentQuestionsNow } from "../../memory/owner-requests/submitted-requests";
import { chatRefOf } from "../../memory/refs/refs";
import { decode, encode } from "../../memory/store/page-cursor";
import { enabledSources } from "../../memory/units/sources";
import { readAnnotationsStamp } from "../../plugins/plugin-annotations";
import type { ChatMarksFile } from "../../records/chat-mark";
import { cardSendsInFlight } from "./card-sends-in-flight";
import { readMarksFile } from "./chat-marks";
import type { NetworkReach } from "./network-reach";
import { NETWORK_REACH_TABLE, readStoredNetworkReach } from "./network-reach";

// Chat changes (glossary): `chat-sync`'s one file, the bounded log of `chat.changed` facts, typing, in-place
// fingerprints, network reach and its cursors. `chat-sync` writes it; the gateway only reads it, here.

/** The `cursors` row naming this file's own id: a file rebuilt under a cursor gets a new one, so that cursor rereads. */
export const CHANGES_FILE_ID = "file";

/** Its tables. `changes`: one `chat.changed` fact per row, `chat` its chat ref, `changes` a JSON list of what moved. */
export const CHAT_CHANGES_SCHEMA = `create table if not exists changes (seq integer primary key autoincrement,
  at text not null, chat text, source text, changes text not null, typing text, newest text, readThrough text, notify text);
create table if not exists typing (chat text primary key, names text not null, until text not null);
create table if not exists in_place (source text, chat text, fingerprint text not null, primary key (source, chat));
${NETWORK_REACH_TABLE};
create table if not exists cursors (source text primary key, cursor text not null)`;

/** What `chat-sync` recorded that the chat list folds: its newest fact past typing, the chats moved since, each network's reach. */
export interface SyncState {
  moved: { chat: string; source: string }[];
  reach: Map<string, NetworkReach>;
  seq: number;
}

const TYPING_ONLY = JSON.stringify(["typing"]);

/**
 * The facts past `after` that are not typing (receipts, in-place unread, reactions: what moves a row), the newest one's
 * `seq`, and each of `sources`' network reach (unknown before `chat-sync` wrote one). Nothing while the file is absent.
 */
export function readSyncState(
  after: number,
  sources: readonly string[],
  path = CHAT_CHANGES
): SyncState {
  const none: SyncState = {
    moved: [],
    reach: new Map(sources.map((s) => [s, { state: "unknown" }])),
    seq: 0,
  };
  return withReadOnlyDb(
    path,
    (db) => {
      const rows = db
        .query<{ chat: string; seq: number; source: string }, [number, string]>(
          "select seq, chat, source from changes where seq > ? and changes <> ? and chat is not null order by seq"
        )
        .all(after, TYPING_ONLY);
      const newest =
        db
          .query<{ seq: number | null }, [string]>(
            "select max(seq) as seq from changes where changes <> ?"
          )
          .get(TYPING_ONLY)?.seq ?? 0;
      return {
        moved: rows.map(({ chat, source }) => ({ chat, source })),
        reach: readStoredNetworkReach(db, sources),
        seq: newest,
      };
    },
    none,
    CHAT_CHANGES_SCHEMA
  );
}

interface NetworkReachIssueRow {
  at: string;
  reads: number | null;
  source: string;
  state: "down" | "signed_out";
}

/** Each enabled source's stored `down` or `signed_out` reach with its `reach:` cursor timestamp; empty while absent. */
export function readNetworkReachIssues(
  sources: readonly string[],
  path = CHAT_CHANGES
) {
  if (sources.length === 0) {
    return [];
  }
  return withReadOnlyDb(
    path,
    (db) =>
      db
        .query<NetworkReachIssueRow, []>(
          `select r.source, r.state, r.reads, c.cursor as at from network_reach r
     join cursors c on c.source = 'reach:' || r.source
     where r.state in ('down', 'signed_out')`
        )
        .all()
        .filter((r) => sources.includes(r.source)),
    [],
    CHAT_CHANGES_SCHEMA
  );
}

/** His app's held-poll event: a chat moved (message, receipt, typing, marks, draft, network reach). Facts only, his token only. */
export const CHAT_CHANGED = "chat.changed";

/** A `chat.changed` cursor: the `changes` row, the `chat-marks.json` write, the annotations stamp and the newest card line it has read past. */
const ChatChangedCursor = z
  .object({
    annotations: z.int().min(0).optional(),
    requestsForOwner: z.string(),
    file: z.string(),
    marks: z.int().min(0),
    sync: z.int().min(0),
  })
  .strict();
type ChatChangedCursor = z.infer<typeof ChatChangedCursor>;

const ChatChangedArguments = z
  .object({ chats: z.array(z.string().min(1)).max(200).optional() })
  .strict();

const ChatChangeSchema = z.enum([
  "annotations",
  "draft",
  "edit",
  "marks",
  "message",
  "networkReach",
  "receipt",
  "reread",
  "typing",
]);
const NewestSchema = z.object({ at: z.string(), id: z.string() });
const ReadThroughSchema = z.object({
  delivered: z.string().nullable(),
  theirs: z.string().nullable(),
});
const TypingSchema = z.array(z.string());

/** What moved in a chat (`changes` of a fact). */
export type ChatChange = z.infer<typeof ChatChangeSchema>;

/** One `chat.changed` fact as the poll hands it. */
export interface ChatChangedFact {
  at: string;
  changes: ChatChange[];
  chat: string | null;
  newest?: { at: string; id: string };
  notify?: PushLevel;
  readThrough?: { delivered: string | null; theirs: string | null };
  source: string | null;
  typing?: string[];
}

type Card = Pick<
  ReturnType<typeof agentQuestionsNow>[number],
  | "agent"
  | "answer"
  | "ask"
  | "at"
  | "delivered"
  | "handEditedAt"
  | "draft"
  | "end"
  | "id"
  | "send"
  | "withdrawn"
>;

/** What the poll reads beside `chat-changes.sqlite`, each injectable for tests. */
export interface ChatChangedReads {
  annotations?: () => number;
  cards: () => Card[];
  marks: () => Pick<ChatMarksFile, "changed" | "seq">;
  now: () => Date;
  path: string;
  /** A card's chat as its chat ref, folded through its source's chat key rule. */
  refOf: (source: string, chat: string) => string;
}

export const chatChangedReadsNow = (): ChatChangedReads => {
  const keys = new Map<string, (k: string) => string>();
  return {
    annotations: readAnnotationsStamp,
    cards: () =>
      agentQuestionsNow(clock(), { includeOwnerComposedMessages: true }),
    marks: readMarksFile,
    now: clock,
    path: CHAT_CHANGES,
    refOf: (source, chat) => {
      let keyFn = keys.get(source);
      if (!keyFn) {
        const m = enabledSources().find((d) => d.name === source)?.messaging;
        keyFn = m ? m.readChatKeyOf() : (k) => k;
        keys.set(source, keyFn);
      }
      return chatRefOf(source, keyFn(chat));
    },
  };
};

/** `a` is after the cursor `b` (an empty cursor: everything is after). */
const isAfter = (a: string, b: string) => !b || Date.parse(a) > Date.parse(b);

/** When a card last moved: asked, delivered, held, edited by his hand, withdrawn, answered, a part of its send confirmed, sent or ended. */
const movedAtOf = (c: Card, now: Date, later?: string) =>
  [
    c.at,
    later,
    c.handEditedAt,
    cardSendsInFlight().get(c.id)?.at,
    c.answer?.at,
    c.delivered?.at,
    deliveredAtOf(c, now),
    c.send?.at,
    c.end?.at,
    c.withdrawn?.at,
  ]
    .filter((a): a is string => Boolean(a))
    .sort(byInstant)
    .at(-1) ?? c.at;

interface Row {
  at: string;
  changes: string;
  chat: string | null;
  newest: string | null;
  notify?: string | null;
  readThrough: string | null;
  seq: number;
  source: string | null;
  typing: string | null;
}

const factOf = (r: Row): ChatChangedFact => {
  const parsedNotify =
    r.notify !== null && r.notify !== undefined && r.notify !== ""
      ? PushLevel.safeParse(r.notify)
      : undefined;
  return {
    at: r.at,
    changes: z.array(ChatChangeSchema).parse(JSON.parse(r.changes)),
    chat: r.chat,
    source: r.source,
    ...(r.newest !== null && r.newest !== ""
      ? { newest: NewestSchema.parse(JSON.parse(r.newest)) }
      : {}),
    ...(parsedNotify?.success === true ? { notify: parsedNotify.data } : {}),
    ...(r.readThrough !== null && r.readThrough !== ""
      ? { readThrough: ReadThroughSchema.parse(JSON.parse(r.readThrough)) }
      : {}),
    ...(r.typing !== null && r.typing !== ""
      ? { typing: TypingSchema.parse(JSON.parse(r.typing)) }
      : {}),
  };
};

/** How many `changes` rows one poll hands at most; past it, `hasMore`. */
const POLL_ROWS = 500;

/** The file's id, its kept span and the rows past `after` (or, with none, the live typing). */
function readChangesFile(path: string, after: number | null, now: Date) {
  const empty = { file: "", newest: 0, oldest: 1, rows: [] as Row[] };
  return withReadOnlyDb(
    path,
    (db) => {
      const file =
        db
          .query<{ cursor: string }, [string]>(
            "select cursor from cursors where source = ?"
          )
          .get(CHANGES_FILE_ID)?.cursor ?? "";
      const newest =
        db
          .query<{ seq: number | null }, []>(
            "select max(seq) as seq from changes"
          )
          .get()?.seq ?? 0;
      const oldest =
        db
          .query<{ seq: number | null }, []>(
            "select min(seq) as seq from changes"
          )
          .get()?.seq ?? newest + 1;
      const rows =
        after === null
          ? db
              .query<{ chat: string; names: string }, [string]>(
                "select chat, names from typing where until > ?"
              )
              .all(now.toISOString())
              .map((t) => ({
                at: now.toISOString(),
                changes: JSON.stringify(["typing"]),
                chat: t.chat,
                newest: null,
                notify: null,
                readThrough: null,
                seq: 0,
                source: null,
                typing: t.names,
              }))
          : db
              .query<Row, [number, number]>(
                "select * from changes where seq > ? order by seq limit ?"
              )
              .all(after, POLL_ROWS + 1);
      return { file, newest, oldest, rows };
    },
    empty,
    CHAT_CHANGES_SCHEMA
  );
}

/**
 * `chat.changed` past `cursor` for his own app (refused for any agent `reader`: a grant's claim or a reads door's): `chat-sync`'s rows, a `marks` fact per chat-marks write,
 * a `draft` fact per card into a chat that moved. A cursor that can't be continued (the file rebuilt, its rows or the
 * marks' kept entries past it) answers one `reread` fact; no cursor answers the live typing.
 */
export function pollChatChanges(
  args: Record<string, unknown>,
  cursor: string | null,
  reader: Reader,
  reads: ChatChangedReads = chatChangedReadsNow()
) {
  if (reader.kind === "agent") {
    throw new ProtocolError(
      INVALID_PARAMS,
      "chat.changed is his own app's: an agent keeps message.received"
    );
  }
  const parsed = ChatChangedArguments.safeParse(args);
  if (!parsed.success) {
    throw new ProtocolError(INVALID_PARAMS, z.prettifyError(parsed.error));
  }
  const chats = parsed.data.chats && new Set(parsed.data.chats);
  const now = reads.now();
  const was =
    cursor !== null && cursor !== "" ? decode(cursor, ChatChangedCursor) : null;
  const read = readChangesFile(reads.path, was?.sync ?? null, now);
  const annotationsSeq = reads.annotations?.() ?? 0;
  const marks = reads.marks();
  const requests = reads.cards();
  const later = requests.some(
    (c) => c.draft?.chat !== undefined && c.draft.chat !== ""
  )
    ? readDraftLaterChanges(now)
    : undefined;
  const cards = requests.map((card) => ({
    card,
    moved: movedAtOf(
      card,
      now,
      card.draft?.chat !== undefined && card.draft.chat !== ""
        ? later?.(card.id)
        : undefined
    ),
  }));
  const newestCard =
    cards
      .map(({ moved }) => moved)
      .sort(byInstant)
      .at(-1) ?? "";
  const answer = (
    events: ChatChangedFact[],
    to: ChatChangedCursor,
    hasMore = false
  ) => ({
    cursor: encode(to),
    events: events.map((data, i) => ({
      data,
      eventId: `${CHAT_CHANGED}:${to.file}:${to.sync}:${to.marks}${to.annotations !== undefined && to.annotations !== 0 ? `:${to.annotations}` : ""}:${i}`,
      name: CHAT_CHANGED,
      timestamp: data.at,
    })),
    hasMore,
    nextPollMs: 1000,
    resultType: "complete" as const,
    truncated: false,
  });
  const latest: ChatChangedCursor = {
    ...(annotationsSeq > 0 ? { annotations: annotationsSeq } : {}),
    requestsForOwner: newestCard,
    file: read.file,
    marks: marks.seq,
    sync: read.newest,
  };
  const isFor = (chat: string | null) =>
    !chats || chat === null || chats.has(chat);
  if (!was) {
    return answer(
      read.rows.map(factOf).filter((f) => isFor(f.chat)),
      latest
    );
  }
  const oldestMark = marks.changed[0]?.seq ?? marks.seq + 1;
  const isGap =
    was.file !== read.file ||
    was.sync > read.newest ||
    read.oldest > was.sync + 1 ||
    was.marks > marks.seq ||
    oldestMark > was.marks + 1;
  if (isGap) {
    const reread: ChatChangedFact = {
      at: now.toISOString(),
      changes: ["reread"],
      chat: null,
      source: null,
    };
    return answer([reread], latest);
  }
  const more = read.rows.length > POLL_ROWS;
  const rows = read.rows.slice(0, POLL_ROWS);
  const at = now.toISOString();
  const facts: ChatChangedFact[] = [
    ...rows.map(factOf),
    ...(annotationsSeq > (was.annotations ?? 0)
      ? [
          {
            at,
            changes: ["annotations"] as ChatChange[],
            chat: null,
            source: null,
          },
        ]
      : []),
    ...marks.changed
      .filter((c) => c.seq > was.marks)
      .map((c): ChatChangedFact => ({
        at,
        changes: ["marks"],
        chat: c.scope.startsWith("chat:") ? c.scope : null,
        source: null,
      })),
    ...cards.flatMap(({ card: c, moved }): ChatChangedFact[] => {
      const channel = c.draft?.channel;
      const chat = c.draft?.chat;
      if (
        channel === undefined ||
        channel === "" ||
        chat === undefined ||
        chat === "" ||
        !isAfter(moved, was.requestsForOwner)
      ) {
        return [];
      }
      return [
        {
          at: moved,
          changes: ["draft"],
          chat: reads.refOf(channel, chat),
          source: channel,
        },
      ];
    }),
  ];
  return answer(
    facts.filter((f) => isFor(f.chat)),
    {
      ...latest,
      // A cut page resumes after its last row, never past what it did not hand.
      sync: more ? (rows.at(-1)?.seq ?? was.sync) : read.newest,
    },
    more
  );
}
