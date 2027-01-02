import { afterEach, beforeEach, expect, jest, spyOn, test } from "bun:test";
import { rmSync } from "node:fs";

import { clock, HOUR } from "../../core/clock";
import { OWNER_ASKER } from "../../core/life-names";
import { notSent } from "../../core/refused";
import type { SourceEvent } from "../../records/source";
import type { Outgoing } from "../../sources/shared/chat-contract";
import { NO_MESSAGE_ACTS } from "../../sources/shared/chat-takes";
import type { Descriptor } from "../../sources/shared/contract";
import type { MessageDraft, SentFrom, StoredDraft } from "../asks/draft";
import { cursorAt } from "../asks/draft";
import { answerSubmittedRequest } from "../needs-owner/answer-submitted-request";
import { editDraftByHand } from "../needs-owner/hand-edit";
import { submitOwnerRequest } from "../needs-owner/submit-owner-request";
import { MATTER_LOG } from "../store/memory-paths";
import * as sourcesModule from "../units/sources";
import { sendDraft } from "./draft-send";
import { FRESHEN_MS, sendLimitMs } from "./draft-send-parts";
import { typedRequestOf } from "./request-submission";
import { OWNER_REQUESTS } from "./submitted-request-events";
import { blockedByOf, readAll } from "./submitted-request-state";
import { agentQuestionsNow } from "./submitted-requests";

// Draft bubbles (chats-tab spec §5.2): each bubble sent once, in order, with its own send id; a new message between
// bubbles stops the rest, the card stays answered and a remainder card holds what did not go. Made-up chats and people.

const CHAT = "166@s.whatsapp.net";
const BUBBLES = ["Hi Mai", "On my way", "5 min"];
/** WhatsApp's archive keeps seconds. */
const secondAt = (ms = clock().getTime()) =>
  new Date(Math.floor(ms / 1000) * 1000).toISOString();

/** Mai's chat on a copy-lagged fake WhatsApp: what the network got shows in the archive only once a copy was asked (`freshen`). */
let network: SourceEvent[] = [];
let archived: SourceEvent[] = [];
/** Each send's txn, in order; a repeated txn gives back its first event, as a homeserver dedupes. */
let txns: string[] = [];
/** Runs after bubble `n` (1-based) went: Mai writing on the network, or the next send failing. */
let afterSend: (n: number) => void = () => undefined;
let failing: Error | undefined;
const LIMIT_MS = 30_000;

function maiChat(): Descriptor {
  const byTxn = new Map<string, string>();
  return {
    kind: "chat",
    label: "WhatsApp",
    name: "whatsapp",
    onMap: false,
    read: () => archived,
    send: {
      block: () => Promise.resolve(undefined),
      holds: (chats: string[]) => chats,
      limitMs: () => LIMIT_MS,
      messageIdOf: (_chat: string, id: string) => id,
      refusal: () => Promise.resolve(undefined),
      send: (d: Outgoing, txn: string) => {
        if (failing) {
          return Promise.reject(failing);
        }
        txns.push(txn);
        const known = byTxn.get(txn);
        if (typeof known === "string" && known !== "") {
          return Promise.resolve([known]);
        }
        const id = `whatsapp:166/${byTxn.size + 10}`;
        byTxn.set(txn, id);
        network.push({
          at: secondAt(),
          chat: CHAT,
          fromMe: true,
          id,
          sender: "me",
          source: "whatsapp",
          text: d.text ?? "",
        });
        afterSend(byTxn.size);
        return Promise.resolve([id]);
      },
      takes: () => ({
        ...NO_MESSAGE_ACTS,
        file: true,
        mentions: true,
        reaction: true,
        reply: true,
      }),
    },
    silentAfter: 1,
  };
}

const freshen = () => {
  archived.push(...network.splice(0));
  return Promise.resolve();
};

/** Mai writing now, on the network only; `alsoInSecond` a second message of hers stamped in the same second. */
const maiWrites = (text: string, alsoInSecond = false) => {
  const at = secondAt();
  for (const [i, t] of (alsoInSecond ? [text, "and you?"] : [text]).entries()) {
    network.push({
      at,
      chat: CHAT,
      fromMe: false,
      id: `whatsapp:166/${90 + network.length + archived.length + i}`,
      sender: "+66000000166",
      source: "whatsapp",
      text: t,
    });
  }
};

