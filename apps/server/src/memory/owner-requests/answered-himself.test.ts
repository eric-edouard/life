import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  setSystemTime,
  spyOn,
  test,
} from "bun:test";
import { rmSync } from "node:fs";
import { DAY, MIN } from "../../core/clock";
import type { SourceEvent } from "../../records/source";
import type { Descriptor } from "../../sources/shared/contract";
import { TAKES_ALL } from "../../test-data/messaging-fake";
import { seedMatterEvents } from "../../test-data/test-matters";
import { cursorAt } from "../asks/draft";
import { readMatterById } from "../matters/matter-index-reads";
import { MATTER_LOG } from "../store/memory-paths";
import { answerSubmittedRequest } from "./answer-submitted-request";
import {
  takeMattersHeAnswered,
  withdrawDraftsAnsweredInChat,
} from "./answered-himself";
// biome-ignore lint/performance/noNamespaceImport: a test spies on its functions
import * as draftSend from "./draft-send";
import { submitOwnerRequest } from "./submit-owner-request";
import { DECISIONS } from "./submitted-request-events";
import { settledBetween } from "./submitted-request-state";
import { agentQuestionsNow } from "./submitted-requests";

// His own send answers a card (`answered-himself.ts`): his message in its draft's chat, or his mail to its recipients,
// withdraws it by code, and its matter becomes his. Made-up chats, mail and people.

/** A chat that takes everything besides text. */
const NOW = new Date("2026-11-18T09:00:00.000Z");
const later = (ms: number) => new Date(NOW.getTime() + ms);
const ask = (over = {}) => ({
  context: "Kit's quote came in at 400 euros.",
  deadline: later(2 * DAY).toISOString(),
  links: ["https://example.com/session/1"],
  onSilence: "wait",
  options: [
    { id: "yes", label: "Book Kit" },
    { id: "wait", label: "Wait" },
  ],
  question: "Book Kit to fix the boiler?",
  title: "Fix the boiler",
  ...over,
});
const draft = {
  channel: "whatsapp",
  styleDigest: "none",
  text: "Can you come Friday?",
  to: "Kit",
};
/** Life's reading of a draft's chat, made up: Kit's one WhatsApp chat. */
const readChat = () =>
  Promise.resolve({
    ...draft,
    chat: "155@s.whatsapp.net",
    to: "Kit Moreau",
  });
const stateOf = (id: string, at = NOW) =>
  agentQuestionsNow(at).find((d) => d.id === id)?.state;
/** A card whose draft Life resolved to a made-up chat, its sending option first. */
const draftCard = (over = {}) =>
  submitOwnerRequest(
    "planner",
    ask({
      draft,
      options: [
        { id: "send", label: "Send it", outgoing: true },
        { id: "wait", label: "Wait" },
      ],
      ...over,
    }),
    NOW,
    readChat
  );

const mailDraft = {
  channel: "gmail",
  from: "owner@example.test",
  styleDigest: "none",
  subject: "Boiler quote",
  text: "Friday works for us.",
  to: "kit@example.test",
};
/** A card whose mail draft Life resolved, the thread's last line Kit's, 20 minutes before the ask. */
const mailCard = (over = {}) =>
  submitOwnerRequest(
    "planner",
    ask({
      draft: mailDraft,
      options: [
        { id: "send", label: "Send it", outgoing: true },
        { id: "wait", label: "Wait" },
      ],
      ...over,
    }),
    NOW,
    () =>
      Promise.resolve({
        ...mailDraft,
        recent: [
          {
            at: later(-20 * MIN).toISOString(),
            sender: {
              kind: "person" as const,
              name: "Kit Moreau",
              ref: "person:kit-moreau",
            },
            text: "Here is the quote.",
          },
        ],
      })
  );

beforeEach(() => {
  rmSync(DECISIONS, { force: true });
  rmSync(MATTER_LOG, { force: true });
});
afterEach(() => setSystemTime());

/** Kit's made-up WhatsApp chat holding `messages` (at minutes after the card, his own or Kit's), and a send path that sends. */
const kitChat = (
  messages: { fromMe: boolean; min: number }[],
  chat = "155@s.whatsapp.net"
) => {
  const events = messages.map(
    ({ fromMe, min }): SourceEvent => ({
      at: later(min * MIN).toISOString(),
      chat,
      chatName: "Kit Moreau",
      fromMe,
      id: `m${min}`,
      sender: fromMe ? "me" : "Kit Moreau",
      source: "whatsapp",
      text: "Friday is fine",
    })
  );
  return {
    kind: "chat",
    label: "WhatsApp",
    name: "whatsapp",
    read: () => events,
    send: {
      block: async () => undefined,
      holds: (chats) => chats,
      limitMs: () => 1000,
      refusal: async () => undefined,
      send: async () => ["$sent"],
      takes: () => TAKES_ALL,
    },
    silentAfter: 0,
  } satisfies Descriptor as Descriptor;
};
/** The watcher's step over `chat` alone. */
const withdrawAt = (min: number, chat: Descriptor) =>
  withdrawDraftsAnsweredInChat(later(min * MIN), (cards) =>
    draftSend.wroteSince(cards, [chat])
  );

