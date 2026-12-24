import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { rmSync } from "node:fs";

import { clock, DAY } from "../../core/clock";
import { OWNER_ASKER } from "../../core/life-names";
import type { SourceEvent } from "../../records/source";
import { NO_MESSAGE_ACTS } from "../../sources/shared/chat-takes";
import type { Descriptor } from "../../sources/shared/contract";
import type { Cursor, MessageDraft, StoredDraft } from "../asks/draft";
import {
  cursorAt,
  isChatCheckedOf,
  isPastCursor,
  latestCursorOf,
} from "../asks/draft";
import { answerSubmittedRequest } from "../needs-owner/answer-submitted-request";
import { withdrawDraftsAnsweredInChat } from "../needs-owner/answered-himself";
import { askRevision } from "../needs-owner/owner-request-revision";
import { submitOwnerRequest } from "../needs-owner/submit-owner-request";
import * as sourcesModule from "../units/sources";
import { resolveDraft } from "./draft-ask";
import { wroteSince } from "./draft-send";
import { typedRequestOf } from "./request-submission";
import { OWNER_REQUESTS } from "./submitted-request-events";
import { isSendingOf } from "./submitted-request-state";
import { agentQuestionsNow } from "./submitted-requests";

// "Someone wrote since" (chats-tab spec §5.1 check 4): a cursor of a second and what was seen in it, his own sends left
// out by id, reactions never counted. Made-up chats and people, on a Matrix-like network and on iMessage.

const T0 = Math.floor(clock().getTime() / 1000) * 1000 - 120_000;
const at = (ms: number) => new Date(T0 + ms).toISOString();

/** A made-up chat on `name`: what Mai writes (`write`) and what Life sends land in it under their read ids. */
function fakeChat(name: "imessage" | "line", chat: string) {
  const events: SourceEvent[] = [];
  let n = 0;
  // Matrix's send gives back a bare `$event`; its archive reads it as `<bridge>:<room>/<n>` (`messageIdOf`).
  const readIdOf = (k: number) =>
    name === "line" ? `line:${chat}/${k}` : `imessage:g${k}`;
  const write = (ms: number, id: string, more: Partial<SourceEvent> = {}) =>
    events.push({
      at: at(ms),
      chat,
      fromMe: false,
      id,
      sender: "Mai Tran",
      source: name,
      text: "Mai's words",
      ...more,
    });
  const source = {
    kind: "chat",
    label: name,
    name,
    read: () => events,
    send: {
      block: async () => undefined,
      holds: (chats: string[]) => chats,
      limitMs: () => 30_000,
      ...(name === "line"
        ? {
            messageIdOf: (_c: string, id: string) =>
              id.startsWith("$") ? readIdOf(Number(id.slice(3))) : id,
          }
        : {}),
      refusal: async () => undefined,
      send: (d: { reaction?: string; text?: string }) => {
        n += 1;
        // A bridged reaction is never a message; an iMessage tapback is a row, read as a reaction.
        if (d.reaction === undefined || name === "imessage") {
          events.push({
            at: new Date().toISOString(),
            chat,
            fromMe: true,
            id: readIdOf(n),
            ...(d.reaction !== undefined ? { isReaction: true as const } : {}),
            sender: "me",
            source: name,
            text: d.text ?? `Liked ${d.reaction}`,
          });
        }
        return Promise.resolve([name === "line" ? `$ev${n}` : readIdOf(n)]);
      },
      takes: () => ({
        ...NO_MESSAGE_ACTS,
        file: true,
        mentions: true,
        reaction: true,
        reply: true,
      }),
    },
    onMap: false,
    silentAfter: 0,
    view: [],
  } as unknown as Descriptor;
  return { source, write };
}

const CHATS = { imessage: "+15550100", line: "!mai:line" } as const;

let sources: { mockRestore: () => void } | undefined;
/** Mai's chat on `name`, the only source Life reads. */
function useChat(name: "imessage" | "line") {
  const c = fakeChat(name, CHATS[name]);
  sources = spyOn(sourcesModule, "enabledSources").mockReturnValue([c.source]);
  return c;
}
beforeEach(() => rmSync(OWNER_REQUESTS, { force: true }));
afterEach(() => {
  sources?.mockRestore();
  rmSync(OWNER_REQUESTS, { force: true });
});

// Like `resolveDraft`, it says where its read of the chat ended.
const readChat = (
  d: MessageDraft,
  now = new Date(),
  _sources?: unknown,
  onSeen?: (since: Cursor) => void
) => {
  onSeen?.(cursorAt(now));
  return Promise.resolve({ ...d, chat: d.to, to: "Mai Tran" } as StoredDraft);
};

const typedCard = (
  name: "imessage" | "line",
  seenUpTo: Cursor,
  part: Partial<MessageDraft> = { text: "On my way" }
) => {
  const now = new Date();
  return submitOwnerRequest(
    OWNER_ASKER,
    typedRequestOf(
      {
        draft: { channel: name, styleDigest: "none", to: CHATS[name], ...part },
        name: "Mai Tran",
      },
      now
    ),
    now,
    readChat,
    { seenUpTo, typed: true }
  );
};