const readChat = (d: MessageDraft): Promise<StoredDraft> => {
  const { files: _files, ...rest } = d;
  return Promise.resolve({ ...rest, chat: CHAT, to: "Mai Tran" });
};

/** His page as he starts typing: every message so far seen. */
const seenNow = (now: Date) => ({
  ...cursorAt(now),
  sameSecond: [...archived, ...network].map((e) => e.id),
});

const typedBubbles = (bubbles = BUBBLES, now = new Date()) =>
  submitOwnerRequest(
    OWNER_ASKER,
    typedRequestOf(
      { draft: { bubbles, channel: "whatsapp", to: CHAT }, name: "Mai Tran" },
      now
    ),
    now,
    readChat,
    { seenUpTo: seenNow(now), typed: true }
  );

/** An agent's card with the same bubbles, whose send is checked before each. */
const lifesBubbles = (
  bubbles = BUBBLES,
  now = new Date(),
  translations?: string[]
) =>
  submitOwnerRequest(
    "planner",
    {
      context: "A made-up reason to ask.",
      deadline: new Date(now.getTime() + 3 * HOUR).toISOString(),
      draft: {
        bubbles,
        channel: "whatsapp",
        styleDigest: "none",
        to: CHAT,
        ...(translations ? { translations } : {}),
      },
      options: [
        { id: "send", label: "Send it", outgoing: true },
        { id: "wait", label: "Wait" },
      ],
      question: "Tell Mai you are close?",
      title: "Answer Mai",
    },
    now,
    readChat
  );

/** Lets every pending promise step run. */
const flush = async () => {
  for (let i = 0; i < 20; i += 1) {
    await Promise.resolve();
  }
};

/** His Send, its gaps between bubbles run on the fake clock (each step a freshen's longest wait), not real seconds. */
const send = async (id: string, steps: unknown[] = [], sentFrom?: SentFrom) => {
  const status = { done: false };
  const sending = answerSubmittedRequest(id, ["send"], undefined, {
    deliver: sendDraft,
    freshen,
    onStep: (step, detail) => {
      steps.push({ step, ...detail });
    },
    sentFrom,
    via: "connector",
  }).finally(() => {
    status.done = true;
  });
  while (!status.done) {
    await flush();
    jest.advanceTimersByTime(FRESHEN_MS);
  }
  return await sending;
};

const all = () =>
  agentQuestionsNow(new Date(), { includeOwnerComposedMessages: true });
const texts = () => [...archived, ...network].map((e) => e.text);

let sources: { mockRestore: () => void };
beforeEach(() => {
  jest.useFakeTimers();
  rmSync(OWNER_REQUESTS, { force: true });
  rmSync(MATTER_LOG, { force: true });
  network = [];
  archived = [];
  txns = [];
  failing = undefined;
  afterSend = () => undefined;
  sources = spyOn(sourcesModule, "enabledSources").mockReturnValue([maiChat()]);
});
afterEach(() => {
  jest.useRealTimers();
  sources.mockRestore();
  rmSync(OWNER_REQUESTS, { force: true });
});

test("bubbles go in order, each with its own txn (`<id>.b<i>`, `<id>.v<n>.b<i>` after a voided answer), so a homeserver deduping txns still gets every one; progress names each part; the limit counts every bubble and gap", async () => {
  const card = await lifesBubbles();
  expect(sendLimitMs(readAll().get(card.id)?.draft)).toBe(
    3 * LIMIT_MS + 2 * FRESHEN_MS
  );
  // A first answer voided: Mai wrote after the draft.
  maiWrites("Where are you?");
  await freshen();
  const [, blocked] = await send(card.id);
  expect(blocked).toMatchObject({ kind: "send-failed" });
  expect(txns).toEqual([]);
  // His Try again counts from the block: it goes, each bubble once.
  const steps: Record<string, unknown>[] = [];
  const [, sent] = await send(card.id, steps);
  expect(sent).toMatchObject({ kind: "sent" });
  expect(txns).toEqual([0, 1, 2].map((i) => `${card.id}.v1.b${i}`));
  expect(texts().slice(1)).toEqual(BUBBLES);
  const confirmed = steps.filter((s) => s.step === "confirmed");
  expect(confirmed).toEqual(
    [1, 2, 3].map((part, i) => ({
      eventId: `whatsapp:166/${10 + i}`,
      of: 3,
      part,
      step: "confirmed",
    }))
  );
  expect(readAll().get(card.id)?.send).toMatchObject({
    eventId: "whatsapp:166/10",
    moreEventIds: ["whatsapp:166/11", "whatsapp:166/12"],
  });
});

