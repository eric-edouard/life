import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest,
  spyOn,
  test,
} from "bun:test";
import { appendFileSync, readFileSync, rmSync } from "node:fs";
import { appendFile } from "node:fs/promises";

import { DAY } from "../../core/clock";
import { OWNER_ASKER } from "../../core/life-names";
import type { SourceEvent } from "../../records/source";
import type { Outgoing } from "../../sources/shared/chat-contract";
import { NO_MESSAGE_ACTS } from "../../sources/shared/chat-takes";
import type { Descriptor } from "../../sources/shared/contract";
import type { MatterSeed } from "../../test-data/test-matters";
import { seedMatterEvents } from "../../test-data/test-matters";
import type { MessageDraft, StoredDraft } from "../asks/draft";
import { cursorAt } from "../asks/draft";
import { readMatterById } from "../matters/matter-index-reads";
import {
  answerSubmittedRequest,
  unstoredVoidOf,
} from "../needs-owner/answer-submitted-request";
import * as submitModule from "../needs-owner/submit-owner-request";
import { submitOwnerRequest } from "../needs-owner/submit-owner-request";
import { MATTER_LOG } from "../store/memory-paths";
import * as sourcesModule from "../units/sources";
import { chatKeyOf } from "./draft-contest";
import { sendDraft } from "./draft-send";
import { sendLimitMs } from "./draft-send-parts";
import { typedRequestOf } from "./request-submission";
import { ACT_GRACE, TURN_NEVER_CAME } from "./send-outcome";
import type { Answered } from "./submitted-request-events";
import {
  OWNER_REQUESTS,
  OWNER_REQUESTS_VERSION,
} from "./submitted-request-events";
import { agentQuestionsNow } from "./submitted-requests";

// One send per chat (chats-tab spec §5.1): a send into a chat another send runs into waits its turn, says `queued`,
// and sends after that one's outcome line; his typed card and an agent's sending card never withdraw or block each
// other. Made-up chats and people.

const PHONE_JID = "166@s.whatsapp.net";
const LID = "900@lid";