test("a new 1:1 chat opened by its phone is withdrawn when his message there is filed under its @lid (#2514)", async () => {
  const { id } = await draftCard();
  const lid = kitChat([{ fromMe: true, min: 5 }], "900@lid");
  expect(withdrawAt(6, lid)).toEqual([]);
  const keyed = {
    ...lid,
    send: { ...lid.send, keysOf: (c: string) => [c, "900@lid"] },
  } as Descriptor;
  expect(withdrawAt(6, keyed)).toEqual([id]);
});

// Regression case: unreadable-source-spares-others
test("unreadable-source-spares-others: a chat source that can't be read now leaves the others' cards to be withdrawn (#1845)", async () => {
  const { id } = await draftCard();
  const tg = {
    channel: "telegram",
    styleDigest: "none",
    text: "Friday?",
    to: "Ana",
  };
  const stuck = await submitOwnerRequest(
    "planner",
    ask({
      draft: tg,
      options: [
        { id: "send", label: "Send it", outgoing: true },
        { id: "wait", label: "Wait" },
      ],
      title: "Ask Ana",
    }),
    NOW,
    () => Promise.resolve({ ...tg, chat: "77" })
  );
  let tried = false;
  const broken = {
    ...kitChat([]),
    name: "telegram",
    read: () => {
      tried = true;
      throw new Error("database is locked");
    },
  } as Descriptor;
  const chat = kitChat([{ fromMe: true, min: 5 }]);
  const [unread] = draftSend.wroteSince(
    [
      {
        draft: { channel: "telegram", chat: "77" },
        since: cursorAt(NOW),
      },
    ],
    [broken, chat]
  );
  expect(unread).toBeUndefined();
  expect(
    withdrawDraftsAnsweredInChat(later(6 * MIN), (c) =>
      draftSend.wroteSince(c, [broken, chat])
    )
  ).toEqual([id]);
  expect(tried).toBe(true);
  expect(stateOf(stuck.id, later(6 * MIN))).toBe("open");
});

test("his own message in a draft's chat after the ask withdraws the card, by code; its asker hears it once", async () => {
  const { id } = await draftCard();
  const chat = kitChat([{ fromMe: true, min: 5 }]);
  expect(withdrawAt(6, chat)).toEqual([id]);
  const [d] = agentQuestionsNow(later(6 * MIN));
  expect(d?.state).toBe("withdrawn");
  expect(d?.withdrawn).toMatchObject({
    answeredInChatAt: later(5 * MIN).toISOString(),
    at: later(6 * MIN).toISOString(),
    why: "he answered in the chat himself",
  });
  expect(withdrawAt(7, chat)).toEqual([]);
  // Settled when withdrawn, not at his message: a poll whose window passed 09:05 still hears it, once.
  const list = agentQuestionsNow(later(DAY));
  expect(settledBetween(list, NOW, later(5 * MIN))).toEqual([]);
  expect(settledBetween(list, later(5 * MIN), later(DAY))).toMatchObject([
    { id },
  ]);
  await expect(
    answerSubmittedRequest(id, ["send"], undefined, {
      now: later(8 * MIN),
      via: "connector",
    })
  ).rejects.toThrow("withdrawn");
});

test("someone else's message leaves the card open and his tap's send refused; his own before that refusal withdraws nothing", async () => {
  const { id } = await draftCard();
  const chat = kitChat([
    { fromMe: false, min: 3 },
    { fromMe: true, min: 4 },
  ]);
  // Kit's message alone withdraws nothing.
  expect(withdrawAt(5, kitChat([{ fromMe: false, min: 3 }]))).toEqual([]);
  expect(stateOf(id, later(5 * MIN))).toBe("open");
  setSystemTime(later(6 * MIN));
  const [, outcome] = await answerSubmittedRequest(id, ["send"], undefined, {
    deliver: (d, txn, steps) => draftSend.sendDraft(d, txn, steps, [chat]),
    now: later(6 * MIN),
    via: "connector",
  });
  expect(outcome).toMatchObject({ kind: "send-failed" });
  expect(String((outcome as { error?: string }).error)).toContain(
    "someone wrote in"
  );
  // The card is open again, and "since" is his tap: his 09:04 message is older, so nothing is withdrawn.
  expect(withdrawAt(7, chat)).toEqual([]);
  expect(stateOf(id, later(7 * MIN))).toBe("open");
  expect(withdrawAt(9, kitChat([{ fromMe: true, min: 8 }]))).toEqual([id]);
});