test("multi-bubble-stops-on-new-message: Mai writing on the network between bubbles 2 and 3, seen only once the archive is freshened, stops bubble 3: one `may have gone: 2 of its 3 parts` line with both ids, the card answered, and one remainder card", async () => {
  const card = await lifesBubbles();
  afterSend = (n) => {
    if (n === 2) {
      maiWrites("Already here", true);
    }
  };
  const [, line] = await send(card.id);
  expect(line).toMatchObject({
    eventId: "whatsapp:166/10",
    kind: "send-failed",
    moreEventIds: ["whatsapp:166/11"],
    stopped: { of: 3, sent: 2, why: "Mai Tran wrote since" },
  });
  expect(
    typeof line === "object" && line !== null && "error" in line
      ? line.error
      : ""
  ).toStartWith(
    "may have gone: 2 of its 3 parts were sent, the next was not sent"
  );
  expect(texts().filter((t) => BUBBLES.includes(t))).toEqual(
    BUBBLES.slice(0, 2)
  );
  const original = all().find((d) => d.id === card.id);
  expect(original?.state).toBe("answered");
  const remainder = all().find((d) => d.remainderOf === card.id);
  const mai = archived.filter((e) => !e.fromMe);
  expect(remainder).toMatchObject({
    asker: "planner",
    at: original?.send?.at,
    deadline: original?.deadline,
    draft: { chat: CHAT, text: "5 min", to: "Mai Tran" },
    options: original?.options,
    since: {
      at: mai[1]?.at,
      id: mai[1]?.id,
      sameSecond: [mai[0]?.id],
    },
    state: "open",
  });
  expect(remainder?.draft?.bubbles).toBeUndefined();
  expect(remainder?.seenUpTo).toBeUndefined();
  expect(remainder?.delivered).toMatchObject({ silent: true });
  // It says what stopped the run: his Send of it goes after that message.
  expect(remainder && blockedByOf(remainder)).toMatchObject({
    by: "Mai Tran",
    text: "and you?",
  });
});

test("own-words-always-send: Mai writing between his typed bubbles stops none of them", async () => {
  const card = await typedBubbles();
  afterSend = (n) => {
    if (n === 1) {
      maiWrites("Where are you?");
    }
  };
  const [, sent] = await send(card.id);
  expect(sent).toMatchObject({ kind: "sent" });
  expect(texts().filter((t) => BUBBLES.includes(t))).toEqual(BUBBLES);
  expect(all().find((d) => d.remainderOf === card.id)).toBeUndefined();
});

test("in-chat-send: Mai writing between the bubbles of Life's draft sent from its chat's page stops none of them", async () => {
  const card = await lifesBubbles();
  afterSend = (n) => {
    if (n === 1) {
      maiWrites("Where are you?");
    }
  };
  const [, sent] = await send(card.id, [], "chat");
  expect(sent).toMatchObject({ kind: "sent" });
  expect(texts().filter((t) => BUBBLES.includes(t))).toEqual(BUBBLES);
});

test("own-words-always-send: a remainder keeps which of its bubbles he wrote, and Life's words behind them; one left with only Life's is checked as Life's", async () => {
  const stopAfterFirst = async (i: number) => {
    const card = await lifesBubbles();
    await editDraftByHand(card.id, { bubbles: [{ i, text: "His own" }] });
    afterSend = () => {
      failing = notSent("the bridge is down");
    };
    await send(card.id, [], "phone");
    afterSend = () => undefined;
    failing = undefined;
    const left = all().find((d) => d.remainderOf === card.id);
    if (!left) {
      throw new Error("no remainder");
    }
    maiWrites("Where are you?");
    return { card: all().find((d) => d.id === card.id), left };
  };
  const his = await stopAfterFirst(2);
  expect(his.left).toMatchObject({
    agentDraft: { bubbles: BUBBLES.slice(1) },
    bubblesByOwner: [1],
    draft: { bubbles: [BUBBLES[1], "His own"] },
    handEditedAt: his.card?.handEditedAt,
  });
  expect((await send(his.left.id, [], "phone")).at(-1)).toMatchObject({
    kind: "sent",
  });
  const lifes = await stopAfterFirst(0);
  expect(lifes.left.bubblesByOwner).toBeUndefined();
  expect(lifes.left.draft?.bubbles).toEqual(BUBBLES.slice(1));
  expect((await send(lifes.left.id, [], "phone")).at(-1)).toMatchObject({
    kind: "send-failed",
  });
});