/** Mai's made-up WhatsApp chat: every message sent lands in it under the id its send returned; `@lid` folds to her phone JID. */
let maiEvents: SourceEvent[] = [];
/** The fake send's limit: a one-text WhatsApp send's by default. */
let limitMs = 30_000;
/** Whether reading a sent message's id throws, as a busy chat database does. */
let isIdReadFailing = false;
/** A text whose send the network takes but never confirms until `end` is called (a large file's), with how it ends. */
let unconfirmed: { end?: (error?: Error) => void; text: string } | undefined;
/** Why Mai's chat takes no send now, when it doesn't. */
let down: string | undefined;
function maiChat() {
  const events: SourceEvent[] = [];
  maiEvents = events;
  let n = 0;
  const chat: Descriptor = {
    kind: "chat",
    label: "WhatsApp",
    onMap: false,
    silentAfter: 1,
    messaging: {
      changed: (from) => ({ chats: [], messages: [], to: from }),
      chatList: () => [],
      end: () => ({}),
      fileOf: () => undefined,
      page: () => [],
      readChatKeyOf: () => (key: string) => (key === LID ? PHONE_JID : key),
      readThrough: () => new Map(),
      versions: () => [],
    },
    name: "whatsapp",
    read: () => events,
    send: {
      block: () => Promise.resolve(down),
      holds: (chats: string[]) => chats,
      keysOf: (c: string) => (c === PHONE_JID ? [PHONE_JID, LID] : [c]),
      limitMs: () => limitMs,
      messageIdOf: (_chat: string, id: string) => {
        if (isIdReadFailing) {
          throw new Error("the chat database is busy");
        }
        return id;
      },
      refusal: () => Promise.resolve(undefined),
      send: (
        d: Outgoing,
        _txn: string,
        onHanded?: (ids?: readonly string[], isLast?: boolean) => void
      ) => {
        n += 1;
        const id = `whatsapp:${n}`;
        events.push({
          at: new Date().toISOString(),
          chat: d.chat,
          fromMe: true,
          id,
          sender: "me",
          source: "whatsapp",
          text: d.text ?? d.reaction ?? "",
        });
        onHanded?.([id], true);
        const slow = unconfirmed;
        return slow && slow.text === d.text
          ? new Promise<string[]>((resolve, reject) => {
              slow.end = (error) => (error ? reject(error) : resolve([id]));
            })
          : Promise.resolve([id]);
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
  return chat;
}

const readChat = (d: MessageDraft): Promise<StoredDraft> => {
  const { files: _files, ...rest } = d;
  return Promise.resolve({
    ...rest,
    chat: d.to,
    to: "Mai Tran",
  });
};

const typedCard = (
  now: Date,
  draft: MessageDraft = {
    channel: "whatsapp",
    styleDigest: "none",
    text: "On my way",
    to: PHONE_JID,
  }
) =>
  submitOwnerRequest(
    OWNER_ASKER,
    typedRequestOf({ draft, name: "Mai Tran" }, now),
    now,
    readChat,
    { seenUpTo: cursorAt(now), typed: true }
  );

const agentCard = (
  now: Date,
  asker = "planner",
  to = PHONE_JID,
  subject?: string
) =>
  submitOwnerRequest(
    asker,
    {
      ...(typeof subject === "string" && subject !== "" ? { subject } : {}),
      context: "A made-up reason to ask.",
      deadline: new Date(now.getTime() + DAY).toISOString(),
      draft: {
        channel: "whatsapp",
        styleDigest: "none",
        text: "Running late",
        to,
      },
      options: [
        { id: "send", label: "Send it", outgoing: true },
        { id: "wait", label: "Wait" },
      ],
      question: "Tell Mai you are late?",
      title: "Answer Mai",
    },
    now,
    readChat
  );

const of = (id: string, at = new Date()) =>
  agentQuestionsNow(at, { includeOwnerComposedMessages: true }).find(
    (d) => d.id === id
  );

/** His Send of card `id`, its send held until `release` when `held`. */
function answer(id: string, { held = false, steps = [] as string[] } = {}) {
  let release = () => undefined as unknown;
  const done = answerSubmittedRequest(id, ["send"], undefined, {
    deliver: (d, txn, opts) =>
      held
        ? new Promise<string[]>((resolve, reject) => {
            release = () => sendDraft(d, txn, opts).then(resolve, reject);
          })
        : sendDraft(d, txn, opts),
    onStep: (s) => {
      steps.push(s);
    },
    via: "connector",
  });
  return { done, release: () => release(), steps };
}

/** Lets every pending promise step run. */
const flush = async () => {
  for (let i = 0; i < 20; i += 1) {
    await Promise.resolve();
  }
};

let sources: { mockRestore: () => void };
beforeEach(() => {
  rmSync(OWNER_REQUESTS, { force: true });
  rmSync(MATTER_LOG, { force: true });
  sources = spyOn(sourcesModule, "enabledSources").mockReturnValue([maiChat()]);
});
afterEach(() => {
  down = undefined;
  limitMs = 30_000;
  isIdReadFailing = false;
  unconfirmed = undefined;
  jest.useRealTimers();
  sources.mockRestore();
  rmSync(OWNER_REQUESTS, { force: true });
});

test("typed-n-plus-one-during-send: card N+1 asked while N's send runs is asked at once, waits its turn saying `queued`, never reads as never ended, and sends after N's outcome, not refused by N's own message", async () => {
  jest.useFakeTimers();
  const now = new Date();
  const n = await typedCard(now);
  const first = answer(n.id, { held: true });
  await flush();
  const next = await typedCard(new Date(), {
    channel: "whatsapp",
    styleDigest: "none",
    text: "5 min",
    to: PHONE_JID,
  });
  const second = answer(next.id);
  await flush();
  expect(second.steps).toEqual(["recorded", "queued"]);
  jest.advanceTimersByTime(10_000);
  await flush();
  expect(second.steps).toEqual(["recorded", "queued", "queued"]);
  // Past its own limit from his answer, it still waits its turn behind N, which runs within its own.
  const pastOwn = new Date(now.getTime() + 30_000 + ACT_GRACE + 1000);
  expect(of(next.id, pastOwn)).toMatchObject({ state: "answered" });
  expect(of(next.id, pastOwn)?.send).toBeUndefined();
  first.release();
  await first.done;
  const [, sent] = await second.done;
  expect(sent).toMatchObject({ kind: "sent" });
  expect(of(n.id)?.send).toMatchObject({ kind: "sent" });
  // N's outcome line came before N+1's send started.
  expect(Date.parse(of(next.id)?.sendStarted?.at ?? "")).toBeGreaterThanOrEqual(
    Date.parse(of(n.id)?.send?.at ?? "")
  );
});

test("typed-n-plus-one-during-send: a card behind a send past its own limit writes `not sent:` and sends nothing", async () => {
  jest.useFakeTimers();
  const now = new Date();
  const stuck = await typedCard(now);
  const first = answer(stuck.id, { held: true });
  await flush();
  const next = await typedCard(new Date(), {
    channel: "whatsapp",
    styleDigest: "none",
    text: "5 min",
    to: PHONE_JID,
  });
  const second = answer(next.id);
  await flush();
  const limit = sendLimitMs(of(stuck.id)?.draft);
  for (let t = 0; t <= limit + ACT_GRACE; t += 10_000) {
    jest.advanceTimersByTime(10_000);
    await flush();
  }
  const [, line] = await second.done;
  expect(line).toMatchObject({
    error: `not sent: ${TURN_NEVER_CAME}`,
    kind: "send-failed",
  });
  expect(of(next.id)).toMatchObject({ state: "open" });
  first.release();
  await first.done;
  // Its turn came too late: nothing of it went.
  expect(maiMessages()).toEqual(["On my way"]);
});

test("typed-n-plus-one-during-send: one queued behind a 10-file iMessage-length send (730 s limit) waits it out and sends, never `not sent: another send … didn't end`, live and as read", async () => {
  jest.useFakeTimers();
  limitMs = 730_000;
  const now = new Date();
  const long = await typedCard(now);
  const first = answer(long.id, { held: true });
  await flush();
  const next = await typedCard(new Date(), {
    channel: "whatsapp",
    styleDigest: "none",
    text: "5 min",
    to: PHONE_JID,
  });
  const second = answer(next.id);
  await flush();
  for (let t = 0; t < 700_000; t += 10_000) {
    jest.advanceTimersByTime(10_000);
    await flush();
  }
  const late = new Date(now.getTime() + 700_000);
  expect(of(next.id, late)).toMatchObject({ state: "answered" });
  expect(of(next.id, late)?.send).toBeUndefined();
  expect(of(long.id, late)?.send).toBeUndefined();
  first.release();
  await first.done;
  const [, sent] = await second.done;
  expect(sent).toMatchObject({ kind: "sent" });
  expect(maiMessages()).toEqual(["On my way", "5 min"]);
});

test.each([
  ["confirmed", undefined, { eventId: "whatsapp:1", kind: "sent" }],
  [
    "failed",
    new Error("may have gone: read the chat"),
    { error: "may have gone: read the chat", kind: "send-failed" },
  ],
] as const)(
  "text-behind-large-file: a text behind a large file the network took but hasn't confirmed goes once, while the file waits; the file, %s an hour later, keeps its own outcome",
  async (_ends, error, outcome) => {
    jest.useFakeTimers();
    limitMs = 8_000_000;
    const now = new Date();
    unconfirmed = { text: "film.mp4" };
    const film = await typedCard(now, {
      channel: "whatsapp",
      styleDigest: "none",
      text: "film.mp4",
      to: PHONE_JID,
    });
    const first = answer(film.id);
    await flush();
    // Typed before the film showed in the chat: the film is his own send, never "you wrote since".
    const text = await typedCard(now, {
      channel: "whatsapp",
      styleDigest: "none",
      text: "5 min",
      to: PHONE_JID,
    });
    const second = answer(text.id);
    await flush();
    // The bridge itself holds the chat's next message for 5 minutes: until then the text waits its turn.
    for (let t = 0; t < 5 * 60_000; t += 10_000) {
      jest.advanceTimersByTime(10_000);
      await flush();
    }
    expect(maiMessages()).toEqual(["film.mp4"]);
    for (let t = 0; t < 60_000; t += 10_000) {
      jest.advanceTimersByTime(10_000);
      await flush();
    }
    expect(maiMessages()).toEqual(["film.mp4", "5 min"]);
    expect((await second.done)[1]).toMatchObject({
      eventId: "whatsapp:2",
      kind: "sent",
    });
    expect(of(film.id)?.send).toBeUndefined();
    // A third goes at once: the film no longer holds the chat.
    const third = await typedCard(now, {
      channel: "whatsapp",
      styleDigest: "none",
      text: "Here",
      to: PHONE_JID,
    });
    const last = answer(third.id);
    expect((await last.done)[1]).toMatchObject({ kind: "sent" });
    expect(last.steps).not.toContain("queued");
    jest.advanceTimersByTime(3_600_000);
    unconfirmed.end?.(error);
    expect((await first.done)[1]).toMatchObject(outcome);
    expect(of(film.id)?.send).toMatchObject(outcome);
    expect(of(text.id)?.send).toMatchObject({ kind: "sent" });
    expect(maiMessages()).toEqual(["film.mp4", "5 min", "Here"]);
  }
);

test("a throw reading the chat before the hand-off (a busy chat database) is `not sent:`: no `send-started`, the card open again, nothing sent", async () => {
  const sent = await typedCard(new Date());
  await answer(sent.id).done;
  isIdReadFailing = true;
  const next = await typedCard(new Date(), {
    channel: "whatsapp",
    styleDigest: "none",
    text: "5 min",
    to: PHONE_JID,
  });
  const [, line] = await answer(next.id).done;
  expect(line).toMatchObject({
    error: "not sent: the chat database is busy",
    kind: "send-failed",
  });
  expect(of(next.id)).toMatchObject({ state: "open" });
  expect(of(next.id)?.sendStarted).toBeUndefined();
  expect(maiMessages()).toEqual(["On my way"]);
});

test("one send per chat, as read: a send waiting its turn whose process died is `not sent` once the send ahead ends; a send with nothing ahead is timed from his answer as before", async () => {
  const t0 = new Date();
  const at = (ms: number) => new Date(t0.getTime() + ms).toISOString();
  const line = (o: object) =>
    appendFileSync(
      OWNER_REQUESTS,
      `${JSON.stringify({ schemaVersion: OWNER_REQUESTS_VERSION, ...o })}\n`
    );
  const ahead = await typedCard(t0);
  const behind = await typedCard(t0, {
    channel: "whatsapp",
    styleDigest: "none",
    text: "5 min",
    to: PHONE_JID,
  });
  const answered = { kind: "answered", options: ["send"], via: "connector" };
  line({ ...answered, at: at(0), id: ahead.id });
  line({ at: at(0), id: ahead.id, kind: "send-started" });
  line({ ...answered, at: at(1000), id: behind.id });
  const end = 30_000 + ACT_GRACE;
  // While the send ahead may still run, the one behind waits its turn, past its own limit from his answer too.
  expect(
    of(behind.id, new Date(t0.getTime() + end + 2000))?.send
  ).toBeUndefined();
  expect(
    of(behind.id, new Date(t0.getTime() + end + ACT_GRACE + 1))
  ).toMatchObject({
    notSent: { error: `not sent: ${TURN_NEVER_CAME}` },
    state: "open",
  });
  const aheadSend = of(ahead.id, new Date(t0.getTime() + end + 1))?.send;
  expect(aheadSend && "error" in aheadSend ? aheadSend.error : "").toContain(
    "may have gone"
  );
  // Nothing ahead and no `send-started`: stopped before hand-off, so `not sent:` and open again.
  const alone = await agentCard(t0, "planner", "177@s.whatsapp.net");
  line({ ...answered, at: at(0), id: alone.id });
  const aloneState = of(alone.id, new Date(t0.getTime() + end + 1));
  expect(aloneState?.state).toBe("open");
  expect(aloneState?.notSent?.error).toContain("not sent:");
});

test("a failure during pre-send checks writes no `send-started`, leaving the card unsent and open", async () => {
  const t0 = new Date();
  const card = await agentCard(t0);
  // Someone wrote in the chat after the card was asked -> pre-send check fails.
  maiEvents.push({
    at: new Date(t0.getTime() + 5000).toISOString(),
    chat: PHONE_JID,
    chatName: "Mai Tran",
    fromMe: false,
    id: "whatsapp:new-msg",
    sender: PHONE_JID,
    source: "whatsapp",
    text: "Actually wait",
  });
  const [, sendLine] = await answer(card.id).done;
  expect(sendLine).toMatchObject({ kind: "send-failed" });
  const after = of(card.id);
  expect(after?.state).toBe("open");
  expect(after?.notSent?.error).toContain("not sent:");
  expect(after?.sendStarted).toBeUndefined();
  const rawLines = readFileSync(OWNER_REQUESTS, "utf8").trim().split("\n");
  expect(
    rawLines.some(
      (l) =>
        l.includes(`"id":"${card.id}"`) && l.includes('"kind":"send-started"')
    )
  ).toBe(false);
});

describe("queued-send-void-persisted", () => {
  /** His Send of card `id` at `at`, written as its line. */
  const answeredLine = (id: string, at: Date): string =>
    `${JSON.stringify({ at: at.toISOString(), id, kind: "answered", options: ["send"], schemaVersion: OWNER_REQUESTS_VERSION, via: "connector" })}\n`;
  /** An agent card answered behind a typed send that started and never ended, and an instant past that send's turn. */
  const queuedBehindDeadSend = async (): Promise<{
    id: string;
    later: Date;
  }> => {
    const t0 = new Date();
    const ahead = await typedCard(t0);
    const behind = await agentCard(t0);
    await appendFile(
      OWNER_REQUESTS,
      `${answeredLine(ahead.id, t0)}${JSON.stringify({ at: t0.toISOString(), id: ahead.id, kind: "send-started", schemaVersion: OWNER_REQUESTS_VERSION })}\n${answeredLine(behind.id, t0)}`
    );
    return {
      id: behind.id,
      later: new Date(t0.getTime() + limitMs + 2 * ACT_GRACE + 1),
    };
  };

  it("a send whose turn never came reads open, and his next answer is kept, not refused as answered already", async () => {
    const { id, later } = await queuedBehindDeadSend();
    expect(of(id, later)?.state).toBe("open");
    const [kept] = await answerSubmittedRequest(id, ["wait"], undefined, {
      now: later,
      via: "connector",
    });
    expect(of(id, later)).toMatchObject({
      answer: kept,
      notSent: { error: `not sent: ${TURN_NEVER_CAME}` },
      state: "answered",
    });
  });

  it("queued-send-void-stale-race: a void read before another process answered is never written over that answer", async () => {
    const { id, later } = await queuedBehindDeadSend();
    const read = { voided: of(id, later)?.voided };
    const last = read.voided?.at(-1);
    const winner: Answered = {
      at: later.toISOString(),
      id,
      kind: "answered",
      options: ["wait"],
      schemaVersion: OWNER_REQUESTS_VERSION,
      via: "connector",
    };
    expect(last?.notSent).toBeDefined();
    expect(last && unstoredVoidOf(read, last.answer)).toStrictEqual(last);
    expect(unstoredVoidOf(read, winner)).toBeUndefined();
  });
});

test("one send per chat, as read: a card behind a 730 s send waits as long as that send may run, then is `not sent`", async () => {
  limitMs = 730_000;
  const t0 = new Date();
  const line = (o: object) =>
    appendFileSync(
      OWNER_REQUESTS,
      `${JSON.stringify({ schemaVersion: OWNER_REQUESTS_VERSION, ...o })}\n`
    );
  const ahead = await typedCard(t0);
  const behind = await typedCard(t0, {
    channel: "whatsapp",
    styleDigest: "none",
    text: "5 min",
    to: PHONE_JID,
  });
  const answered = { kind: "answered", options: ["send"], via: "connector" };
  line({ ...answered, at: t0.toISOString(), id: ahead.id });
  line({ at: t0.toISOString(), id: ahead.id, kind: "send-started" });
  line({ ...answered, at: t0.toISOString(), id: behind.id });
  const end = 730_000 + ACT_GRACE;
  expect(
    of(behind.id, new Date(t0.getTime() + end - 1000))?.send
  ).toBeUndefined();
  expect(
    of(behind.id, new Date(t0.getTime() + end + ACT_GRACE + 1))
  ).toMatchObject({ notSent: { error: `not sent: ${TURN_NEVER_CAME}` } });
});

/** The words sent into Mai's chat, in order. */
const maiMessages = () => maiEvents.map((e) => e.text);

test("typed-card-meets-sending-agent-card: the agent's send runs, then his typed card's; neither is withdrawn nor blocked by the other's message; an agent asking while his typed 👍 sends is asked at once", async () => {
  const now = new Date();
  const agent = await agentCard(now);
  const agentSend = answer(agent.id, { held: true });
  await flush();
  const typed = await typedCard(new Date());
  expect(of(typed.id)?.contests).toBeUndefined();
  const typedSend = answer(typed.id);
  await flush();
  expect(typedSend.steps).toContain("queued");
  expect(of(agent.id)?.state).toBe("answered");
  agentSend.release();
  await agentSend.done;
  await typedSend.done;
  expect(of(agent.id)?.send).toMatchObject({ kind: "sent" });
  expect(of(typed.id)?.send).toMatchObject({ kind: "sent" });
  expect(maiMessages()).toEqual(["Running late", "On my way"]);
  // His 👍 going holds nothing: an agent's card asked meanwhile is asked, contesting nothing.
  const like = await typedCard(new Date(), {
    channel: "whatsapp",
    onMessage: "whatsapp:1",
    reaction: "👍",
    styleDigest: "none",
    to: PHONE_JID,
  });
  const likeSend = answer(like.id, { held: true });
  await flush();
  const asked = await agentCard(new Date(), "helper");
  expect(of(asked.id)).toMatchObject({ state: "open" });
  expect(of(asked.id)?.contests).toBeUndefined();
  likeSend.release();
  await likeSend.done;
});

test("one send per chat: an `@lid` card and a phone-JID card are one chat: his Send withdraws the agent's card asked into the `@lid`, and their sends share one queue", async () => {
  const now = new Date();
  expect(
    chatKeyOf({
      draft: { channel: "whatsapp", chat: LID },
    })
  ).toBe(
    chatKeyOf({
      draft: {
        channel: "whatsapp",
        chat: PHONE_JID,
      },
    })
  );
  const open = await agentCard(now, "planner", LID);
  const typed = await typedCard(new Date());
  await answer(typed.id).done;
  expect(of(open.id)?.withdrawn).toMatchObject({
    replacedBy: typed.id,
    why: "he sent a newer draft into its chat instead",
  });
  const running = await agentCard(new Date(), "planner", LID);
  const agentSend = answer(running.id, { held: true });
  await flush();
  const next = await typedCard(new Date(), {
    channel: "whatsapp",
    styleDigest: "none",
    text: "5 min",
    to: PHONE_JID,
  });
  const typedSend = answer(next.id);
  await flush();
  expect(typedSend.steps).toEqual(["recorded", "queued"]);
  agentSend.release();
  await Promise.all([agentSend.done, typedSend.done]);
  expect(of(next.id)?.send).toMatchObject({ kind: "sent" });
});

/** A made-up open matter `id`, nothing done on it yet. */
const matterOf = (id: string): MatterSeed => ({
  at: new Date().toISOString(),
  goal: "Mai knows when he arrives",
  id,
  matterKey: id,
  primary: { at: new Date().toISOString(), ref: `msg:whatsapp|${id}` },
  title: "Arrival",
});

test("typed-preempts-at-answer: his typed Send makes the preempted agent card's matter his (he answered himself); his Send of one agent's card withdraws another's and makes nothing his", async () => {
  const [typedOver, agentOver] = ["matter_00000000b401", "matter_00000000b402"];
  seedMatterEvents([matterOf(typedOver), matterOf(agentOver)]);
  const now = new Date();
  const preempted = await agentCard(now, "planner", PHONE_JID, typedOver);
  const typed = await typedCard(new Date());
  await answer(typed.id).done;
  expect(of(preempted.id)?.state).toBe("withdrawn");
  expect(readMatterById(typedOver)?.heldSince).toBeTruthy();
  const other = "177@s.whatsapp.net";
  const picked = await agentCard(now, "planner", other);
  const passed = await agentCard(now, "helper", other, agentOver);
  await answer(picked.id).done;
  expect(of(passed.id)?.withdrawn).toMatchObject({ replacedBy: picked.id });
  expect(readMatterById(agentOver)?.heldSince ?? null).toBeNull();
});

test("typed-preempts-at-answer: his typed Send that ends `not sent:` (the bridge is down) withdraws nothing and makes no matter his; Try again does both", async () => {
  const matter = "matter_00000000b403";
  seedMatterEvents([matterOf(matter)]);
  const agent = await agentCard(new Date(), "planner", PHONE_JID, matter);
  const typed = await typedCard(new Date());
  down = "the bridge is down";
  const failed = (await answer(typed.id).done).at(-1);
  expect(failed).toMatchObject({ kind: "send-failed" });
  expect(
    typeof failed === "object" && failed !== null && "error" in failed
      ? failed.error
      : ""
  ).toMatch(/^not sent: /);
  expect(of(typed.id)?.state).toBe("open");
  expect(of(agent.id)?.state).toBe("open");
  expect(readMatterById(matter)?.heldSince ?? null).toBeNull();
  down = undefined;
  await answer(typed.id).done;
  expect(of(typed.id)?.send).toMatchObject({ kind: "sent" });
  expect(of(agent.id)?.withdrawn).toMatchObject({ replacedBy: typed.id });
  expect(readMatterById(matter)?.heldSince).toBeTruthy();
});

test("typed-preempts-at-answer: while his typed Send runs, his Send of an agent card asked before it is refused, and that card is withdrawn once his message went", async () => {
  const agent = await agentCard(new Date());
  const typed = await typedCard(new Date());
  const typedSend = answer(typed.id, { held: true });
  await flush();
  await expect(answer(agent.id).done).rejects.toThrow(
    "a newer message he sent into its chat is still going"
  );
  expect(of(agent.id)?.state).toBe("open");
  typedSend.release();
  await typedSend.done;
  expect(maiMessages()).toEqual(["On my way"]);
  expect(of(agent.id)?.withdrawn).toMatchObject({ replacedBy: typed.id });
});

test("typed-preempts-at-answer: when the withdrawal after his typed Send fails, the older agent card stays open but its Send is refused, and nothing more goes", async () => {
  const agent = await agentCard(new Date());
  const typed = await typedCard(new Date());
  const withdrawals = spyOn(
    submitModule,
    "appendWithdrawals"
  ).mockImplementation(() => {
    throw new Error("the owner-requests turn is busy");
  });
  try {
    await answer(typed.id).done;
  } finally {
    withdrawals.mockRestore();
  }
  expect(of(typed.id)?.send).toMatchObject({ kind: "sent" });
  expect(of(agent.id)?.state).toBe("open");
  await expect(answer(agent.id).done).rejects.toThrow(
    "a newer message he sent into its chat went, or may have"
  );
  expect(maiMessages()).toEqual(["On my way"]);
  expect(of(agent.id)?.state).toBe("open");
});

test("another asker's second card into a held chat still throws, as before his typed cards", async () => {
  const now = new Date();
  await agentCard(now, "planner");
  const waiting = await agentCard(now, "helper");
  expect(of(waiting.id)?.state).toBe("waiting");
  await expect(agentCard(now, "helper")).rejects.toThrow(
    `${waiting.id} already waits to ask`
  );
});

test("preempt-stays-in-its-chat: his Send of an agent card withdraws only the cards read in that chat, never a card on the same matter in another chat", async () => {
  const matter = "matter_00000000b404";
  seedMatterEvents([matterOf(matter)]);
  const now = new Date();
  const other = "188@s.whatsapp.net";
  const picked = await agentCard(now, "planner", other, matter);
  const passed = await agentCard(now, "helper", other, matter);
  const elsewhere = await agentCard(now, "scout", PHONE_JID, matter);
  await answer(picked.id).done;
  expect(of(passed.id)?.withdrawn).toMatchObject({ replacedBy: picked.id });
  expect(of(elsewhere.id)?.state).not.toBe("withdrawn");
});