const agentCard = (
  name: "imessage" | "line",
  asked = new Date(),
  part: Partial<MessageDraft> = { text: "Running late" },
  asker = "planner",
  revises?: string
) =>
  submitOwnerRequest(
    asker,
    {
      context: "A made-up reason to ask.",
      deadline: new Date(asked.getTime() + DAY).toISOString(),
      draft: { channel: name, styleDigest: "none", to: CHATS[name], ...part },
      options: [
        { id: "send", label: "Send it", outgoing: true },
        { id: "wait", label: "Wait" },
      ],
      question: "Tell Mai you are late?",
      title: "Answer Mai",
      ...(revises !== undefined ? { changed: ["edit:words"], revises } : {}),
    },
    asked,
    readChat
  );

/** His Send of card `id`: its outcome line. */
const send = async (id: string) =>
  (
    await answerSubmittedRequest(id, ["send"], undefined, { via: "connector" })
  ).at(-1) as { error?: string; kind: string };

const of = (id: string) =>
  agentQuestionsNow(new Date(), { includeOwnerComposedMessages: true }).find(
    (d) => d.id === id
  );

test("a cursor counts a later second, and in its own second only what it never saw", () => {
  const c: Cursor = { at: at(500), id: "a", sameSecond: ["b"] };
  expect(isPastCursor({ at: at(100), id: "a" }, c)).toBe(false);
  expect(isPastCursor({ at: at(900), id: "b" }, c)).toBe(false);
  expect(isPastCursor({ at: at(0), id: "c" }, c)).toBe(true);
  expect(isPastCursor({ at: at(1000), id: "a" }, c)).toBe(true);
  expect(isPastCursor({ at: at(-1), id: "c" }, c)).toBe(false);
  expect(
    latestCursorOf([
      c,
      { at: at(200), id: "d", sameSecond: [] },
      cursorAt(at(-5000)),
    ])
  ).toEqual({ at: at(500), id: null, sameSecond: ["a", "b", "d"] });
});

test("wroteSince: without `ownIds` (an arrival's read) his own sent message counts; with them it is left out; a reaction never counts", () => {
  const { source, write } = useChat("imessage");
  write(1000, "imessage:mine", { fromMe: true });
  write(2000, "imessage:like", { fromMe: true, isReaction: true });
  const draft = {
    channel: "imessage",
    chat: CHATS.imessage,
    styleDigest: "none",
  };
  const since = cursorAt(at(0));
  expect(wroteSince([{ draft, since }], [source])[0]?.map((e) => e.id)).toEqual(
    ["imessage:mine"]
  );
  expect(
    wroteSince(
      [{ draft, ownIds: new Set(["imessage:mine"]), since }],
      [source]
    )[0]
  ).toEqual([]);
});

for (const name of ["line", "imessage"] as const) {
  test(`typed-multisend-not-self-blocked: on ${name}, card N+1 typed from the same page is sent, never refused by N's own message`, async () => {
    useChat(name);
    const seen = cursorAt(at(0));
    const n = await typedCard(name, seen);
    expect(await send(n.id)).toMatchObject({ kind: "sent" });
    const next = await typedCard(name, seen, { text: "5 min" });
    expect(await send(next.id)).toMatchObject({ kind: "sent" });
  });

  test(`reaction-keeps-agent-draft: on ${name}, his typed 👍 leaves an agent's open draft open, goes although Mai wrote since, and his reactions withdraw nothing`, async () => {
    const { source, write } = useChat(name);
    const agent = await agentCard(name);
    write(clock().getTime() - T0 - 1000, `${name}:mai-1`);
    const like = await typedCard(name, cursorAt(at(0)), {
      onMessage: `${name}:mai-1`,
      reaction: "👍",
      text: undefined,
    });
    expect(await send(like.id)).toMatchObject({ kind: "sent" });
    expect(of(agent.id)?.state).toBe("open");
    // His own tapback and its removal on his phone are no answer of his in the chat.
    write(clock().getTime() - T0, `${name}:unlike`, {
      fromMe: true,
      isReaction: true,
    });
    expect(
      await withdrawDraftsAnsweredInChat(new Date(), (cards) =>
        wroteSince(cards, [source])
      )
    ).toEqual([]);
    expect(of(agent.id)?.state).toBe("open");
    // A typed text still takes the place of every open card into the chat, his own left in the composer too.
    const left = await typedCard(name, cursorAt(new Date()), {
      text: "Coming",
    });
    const next = await typedCard(name, cursorAt(new Date()), { text: "Here" });
    expect(await send(next.id)).toMatchObject({ kind: "sent" });
    for (const id of [agent.id, left.id]) {
      expect(of(id)?.withdrawn).toMatchObject({
        replacedBy: next.id,
        why: "he sent a newer draft into its chat instead",
      });
    }
  });
}