test("a card with no draft is untouched, and the same asker's second draft into its open draft's chat is refused with that card's id", async () => {
  const plain = await submitOwnerRequest("planner", ask(), NOW);
  const { id } = await draftCard();
  await expect(
    submitOwnerRequest(
      "planner",
      ask({
        draft,
        options: [
          { id: "send", label: "Send it", outgoing: true },
          { id: "wait", label: "Wait" },
        ],
      }),
      NOW,
      readChat
    )
  ).rejects.toThrow(`${id} already asks a draft into Kit Moreau`);
  // A card with no draft is still allowed beside it.
  await submitOwnerRequest("atlas", ask(), NOW);
  expect(withdrawAt(6, kitChat([{ fromMe: true, min: 5 }]))).toEqual([id]);
  expect(stateOf(plain.id, later(6 * MIN))).toBe("open");
  // Withdrawn, the chat takes a new draft.
  await expect(draftCard()).resolves.toMatchObject({ id: expect.any(String) });
});

test("his own mail to a mail draft's recipient after the ask withdraws the card, and his send makes its matter his", async () => {
  const matterId = "matter_00000000a601";
  seedMatterEvents([
    {
      at: NOW.toISOString(),
      goal: "The boiler is fixed",
      id: matterId,
      matterKey: matterId,
      primary: { at: NOW.toISOString(), ref: "msg:gmail|a601" },
      title: "Boiler",
    },
  ]);
  const { id } = await mailCard({ subject: matterId });
  const none = () => [];
  const mailAt = (min: number) => () => [
    {
      at: later(min * MIN).toISOString(),
      id: "m1",
      source: "mail",
      subject: "Friday",
    },
  ];
  // His mail before the ask is no answer to it.
  expect(
    withdrawDraftsAnsweredInChat(later(6 * MIN), none, mailAt(-5))
  ).toEqual([]);
  expect(withdrawDraftsAnsweredInChat(later(6 * MIN), none, mailAt(5))).toEqual(
    [id]
  );
  expect(agentQuestionsNow(later(6 * MIN))[0]?.withdrawn).toMatchObject({
    answeredInChatAt: later(5 * MIN).toISOString(),
  });
  expect(readMatterById(matterId)?.heldSince).toBe(
    later(6 * MIN).toISOString()
  );
});

test("his reply from another inbox on the draft's thread, sent before the card was asked, withdraws it (case answered-from-another-inbox)", async () => {
  const { id } = await mailCard();
  const none = () => [];
  const sent = (min: number, subject: string) => () => [
    { at: later(min * MIN).toISOString(), id: "m2", source: "mail", subject },
  ];
  // Before Kit's last line, or on another subject: no answer to this thread.
  expect(
    withdrawDraftsAnsweredInChat(
      later(MIN),
      none,
      sent(-30, "Re: Boiler quote")
    )
  ).toEqual([]);
  expect(
    withdrawDraftsAnsweredInChat(later(MIN), none, sent(-10, "Invoice"))
  ).toEqual([]);
  expect(stateOf(id, later(MIN))).toBe("open");
  // After Kit's last line, on the thread's subject (prefix and case aside), from whichever inbox: withdrawn.
  expect(
    withdrawDraftsAnsweredInChat(
      later(2 * MIN),
      none,
      sent(-10, "RE:  boiler   QUOTE")
    )
  ).toEqual([id]);
  expect(agentQuestionsNow(later(2 * MIN))[0]?.withdrawn).toMatchObject({
    answeredInChatAt: later(-10 * MIN).toISOString(),
  });
});

test("his mail answers a chat draft never: a chat card's withdrawal is its chat's alone", async () => {
  await draftCard();
  const mail = () => [
    {
      at: later(5 * MIN).toISOString(),
      id: "m3",
      source: "mail",
      subject: "Friday",
    },
  ];
  expect(withdrawDraftsAnsweredInChat(later(6 * MIN), () => [], mail)).toEqual(
    []
  );
});

describe("his-send-busy-matter-index", () => {
  it("a busy matter index never stops his answer's take: logged, not thrown", async () => {
    const matterId = "matter_00000000b701";
    seedMatterEvents([
      {
        at: NOW.toISOString(),
        goal: "The gate is painted",
        id: matterId,
        matterKey: matterId,
        primary: { at: NOW.toISOString(), ref: "msg:gmail|b701" },
        title: "Gate",
      },
    ]);
    const locks = await import("../../core/lock");
    const lock = spyOn(locks, "withSyncLock").mockImplementation(() => {
      throw new locks.SyncLockTimeout("held");
    });
    try {
      expect(() => takeMattersHeAnswered([matterId], NOW)).not.toThrow();
    } finally {
      lock.mockRestore();
    }
    expect(readMatterById(matterId)?.heldSince).toBeUndefined();
  });
});
