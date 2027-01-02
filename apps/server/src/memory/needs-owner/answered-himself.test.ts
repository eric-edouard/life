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
import { mkdtempDisposable } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { DAY, MIN } from "../../core/clock";
import type { SourceEvent } from "../../records/source";
import { readGmailSentTo } from "../../sources/mail/gmail-archive";
import { gmailCopier } from "../../sources/mail/gmail-copy";
import { gmailSource } from "../../sources/mail/mail-sources";
import type { Descriptor } from "../../sources/shared/contract";
import { fakeGog, got, ME } from "../../test-data/gmail-fake";
import { TAKES_ALL } from "../../test-data/messaging-fake";
import { seedMatterEvents } from "../../test-data/test-matters";
import { cursorAt } from "../asks/draft";
import { readMatterById } from "../matters/matter-index-reads";
import { readHisMailTo } from "../owner-requests/draft-ask";
import * as draftSend from "../owner-requests/draft-send";
import { OWNER_REQUESTS } from "../owner-requests/submitted-request-events";
import { settledBetween } from "../owner-requests/submitted-request-windows";
import { agentQuestionsNow } from "../owner-requests/submitted-requests";
import { MATTER_LOG } from "../store/memory-paths";
import { answerSubmittedRequest } from "./answer-submitted-request";
import {
  takeMattersHeAnswered,
  withdrawDraftsAnsweredInChat,
} from "./answered-himself";
import { submitOwnerRequest } from "./submit-owner-request";
import { agentQuestionVersionOf } from "./submitted-request-summary";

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
  rmSync(OWNER_REQUESTS, { force: true });
  rmSync(MATTER_LOG, { force: true });
});
afterEach(() => setSystemTime());

/** Kit's made-up WhatsApp chat holding `messages` (at minutes after the card, his own or Kit's), and a send path that sends. */
const kitChat = (
  messages: { fromMe: boolean; min: number }[],
  chat = "155@s.whatsapp.net"
) => {
  const events = messages.map(({ fromMe, min }): SourceEvent => ({
    at: later(min * MIN).toISOString(),
    chat,
    chatName: "Kit Moreau",
    fromMe,
    id: `m${min}`,
    sender: fromMe ? "me" : "Kit Moreau",
    source: "whatsapp",
    text: "Friday is fine",
  }));
  return {
    kind: "chat",
    label: "WhatsApp",
    name: "whatsapp",
    read: () => events,
    send: {
      block: () => Promise.resolve(undefined),
      holds: (chats) => chats,
      limitMs: () => 1000,
      refusal: () => Promise.resolve(undefined),
      send: () => Promise.resolve(["$sent"]),
      takes: () => TAKES_ALL,
    },
    onMap: false,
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
  expect(await withdrawAt(6, lid)).toEqual([]);
  if (!lid.send) {
    throw new Error("missing send path");
  }
  const keyed: Descriptor = {
    ...lid,
    send: { ...lid.send, keysOf: (c: string) => [c, "900@lid"] },
  };
  expect(await withdrawAt(6, keyed)).toEqual([id]);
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
  const broken: Descriptor = {
    ...kitChat([]),
    kind: "chat",
    name: "telegram",
    read: () => {
      tried = true;
      throw new Error("database is locked");
    },
  };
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
    await withdrawDraftsAnsweredInChat(later(6 * MIN), (c) =>
      draftSend.wroteSince(c, [broken, chat])
    )
  ).toEqual([id]);
  expect(tried).toBe(true);
  expect(stateOf(stuck.id, later(6 * MIN))).toBe("open");
});

test("his own message in a draft's chat after the ask withdraws the card, by code; its asker hears it once", async () => {
  const { id } = await draftCard();
  const chat = kitChat([{ fromMe: true, min: 5 }]);
  expect(await withdrawAt(6, chat)).toEqual([id]);
  const [d] = agentQuestionsNow(later(6 * MIN));
  expect(d?.state).toBe("withdrawn");
  expect(d?.withdrawn).toMatchObject({
    answeredInChatAt: later(5 * MIN).toISOString(),
    at: later(6 * MIN).toISOString(),
    why: "he answered in the chat himself",
  });
  expect(await withdrawAt(7, chat)).toEqual([]);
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
  expect(await withdrawAt(5, kitChat([{ fromMe: false, min: 3 }]))).toEqual([]);
  expect(stateOf(id, later(5 * MIN))).toBe("open");
  setSystemTime(later(6 * MIN));
  const [, outcome] = await answerSubmittedRequest(id, ["send"], undefined, {
    deliver: (d, txn, steps) => draftSend.sendDraft(d, txn, steps, [chat]),
    now: later(6 * MIN),
    via: "connector",
  });
  expect(outcome).toMatchObject({ kind: "send-failed" });
  expect(
    typeof outcome === "object" && outcome !== null && "error" in outcome
      ? String(outcome.error)
      : ""
  ).toContain("someone wrote in");
  // The card is open again, and "since" is his tap: his 09:04 message is older, so nothing is withdrawn.
  expect(await withdrawAt(7, chat)).toEqual([]);
  expect(stateOf(id, later(7 * MIN))).toBe("open");
  expect(await withdrawAt(9, kitChat([{ fromMe: true, min: 8 }]))).toEqual([
    id,
  ]);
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
  expect(await withdrawAt(6, kitChat([{ fromMe: true, min: 5 }]))).toEqual([
    id,
  ]);
  expect(stateOf(plain.id, later(6 * MIN))).toBe("open");
  // Withdrawn, the chat takes a new draft.
  const nextDraft = await draftCard();
  expect(typeof nextDraft.id).toBe("string");
});