test("a typed run its network stopped leaves a typed remainder, out of the open requests, for an hour", async () => {
  const card = await typedBubbles(["One", "Two"]);
  afterSend = () => {
    failing = notSent("the bridge is down");
  };
  await send(card.id);
  const original = all().find((d) => d.id === card.id);
  const remainder = all().find((d) => d.remainderOf === card.id);
  expect(remainder).toMatchObject({
    deadline: new Date(
      Date.parse(original?.send?.at ?? "") + HOUR
    ).toISOString(),
    draft: { text: "Two" },
    origin: "typed",
  });
  expect(agentQuestionsNow(new Date()).map((d) => d.id)).not.toContain(
    remainder?.id
  );
});

test("multi-bubble-remainder-never-resends: answering the remainder sends only the unsent bubble, unblocked by the message that stopped the loop and its same-second sibling; a next bubble that may have gone makes none", async () => {
  const card = await lifesBubbles();
  afterSend = (n) => {
    if (n === 2) {
      maiWrites("Already here", true);
    }
  };
  await send(card.id);
  afterSend = () => undefined;
  const remainder = all().find((d) => d.remainderOf === card.id);
  const [, sent] = await send(remainder?.id ?? "");
  expect(sent).toMatchObject({ kind: "sent" });
  expect(texts().filter((t) => BUBBLES.includes(t))).toEqual(BUBBLES);
  expect(txns.at(-1)).toBe(remainder?.id);

  // The next bubble may have gone: no remainder, the card answered, nothing to retry.
  const other = await lifesBubbles(["One", "Two"]);
  afterSend = () => {
    failing = new Error("the network timed out");
  };
  const [, line] = await send(other.id);
  expect(line).toMatchObject({
    kind: "send-failed",
    stopped: { of: 2, sent: 1, why: "the network timed out" },
  });
  expect(
    typeof line === "object" && line !== null && "eventId" in line
      ? line.eventId
      : undefined
  ).toBeUndefined();
  expect(all().find((d) => d.remainderOf === other.id)).toBeUndefined();
  expect(all().find((d) => d.id === other.id)?.state).toBe("answered");
});

test("hand-edit-one-call: three changed bubbles are one edit on the same card, each changed bubble's translation set; after a block on a second shared by two messages, neither refuses its send", async () => {
  const card = await lifesBubbles(
    ["สวัสดี", "ถึงแล้ว", "อีก 5 นาที", "ok"],
    new Date(),
    ["Hello", "Arrived", "5 more min", "ok"]
  );
  // Blocked: Mai wrote twice in one second after the draft.
  maiWrites("Where are you?", true);
  await freshen();
  await send(card.id);
  const before = readAll().size;
  const edit = (
    await editDraftByHand(card.id, {
      bubbles: [
        { i: 0, text: "Hi", translation: "Hi" },
        { i: 1, text: "Here", translation: "Here" },
        { i: 3, text: "ok!", translation: "ok!" },
      ],
    })
  ).id;
  // One card still: his words on it, its id kept.
  expect(edit).toBe(card.id);
  expect(readAll().size).toBe(before);
  const edited = all().find((d) => d.id === card.id);
  expect(edited?.bubblesByOwner).toEqual([0, 1, 3]);
  expect(edited?.draft).toMatchObject({
    bubbles: ["Hi", "Here", "อีก 5 นาที", "ok!"],
    translations: ["Hi", "Here", "5 more min", "ok!"],
  });
  // Both of Mai's messages of that second were seen at the block: neither blocks his edited send.
  const [, sent] = await send(card.id);
  expect(sent).toMatchObject({ kind: "sent" });
  expect(texts().slice(-4)).toEqual(["Hi", "Here", "อีก 5 นาที", "ok!"]);
});