test("typed-send-after-thread-moved: blocked by Mai, Try again sends; two messages of one second block once; one archived after the block but written before it blocks; one shown in the page's second never does", async () => {
  const { write } = useChat("line");
  write(0, "line:seen");
  write(300, "line:shown");
  const seen: Cursor = {
    at: at(0),
    id: "line:seen",
    sameSecond: ["line:shown"],
  };
  const card = await typedCard("line", seen);
  write(2000, "line:mai-1");
  expect(await send(card.id)).toMatchObject({
    error: "not sent: Mai Tran wrote since you started typing",
  });
  expect(of(card.id)?.notSent?.wrote).toMatchObject({
    id: "line:mai-1",
    sameSecond: [],
  });
  expect(await send(card.id)).toMatchObject({ kind: "sent" });
  const two = await typedCard("line", seen, { text: "And?" });
  write(5000, "line:mai-2a");
  write(5300, "line:mai-2b");
  expect(await send(two.id)).toMatchObject({ kind: "send-failed" });
  expect(await send(two.id)).toMatchObject({ kind: "sent" });
  const late = await typedCard("line", seen, { text: "Well?" });
  write(8000, "line:mai-3");
  expect(await send(late.id)).toMatchObject({ kind: "send-failed" });
  // Written a second after the blocking one, copied to the archive only after the block.
  write(9000, "line:mai-3-late");
  expect(await send(late.id)).toMatchObject({
    error: expect.stringContaining("wrote since you started typing"),
  });
  expect(await send(late.id)).toMatchObject({ kind: "sent" });
});

test("an agent card's send is blocked by a message in its ask's second; after that block, the messages of that second never block it again", async () => {
  const { write } = useChat("line");
  const asked = new Date(T0 + 10_500);
  const card = await agentCard("line", asked);
  write(10_200, "line:before-ask");
  write(10_800, "line:after-ask");
  expect(await send(card.id)).toMatchObject({
    error: "not sent: someone wrote in Mai Tran since this card was asked",
  });
  expect(await send(card.id)).toMatchObject({ kind: "sent" });
});

test("a revised card is still refused for what Mai wrote after the card he asked to change", async () => {
  const { write } = useChat("line");
  const card = await agentCard("line", new Date(Date.now() - 60_000));
  write(clock().getTime() - T0 - 30_000, "line:mai-off");
  await askRevision(card.id, "Warmer");
  const revised = await agentCard(
    "line",
    new Date(),
    { text: "Running a little late!" },
    "planner",
    card.id
  );
  expect(await send(revised.id)).toMatchObject({
    error: "not sent: someone wrote in Mai Tran since this card was asked",
  });
  // Seen now: his next Send goes.
  expect(await send(revised.id)).toMatchObject({ kind: "sent" });
});

test("agent-reaction-checks-chat: an agent's 👍 card is refused when Mai wrote since it was asked; only his typed acts skip the check", async () => {
  const { write } = useChat("line");
  write(-1000, "line:mai-1");
  const like = await agentCard("line", new Date(), {
    onMessage: "line:mai-1",
    reaction: "👍",
  });
  write(clock().getTime() - T0 + 1000, "line:mai-2");
  expect(await send(like.id)).toMatchObject({
    error: "not sent: someone wrote in Mai Tran since this card was asked",
  });
  expect(isChatCheckedOf(of(like.id)?.draft, false)).toBe(true);
  expect(isChatCheckedOf(of(like.id)?.draft, true)).toBe(false);
});

test("agent-reaction-keeps-agent-draft: his Send of an agent's 👍 card withdraws no other agent's card in the chat, and its send holds no chat", async () => {
  const { write } = useChat("line");
  write(-1000, "line:mai-1");
  const like = await agentCard("line", new Date(), {
    onMessage: "line:mai-1",
    reaction: "👍",
  });
  const reply = await agentCard("line", new Date(), undefined, "researcher");
  expect(await send(like.id)).toMatchObject({ kind: "sent" });
  expect(of(reply.id)?.withdrawn).toBeUndefined();
  const sent = of(like.id);
  expect(sent?.state).toBe("answered");
  expect(
    isSendingOf({ ...sent, send: undefined } as NonNullable<typeof sent>)
  ).toBe(false);
});

test("agent-card-ask-second: messages already seen when asking do not block; a later unseen message in the same second does", async () => {
  const { write } = useChat("imessage");
  write(100, "imessage:seen");
  const result = await submitOwnerRequest(
    "planner",
    {
      context: "Test",
      deadline: new Date(T0 + DAY).toISOString(),
      draft: {
        channel: "imessage",
        styleDigest: "none",
        text: "Yes",
        to: CHATS.imessage,
      },
      options: [
        { id: "send", label: "Send", outgoing: true },
        { id: "wait", label: "Wait" },
      ],
      question: "Send?",
      title: "Reply",
    },
    new Date(at(500)),
    resolveDraft
  );
  const { id } = result;
  const since = of(id)?.since;
  if (!since) {
    throw new Error("Missing stamped cursor");
  }
  expect(since.sameSecond).toEqual(["imessage:seen"]);
  expect(
    wroteSince([
      {
        draft: { channel: "imessage", chat: CHATS.imessage },
        since,
      },
    ])[0]
  ).toEqual([]);
  write(600, "imessage:unseen");
  expect(await send(id)).toMatchObject({ kind: "send-failed" });
});