type Save = (key: string, min: number, labelIds?: string[]) => Promise<number>;
const mailbox: (archive: string) => Save = (archive: string) => {
  const g = fakeGog();
  const copy = gmailCopier({ accounts: () => [ME], archive, run: g.run });
  return (key: string, min: number, labelIds?: string[]): Promise<number> => {
    setSystemTime(later(min * MIN));
    g.live.set(ME, [key]);
    g.messages.set(
      key,
      got(key, {
        headers: { from: ME, to: mailDraft.to, subject: mailDraft.subject },
        internalDate: later(min * MIN).getTime(),
        labelIds,
      })
    );
    return copy();
  };
};

describe("mail-draft-is-not-a-send", () => {
  const editedAt = 3;
  const sentAt = 4;
  const now = later((sentAt + 1) * MIN);
  const versions: () => string[] = () =>
    agentQuestionsNow(now).map((card) => agentQuestionVersionOf(card));
  const withdrawAnsweredMail: (archive: string) => Promise<string[]> = (
    archive: string
  ) => {
    const source: Descriptor = {
      ...gmailSource,
      kind: "mail",
      readSentTo: (addresses: readonly string[], since: Date) =>
        readGmailSentTo(addresses, since, archive),
    };
    return withdrawDraftsAnsweredInChat(
      now,
      () => [],
      (d) => readHisMailTo(d, now, [source])
    );
  };
  it("keeps the same approval through Gmail draft saves and edits until Sent", async () => {
    await using archive = await mkdtempDisposable(
      join(tmpdir(), "approval-mail-")
    );
    const save = mailbox(archive.path);
    const { id } = await mailCard();
    const before = versions();
    expect([
      await save("legacy", 1),
      await save("unsubmitted", 2, ["DRAFT"]),
      await save("edited", editedAt, ["DRAFT"]),
    ]).toStrictEqual([1, 0, 0]);
    expect(await withdrawAnsweredMail(archive.path)).toStrictEqual([]);
    expect(versions()).toStrictEqual(before);
    await save("edited", sentAt, ["SENT"]);
    expect(await withdrawAnsweredMail(archive.path)).toStrictEqual([id]);
    expect(agentQuestionsNow(now)[0]?.withdrawn?.answeredInChatAt).toBe(
      later(sentAt * MIN).toISOString()
    );
  });
});

test("his own mail on a mail draft's thread after the ask withdraws the card, and his send makes its matter his; his other mail to the same people does not (owner-requests audit #2)", async () => {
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
  const mailAt = (min: number, subject: string) => () => [
    {
      at: later(min * MIN).toISOString(),
      id: "m1",
      source: "mail",
      subject,
    },
  ];
  // His mail before Kit's last line, or on another subject after the ask, is no answer to it.
  expect(
    await withdrawDraftsAnsweredInChat(
      later(6 * MIN),
      none,
      mailAt(-30, "Re: Boiler quote")
    )
  ).toEqual([]);
  expect(
    await withdrawDraftsAnsweredInChat(
      later(6 * MIN),
      none,
      mailAt(5, "Friday")
    )
  ).toEqual([]);
  expect(
    await withdrawDraftsAnsweredInChat(
      later(6 * MIN),
      none,
      mailAt(5, "Re: Boiler quote")
    )
  ).toEqual([id]);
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
    await withdrawDraftsAnsweredInChat(
      later(MIN),
      none,
      sent(-30, "Re: Boiler quote")
    )
  ).toEqual([]);
  expect(
    await withdrawDraftsAnsweredInChat(later(MIN), none, sent(-10, "Invoice"))
  ).toEqual([]);
  expect(stateOf(id, later(MIN))).toBe("open");
  // After Kit's last line, on the thread's subject (prefix and case aside), from whichever inbox: withdrawn.
  expect(
    await withdrawDraftsAnsweredInChat(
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
  expect(
    await withdrawDraftsAnsweredInChat(later(6 * MIN), () => [], mail)
  ).toEqual([]);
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
