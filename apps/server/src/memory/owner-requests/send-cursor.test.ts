import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { rmSync } from "node:fs";

import { clock, DAY } from "../../core/clock";
import { OWNER_ASKER } from "../../core/life-names";
import type { SourceEvent } from "../../records/source";
import { NO_MESSAGE_ACTS } from "../../sources/shared/chat-takes";
import type { Descriptor } from "../../sources/shared/contract";
import type {
  Cursor,
  MessageDraft,
  SentFrom,
  StoredDraft,
} from "../asks/draft";
import { cursorAt, isPastCursor, latestCursorOf } from "../asks/draft";
import { answerSubmittedRequest } from "../needs-owner/answer-submitted-request";
import { withdrawDraftsAnsweredInChat } from "../needs-owner/answered-himself";
import { editDraftByHand } from "../needs-owner/hand-edit";
import { submitOwnerRequest } from "../needs-owner/submit-owner-request";
import { agentQuestionVersionOf } from "../needs-owner/submitted-request-summary";
import * as sourcesModule from "../units/sources";
import { resolveDraft } from "./draft-ask";
import { wroteSince } from "./draft-send";
import { STALE_WORDS } from "./owner-request-version";
import { typedRequestOf } from "./request-submission";
import { OWNER_REQUESTS } from "./submitted-request-events";
import { blockedByOf, isSendingOf } from "./submitted-request-state";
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
  const source: Descriptor = {
    kind: "chat",
    label: name,
    name,
    onMap: false,
    read: () => events,
    silentAfter: 1,
    send: {
      block: () => Promise.resolve(undefined),
      holds: (chats: string[]) => chats,
      limitMs: () => 30_000,
      ...(name === "line"
        ? {
            messageIdOf: (_c: string, id: string) =>
              id.startsWith("$") ? readIdOf(Number(id.slice(3))) : id,
          }
        : {}),
      refusal: () => Promise.resolve(undefined),
      send: (d: { reaction?: string; text?: string }) => {
        n += 1;
        // A bridged reaction is never a message; an iMessage tapback is a row, read as a reaction.
        if (
          typeof d.reaction !== "string" ||
          d.reaction === "" ||
          name === "imessage"
        ) {
          events.push({
            at: new Date().toISOString(),
            chat,
            fromMe: true,
            id: readIdOf(n),
            ...(typeof d.reaction === "string" && d.reaction !== ""
              ? { isReaction: true as const }
              : {}),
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
  };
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

const readChat = (d: MessageDraft): Promise<StoredDraft> => {
  const { files: _files, ...rest } = d;
  return Promise.resolve({ ...rest, chat: d.to, to: "Mai Tran" });
};

const typedCard = (
  name: "imessage" | "line",
  seenUpTo: Cursor | undefined,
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
  asker = "planner"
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
    },
    asked,
    readChat
  );

/** His Send of card `id`, from his phone (`sentFrom`) or another client: its outcome line. */
const send = async (id: string, sentFrom?: SentFrom) => {
  const last = (
    await answerSubmittedRequest(id, ["send"], undefined, {
      sentFrom,
      via: "connector",
    })
  ).at(-1);
  if (last === undefined) {
    throw new Error("missing send outcome");
  }
  return last;
};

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

test("own-words-always-send: what he typed goes though Mai wrote since, with no word on what his phone had shown", async () => {
  const { write } = useChat("line");
  const card = await typedCard("line", undefined);
  write(clock().getTime() - T0 + 2000, "line:mai-1");
  expect(await send(card.id, "phone")).toMatchObject({ kind: "sent" });
});

test("own-words-always-send: a draft he rewrote goes from his phone, from Home too; another client's Send of it is checked, and an edit that changed nothing is still Life's words", async () => {
  const { write } = useChat("line");
  const edited = await agentCard("line");
  await editDraftByHand(edited.id, {
    bubbles: [{ i: 0, text: "Late, sorry" }],
  });
  write(clock().getTime() - T0 + 2000, "line:mai-1");
  expect(await send(edited.id)).toMatchObject({ kind: "send-failed" });
  expect(await send(edited.id, "phone")).toMatchObject({ kind: "sent" });

  const same = await agentCard("line", new Date(), undefined, "researcher");
  await editDraftByHand(same.id, {
    bubbles: [{ i: 0, text: "Running late" }],
  });
  write(clock().getTime() - T0 + 5000, "line:mai-2");
  expect(await send(same.id, "phone")).toMatchObject({ kind: "send-failed" });
});

test("in-chat-send: Life's draft goes from its chat's page though Mai wrote since, and is checked from anywhere else", async () => {
  const { write } = useChat("line");
  const home = await agentCard("line");
  write(clock().getTime() - T0 + 2000, "line:mai-1");
  expect(await send(home.id, "phone")).toMatchObject({ kind: "send-failed" });
  expect(await send(home.id, "chat")).toMatchObject({ kind: "sent" });
  const fresh = await agentCard("line");
  write(clock().getTime() - T0 + 5000, "line:mai-2");
  expect(await send(fresh.id, "chat")).toMatchObject({ kind: "sent" });
});

test("blocked-card-shows-why: a block puts Mai's message on the card and moves its version, kept over an edit that changes nothing, gone once the words are his", async () => {
  const { write } = useChat("line");
  const card = await agentCard("line");
  const now = () => {
    const d = of(card.id);
    if (!d) {
      throw new Error("the card is gone");
    }
    return { blockedBy: blockedByOf(d), version: agentQuestionVersionOf(d) };
  };
  const before = now();
  expect(before.blockedBy).toBeNull();
  write(clock().getTime() - T0 + 2000, "line:mai-1", { text: "Where?" });
  expect(await send(card.id, "phone")).toMatchObject({ kind: "send-failed" });
  const blocked = now();
  expect(blocked.blockedBy).toMatchObject({ by: "Mai Tran", text: "Where?" });
  expect(blocked.version).not.toBe(before.version);
  // The tap of a screen that never showed it is refused, with nothing written.
  await expect(
    answerSubmittedRequest(card.id, ["send"], undefined, {
      version: { named: before.version },
      via: "connector",
    })
  ).rejects.toThrow(STALE_WORDS);
  await editDraftByHand(card.id, { bubbles: [{ i: 0, text: "Running late" }] });
  expect(now()).toEqual(blocked);
  // A newer one stops the next Send too, and is the one shown.
  write(clock().getTime() - T0 + 5000, "line:mai-2", { text: "Hello?" });
  expect(await send(card.id, "phone")).toMatchObject({ kind: "send-failed" });
  const again = now();
  expect(again.blockedBy).toMatchObject({ text: "Hello?" });
  expect(again.version).not.toBe(blocked.version);
  await editDraftByHand(card.id, { bubbles: [{ i: 0, text: "Here" }] });
  expect(now().blockedBy).toBeNull();
});

test("blocked-card-shows-why: Mai's second message of the same second with the same words blocks again and moves the version, though the card reads the same", async () => {
  const { write } = useChat("line");
  const card = await agentCard("line");
  const version = () => {
    const d = of(card.id);
    if (!d) {
      throw new Error("the card is gone");
    }
    return { blockedBy: blockedByOf(d), version: agentQuestionVersionOf(d) };
  };
  const second = Math.ceil((clock().getTime() - T0 + 2000) / 1000) * 1000;
  write(second, "line:mai-1", { text: "Hello?" });
  expect(await send(card.id, "phone")).toMatchObject({ kind: "send-failed" });
  const first = version();
  write(second, "line:mai-2", { text: "Hello?" });
  expect(await send(card.id, "phone")).toMatchObject({ kind: "send-failed" });
  const next = version();
  expect(next.blockedBy).toEqual(first.blockedBy);
  expect(next.version).not.toBe(first.version);
  await expect(
    answerSubmittedRequest(card.id, ["send"], undefined, {
      sentFrom: "phone",
      version: { named: first.version },
      via: "connector",
    })
  ).rejects.toThrow(STALE_WORDS);
  expect(await send(card.id, "phone")).toMatchObject({ kind: "sent" });
});

test("blocked-card-shows-why: a block moves the version of a draft he rewrote too, so another client's tap from before it is refused; his phone shows no warning on his own words", async () => {
  const { write } = useChat("line");
  const card = await agentCard("line");
  await editDraftByHand(card.id, {
    bubbles: [{ i: 0, text: "Late, sorry" }],
  });
  const now = () => {
    const d = of(card.id);
    if (!d) {
      throw new Error("the card is gone");
    }
    return { blockedBy: blockedByOf(d), version: agentQuestionVersionOf(d) };
  };
  const before = now().version;
  const tap = () =>
    answerSubmittedRequest(card.id, ["send"], undefined, {
      version: { named: before },
      via: "connector",
    });
  write(clock().getTime() - T0 + 2000, "line:mai-1");
  expect((await tap()).at(-1)).toMatchObject({ kind: "send-failed" });
  await expect(tap()).rejects.toThrow(STALE_WORDS);
  expect(now().blockedBy).toBeNull();
  expect(await send(card.id, "phone")).toMatchObject({ kind: "sent" });
});

test("a checked send blocked by Mai goes on the next Send; two messages of one second block once; one archived after the block but written before it blocks", async () => {
  const { write } = useChat("line");
  const card = await agentCard("line", new Date(T0));
  write(2000, "line:mai-1");
  expect(await send(card.id)).toMatchObject({
    error: "not sent: someone wrote in Mai Tran since this draft was written",
  });
  expect(of(card.id)?.notSent?.wrote).toMatchObject({
    id: "line:mai-1",
    sameSecond: [],
  });
  expect(await send(card.id)).toMatchObject({ kind: "sent" });
  // Each later card is asked after the Send before it, and Mai writes after that.
  const later = (ms: number) => clock().getTime() - T0 + ms;
  const two = await agentCard("line");
  const second = Math.ceil(later(2000) / 1000) * 1000;
  write(second, "line:mai-2a");
  write(second + 300, "line:mai-2b");
  expect(await send(two.id)).toMatchObject({ kind: "send-failed" });
  expect(await send(two.id)).toMatchObject({ kind: "sent" });
  const late = await agentCard("line", new Date(T0 + second + 1000));
  write(second + 3000, "line:mai-3");
  expect(await send(late.id)).toMatchObject({ kind: "send-failed" });
  // Written a second after the blocking one, copied to the archive only after the block.
  write(second + 4000, "line:mai-3-late");
  expect(await send(late.id)).toMatchObject({ kind: "send-failed" });
  expect(await send(late.id)).toMatchObject({ kind: "sent" });
});

test("an agent card's send is blocked by a message in its ask's second; after that block, the messages of that second never block it again", async () => {
  const { write } = useChat("line");
  const asked = new Date(T0 + 10_500);
  const card = await agentCard("line", asked);
  write(10_200, "line:before-ask");
  write(10_800, "line:after-ask");
  expect(await send(card.id)).toMatchObject({
    error: "not sent: someone wrote in Mai Tran since this draft was written",
  });
  expect(await send(card.id)).toMatchObject({ kind: "sent" });
});

test("agent-reaction-checks-chat: an agent's 👍 card is refused when Mai wrote since it was asked", async () => {
  const { write } = useChat("line");
  write(-1000, "line:mai-1");
  const like = await agentCard("line", new Date(), {
    onMessage: "line:mai-1",
    reaction: "👍",
  });
  write(clock().getTime() - T0 + 1000, "line:mai-2");
  expect(await send(like.id)).toMatchObject({
    error: "not sent: someone wrote in Mai Tran since this draft was written",
  });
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
  if (!sent) {
    throw new Error("missing sent card");
  }
  expect(isSendingOf({ ...sent, send: undefined })).toBe(false);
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
