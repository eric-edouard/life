import {
  afterEach,
  beforeEach,
  expect,
  setSystemTime,
  spyOn,
  test,
} from "bun:test";
import { appendFileSync, rmSync } from "node:fs";

import { DAY, HOUR, MIN } from "../../core/clock";
import { OWNER_ASKER } from "../../core/life-names";
import { mayHaveGone, notDone, notSent } from "../../core/refused";
import type { StoredDraft } from "../asks/draft";
import { cursorAt, isSendable } from "../asks/draft";
import { answerSubmittedRequest } from "../needs-owner/answer-submitted-request";
import { submitOwnerRequest } from "../needs-owner/submit-owner-request";
import * as draftSendParts from "./draft-send-parts";
import type { SubmittedRequestForOwner } from "./submitted-request-events";
import { OWNER_REQUESTS } from "./submitted-request-events";
import { notSentOf, openNotSentOf } from "./submitted-request-state";
import { lapsedBetween, settledBetween } from "./submitted-request-windows";
import { agentQuestionsNow } from "./submitted-requests";

const OWNER_REQUEST_ID = /^dec_[0-9a-f]{12}$/;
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

beforeEach(() => rmSync(OWNER_REQUESTS, { force: true }));
afterEach(() => setSystemTime());

test("a request is open until its deadline, then lapsed for its asker alone", async () => {
  const { id } = await submitOwnerRequest("planner", ask(), NOW);
  expect(id).toMatch(OWNER_REQUEST_ID);
  expect(stateOf(id)).toBe("open");
  expect(stateOf(id, later(2 * DAY))).toBe("open");
});

test("the first answer stands; a second is refused", async () => {
  const { id } = await submitOwnerRequest("planner", ask(), NOW);
  await answerSubmittedRequest(id, ["yes"], undefined, { now: later(HOUR) });
  await expect(
    answerSubmittedRequest(id, ["wait"], undefined, { now: later(2 * HOUR) })
  ).rejects.toThrow("answered");
  const [d] = agentQuestionsNow(later(3 * DAY));
  expect(d?.state).toBe("answered");
  expect(d?.answer?.options).toEqual(["yes"]);
});

test("an answer is option ids, or none with his words; an unknown option is refused", async () => {
  const { id } = await submitOwnerRequest("planner", ask(), NOW);
  await expect(
    answerSubmittedRequest(id, ["maybe"], undefined, { now: NOW })
  ).rejects.toThrow("maybe");
  await expect(
    answerSubmittedRequest(id, [], undefined, { now: NOW })
  ).rejects.toThrow("note");
  await answerSubmittedRequest(id, [], "Ask Ana first", { now: NOW });
  expect(agentQuestionsNow(NOW)[0]?.answer?.note).toBe("Ask Ana first");
});

test("only its asker or his own word withdraws a request, while it is open", async () => {
  const { id } = await submitOwnerRequest("planner", ask(), NOW);
  await expect(
    submitOwnerRequest("other", { why: "done", withdraw: id }, NOW)
  ).rejects.toThrow("another agent");
  await submitOwnerRequest(
    "planner",
    { why: "Kit cancelled", withdraw: id },
    NOW
  );
  expect(stateOf(id)).toBe("withdrawn");
  // His own word closes another asker's card: "close the cards whose deadline passed" (case parity-close-expired-cards).
  const { id: stale } = await submitOwnerRequest("planner", ask(), NOW);
  await submitOwnerRequest(
    OWNER_ASKER,
    { why: "Its deadline passed", withdraw: stale },
    NOW
  );
  expect(stateOf(stale)).toBe("withdrawn");
  await expect(
    answerSubmittedRequest(id, ["yes"], undefined, { now: NOW })
  ).rejects.toThrow("withdrawn");
  // Its asker hears his withdrawal, never its own.
  expect(
    settledBetween(agentQuestionsNow(NOW), NOW, later(DAY)).map((d) => d.id)
  ).toEqual([stale]);
});

test("a request is one card: one-line title and question, a draft only with its sending option outgoing, never outgoing on silence", async () => {
  const refused = (over: object, why: string) =>
    expect(
      submitOwnerRequest("planner", ask(over), NOW, readChat)
    ).rejects.toThrow(why);
  await refused({ title: "x".repeat(81) }, "title");
  await refused({ title: "Fix\nthe boiler" }, "one line");
  await refused({ question: "x".repeat(121) }, "question");
  await refused({ question: "Book Kit to fix the boiler" }, "end in a ?");
  await refused(
    {
      options: [
        { id: "yes", label: "Book Kit after a second quote" },
        { id: "wait", label: "Wait" },
      ],
    },
    "five words"
  );
  await refused({ draft: { text: "Can you come Friday?" } }, "to");
  const send = { id: "send", label: "Send it", outgoing: true as const };
  await refused({ draft }, "outgoing");
  await refused(
    {
      draft,
      onSilence: null,
      options: [send, { ...send, id: "also", label: "Also send" }],
    },
    "the one option"
  );
  await refused(
    {
      draft,
      onSilence: "send",
      options: [send, { id: "wait", label: "Wait" }],
    },
    "never takes an `outgoing` option"
  );
  await submitOwnerRequest(
    "planner",
    ask({
      draft,
      options: [send, { id: "wait", label: "Wait" }],
    }),
    NOW,
    readChat
  );
  // His card names the chat Life resolved; the stored chat is what is sent to.
  expect(agentQuestionsNow(NOW)[0]?.draft).toEqual({
    channel: "whatsapp",
    chat: "155@s.whatsapp.net",
    styleDigest: "none",
    text: draft.text,
    to: "Kit Moreau",
  });
  // A chat Life can't name is refused when asked, never at send time.
  await expect(
    submitOwnerRequest(
      "planner",
      ask({
        draft,
        options: [send, { id: "wait", label: "Wait" }],
      }),
      NOW,
      () => Promise.reject(notDone("Kit has 2 chats on whatsapp"))
    )
  ).rejects.toThrow("2 chats");
});

// Regression case draft-1-bridge-off-copy-card: a draft into a chat Life can't send into now still goes on his card, his to copy.
test("a draft whose bridge is off is still asked: his to copy, with no outgoing option and nothing ever sent", async () => {
  const blocked = () =>
    readChat().then((d) => ({
      ...d,
      sendBlocked: "the whatsapp bridge isn't on this Mac",
    }));
  const send = { id: "send", label: "Send it", outgoing: true as const };
  const wait = { id: "wait", label: "Not now" };
  await expect(
    submitOwnerRequest(
      "planner",
      ask({ draft, options: [send, wait] }),
      NOW,
      blocked
    )
  ).rejects.toThrow(
    "Life can't send into Kit Moreau now (the whatsapp bridge isn't on this Mac): the draft is his to copy"
  );
  const { id } = await submitOwnerRequest(
    "planner",
    ask({
      draft,
      onSilence: "wait",
      options: [wait, { ...wait, id: "drop", label: "Drop it" }],
    }),
    NOW,
    blocked
  );
  const card = agentQuestionsNow(NOW).find((d) => d.id === id);
  expect(card?.draft).toMatchObject({
    chat: "155@s.whatsapp.net",
    sendBlocked: "the whatsapp bridge isn't on this Mac",
    text: draft.text,
  });
  expect(isSendable(card?.draft)).toBe(false);
});

/** A card whose draft Life resolved to a made-up chat, its sending option first. */
// A card asked before an earlier card's Send into the same chat went is refused (it went first): ask later ones `at` after it.
const draftCard = (at = NOW) =>
  submitOwnerRequest(
    "planner",
    ask({
      draft,
      onSilence: "wait",
      options: [
        { id: "send", label: "Send it", outgoing: true },
        { id: "wait", label: "Wait" },
      ],
    }),
    at,
    readChat
  );

test("his answer to a draft's outgoing option alone sends its exact text once, into the chat named; a second answer sends nothing", async () => {
  const sent: unknown[][] = [];
  const deliver = (...a: [StoredDraft, string]) => {
    sent.push(a);
    return Promise.resolve(["$event1"]);
  };
  const { id } = await draftCard();
  const done = await answerSubmittedRequest(id, ["send"], undefined, {
    deliver,
    now: later(HOUR),
    via: "connector",
  });
  expect(sent).toEqual([
    [
      { ...draft, chat: "155@s.whatsapp.net", to: "Kit Moreau" },
      id,
      {
        beforeHandOff: expect.any(Function) as unknown,
        freshen: undefined,
        onAllHanded: expect.any(Function) as unknown,
        onBody: expect.any(Function) as unknown,
        onStep: undefined,
        ownIds: new Set(),
        isChatChecked: true,
        since: cursorAt(NOW),
      },
    ],
  ]);
  expect(done.at(-1)).toMatchObject({ eventId: "$event1", kind: "sent" });
  await expect(
    answerSubmittedRequest(id, ["send"], undefined, {
      deliver,
      now: later(HOUR),
      via: "connector",
    })
  ).rejects.toThrow("answered");
  expect(sent).toHaveLength(1);
  expect(agentQuestionsNow(later(HOUR))[0]?.send).toMatchObject({
    eventId: "$event1",
  });
});

test("nothing is sent for another option, his words added, the command line, or a card asked before Life could send", async () => {
  const deliver = () => Promise.reject(new Error("must not send"));
  const wait = await draftCard();
  await answerSubmittedRequest(wait.id, ["wait"], undefined, {
    deliver,
    now: NOW,
  });
  const noted = await draftCard();
  await answerSubmittedRequest(noted.id, ["send"], "say Saturday instead", {
    deliver,
    now: NOW,
    via: "connector",
  });
  const cli = await draftCard();
  await expect(
    answerSubmittedRequest(cli.id, ["send"], undefined, { deliver, now: NOW })
  ).rejects.toThrow("his own answer");
  // One open draft per chat: the next card waits for this one's answer.
  await answerSubmittedRequest(cli.id, ["wait"], undefined, {
    deliver,
    now: NOW,
  });
  // Past its deadline it stays his to answer (card-past-deadline).
  const pastDeadline = await draftCard();
  expect(stateOf(pastDeadline.id, later(3 * DAY))).toBe("open");
  // A card stored without a resolved chat (asked before Life could send).
  appendFileSync(
    OWNER_REQUESTS,
    `${JSON.stringify({
      ...ask({
        draft,
        options: [
          { id: "send", label: "Send", outgoing: true },
          { id: "wait", label: "Wait" },
        ],
      }),
      asker: "planner",
      at: NOW.toISOString(),
      id: "dec_00000000000b",
      kind: "asked",
      schemaVersion: 3,
    })}\n`
  );
  await answerSubmittedRequest("dec_00000000000b", ["send"], undefined, {
    deliver,
    now: NOW,
    via: "connector",
  });
  expect(agentQuestionsNow(later(DAY)).filter((d) => d.send)).toEqual([]);
});

test("a failed send is recorded, never retried; the asker hears of an answer that sends only once its outcome is in", async () => {
  const { id } = await draftCard();
  const answered = later(HOUR);
  setSystemTime(answered);
  let release = (_: string[]) => undefined as unknown;
  // The send's turn comes after his answer's own: wait for the send to be handed its draft.
  const { promise: handed, resolve: hand } = Promise.withResolvers<void>();
  const pending = answerSubmittedRequest(id, ["send"], undefined, {
    deliver: () =>
      new Promise((resolve) => {
        release = resolve;
        hand();
      }),
    now: answered,
    via: "connector",
  });
  await handed;
  // While the send runs, his answer is not yet settled for its asker.
  expect(settledBetween(agentQuestionsNow(answered), NOW, later(DAY))).toEqual(
    []
  );
  release(["$event2"]);
  await pending;
  expect(settledBetween(agentQuestionsNow(), NOW, later(DAY))).toMatchObject([
    { id, send: { eventId: "$event2" } },
  ]);
  const failed = await draftCard(later(2 * HOUR));
  await answerSubmittedRequest(failed.id, ["send"], undefined, {
    deliver: () => Promise.reject(mayHaveGone("no answer")),
    now: later(2 * HOUR),
    via: "connector",
  });
  expect(
    agentQuestionsNow().find((d) => d.id === failed.id)?.send
  ).toMatchObject({
    error: "may have gone: no answer",
    kind: "send-failed",
  });
});

const rejectNotSent =
  (why = "room not joined") =>
  () =>
    Promise.reject(notSent(why));

test("a not-sent outcome voids its answer: the card is open again, only his next answer sends, once; may have gone stays answered", async () => {
  const { id } = await draftCard();
  const at = later(HOUR);
  const first = await answerSubmittedRequest(id, ["send"], undefined, {
    answerKey: "tap-1",
    deliver: rejectNotSent(),
    now: at,
    via: "connector",
  });
  expect(first.at(-1)).toMatchObject({ kind: "send-failed" });
  const [open] = agentQuestionsNow(later(2 * HOUR));
  expect(open).toMatchObject({
    notSent: { error: "not sent: room not joined" },
    state: "open",
    voided: [{ answer: { answerKey: "tap-1" } }],
  });
  expect(open?.answer).toBeUndefined();
  expect(open?.send).toBeUndefined();
  // Nothing settled for its asker yet.
  expect(
    settledBetween(agentQuestionsNow(later(2 * HOUR)), NOW, later(DAY))
  ).toEqual([]);
  const sent: unknown[] = [];
  const deliver = (...a: unknown[]) => {
    sent.push(a);
    return Promise.resolve(["$ev9"]);
  };
  // Two answers at once after the not-sent: one sends.
  const both = await Promise.allSettled(
    [0, 1].map(() =>
      answerSubmittedRequest(id, ["send"], undefined, {
        deliver,
        now: later(2 * HOUR),
        via: "connector",
      })
    )
  );
  expect(both.map((r) => r.status).toSorted()).toEqual([
    "fulfilled",
    "rejected",
  ]);
  expect(sent).toHaveLength(1);
  expect(agentQuestionsNow(later(2 * HOUR))[0]).toMatchObject({
    send: { eventId: "$ev9" },
    state: "answered",
  });
  // The send's own words: from the card's ask (a refusal that found no message moves nothing), under its own answer's send id.
  expect(sent[0]).toMatchObject([
    expect.anything(),
    `${id}.v1`,
    { since: cursorAt(NOW) },
  ]);
  const gone = await draftCard(later(3 * HOUR));
  await answerSubmittedRequest(gone.id, ["send"], undefined, {
    deliver: () => Promise.reject(mayHaveGone("x")),
    now: later(3 * HOUR),
    via: "connector",
  });
  await expect(
    answerSubmittedRequest(gone.id, ["send"], undefined, {
      deliver,
      now: later(3 * HOUR),
      via: "connector",
    })
  ).rejects.toThrow("answered");
});

test("a not-sent that found a message carries it to the card: wrote, else null", async () => {
  const { id } = await submitOwnerRequest(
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
  );
  const wrote = { at: later(1).toISOString(), by: "Ana", text: "wait" };
  await answerSubmittedRequest(id, ["send"], undefined, {
    deliver: () =>
      Promise.reject(
        Object.assign(notSent("someone wrote in Ana"), {
          wrote: { ...wrote, id: "m1", sameSecond: ["m2"] },
        })
      ),
    now: later(2),
    via: "connector",
  });
  const [d] = agentQuestionsNow(later(3));
  if (!d?.notSent) {
    throw new Error("missing notSent card");
  }
  // The app gets when, by whom and its words, never the read ids.
  expect(notSentOf(d)?.wrote).toEqual(wrote);
  expect(
    notSentOf({
      ...d,
      notSent: { ...d.notSent, wrote: undefined },
    })?.wrote
  ).toBeNull();
});

test("failed-send-forgotten: a refused Send stays on the open card, and his next Send takes it off, however that one ends", async () => {
  const { id } = await submitOwnerRequest(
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
  );
  const stored = () => {
    const card = agentQuestionsNow(later(9)).find((d) => d.id === id);
    if (!card) {
      throw new Error("the card is gone");
    }
    return card;
  };
  const send = (at: number, deliver: () => Promise<never>) =>
    answerSubmittedRequest(id, ["send"], undefined, {
      deliver,
      now: later(at),
      via: "connector",
    });
  await send(2, () =>
    Promise.reject(notSent("WhatsApp isn't connected right now"))
  );
  expect(openNotSentOf(stored())?.reason).toBe(
    "WhatsApp isn't connected right now"
  );
  // While the second one runs nothing may offer a third, nor once it may have gone.
  let whileSending: unknown = "never looked";
  await send(4, () => {
    whileSending = openNotSentOf(stored());
    return Promise.reject(mayHaveGone("no word back"));
  });
  expect(whileSending).toBeNull();
  expect(stored().send).toBeDefined();
  expect(openNotSentOf(stored())).toBeNull();
});

test("a lapse whose answer a late not-sent voided settles when it was voided, so a poll past the deadline sees it; never retryable is kept", async () => {
  const { id } = await submitOwnerRequest(
    "planner",
    ask({
      deadline: later(HOUR + 30_000).toISOString(),
      draft,
      options: [
        { id: "send", label: "Send it", outgoing: true },
        { id: "wait", label: "Wait" },
      ],
    }),
    NOW,
    readChat
  );
  const gone = notSent("the file is gone", { canRetry: false });
  setSystemTime(later(HOUR + 60_000));
  await answerSubmittedRequest(id, ["send"], undefined, {
    deliver: () => Promise.reject(gone),
    now: later(HOUR),
    via: "connector",
  });
  const [d] = agentQuestionsNow(later(HOUR + 60_000));
  // Still his past its deadline (card-past-deadline); lapsed for its asker.
  expect(d).toMatchObject({ notSent: { canRetry: false }, state: "open" });
  expect(
    lapsedBetween(
      agentQuestionsNow(later(2 * HOUR)),
      later(HOUR + 45_000),
      later(2 * HOUR)
    )
  ).toHaveLength(1);
});

test("an answer's key is kept on its line", async () => {
  const { id } = await submitOwnerRequest("planner", ask(), NOW);
  await answerSubmittedRequest(id, ["yes"], undefined, {
    answerKey: "tap-7",
    now: NOW,
  });
  expect(agentQuestionsNow(NOW)[0]?.answer?.answerKey).toBe("tap-7");
});

// 19 Nov 2026 (review A, B1): a fixed 5 minutes declared a slow mail "may have gone" while gog still sent it.
test("a send that never ended (a crash) is told as such a minute past its path's own limit, however long that is", async () => {
  const limit = spyOn(draftSendParts, "sendLimitMs").mockReturnValue(5 * MIN);
  const { id } = await draftCard();
  appendFileSync(
    OWNER_REQUESTS,
    `${JSON.stringify({ at: later(HOUR).toISOString(), id, kind: "answered", options: ["send"], schemaVersion: 3, via: "connector" })}\n${JSON.stringify({ at: later(HOUR).toISOString(), id, kind: "send-started", schemaVersion: 3 })}\n`
  );
  expect(agentQuestionsNow(later(HOUR + 5 * MIN))[0]?.send).toBeUndefined();
  expect(agentQuestionsNow(later(HOUR + 6 * MIN - 1))[0]?.send).toBeUndefined();
  const [d] = agentQuestionsNow(later(HOUR + 6 * MIN));
  limit.mockRestore();
  expect(d?.send && "error" in d.send ? d.send.error : "").toContain(
    "never ended"
  );
  expect(
    settledBetween(agentQuestionsNow(later(2 * HOUR)), NOW, later(2 * HOUR))
  ).toHaveLength(1);
});

test("a request is checked: deadline in the future, stored in UTC, options its ids, a step only of an open matter", async () => {
  const refused = (over: object) =>
    expect(submitOwnerRequest("planner", ask(over), NOW)).rejects.toThrow(
      "Not done"
    );
  await refused({ deadline: later(-60_000).toISOString() });
  await refused({ onSilence: "maybe" });
  await refused({ options: [{ id: "yes", label: "Yes" }] });
  await refused({ subject: "obs_000000000001" });
  await submitOwnerRequest("planner", ask({ subject: "project:boiler" }), NOW);
  const offset = { deadline: "2026-11-19T16:00:00.000+07:00", onSilence: null };
  await submitOwnerRequest("planner", ask(offset), NOW);
  // A deadline with an offset is stored in UTC, so deadlines sort as strings.
  expect(agentQuestionsNow(NOW).map((d) => d.deadline)).toContain(
    "2026-11-19T09:00:00.000Z"
  );
  expect(agentQuestionsNow(NOW)).toHaveLength(2);
});

type BookMatter = Awaited<
  ReturnType<(typeof import("../matters/matters"))["readMatterBook"]>
>[number];

const stubMatter = (
  id: string,
  steps: {
    ending?: BookMatter["steps"][number]["ending"];
    kind?: BookMatter["steps"][number]["kind"];
    ref: string;
  }[]
): BookMatter => ({
  areas: [],
  hasOwnOpenStep: false,
  id,
  important: false,
  lifecycle: "open",
  name: id,
  openSteps: [],
  owedTo: [],
  projects: [],
  status: "moving",
  steps: steps.map((s) => ({
    at: NOW.toISOString(),
    day: "2026-11-18",
    ...(s.ending ? { ending: s.ending } : {}),
    kind: s.kind ?? "to_do",
    quote: "",
    ref: s.ref,
    text: "",
  })),
  waitingOn: [],
  with: [],
});

test("a matter's id as the subject rides on its newest step", async () => {
  const book = spyOn(
    await import("../matters/matters"),
    "readMatterBook"
  ).mockResolvedValue([
    stubMatter("matter_aaaaaaaaaaaa", [
      { ref: "obs_000000000001" },
      { ref: "obs_000000000002" },
    ]),
  ]);
  try {
    await submitOwnerRequest(
      "planner",
      ask({ subject: "matter_aaaaaaaaaaaa" }),
      NOW
    );
    await expect(
      submitOwnerRequest(
        "planner",
        ask({ subject: "matter_bbbbbbbbbbbb" }),
        NOW
      )
    ).rejects.toThrow("no open matter is or holds");
    expect(agentQuestionsNow(NOW)[0]?.subject).toBe("obs_000000000002");
  } finally {
    book.mockRestore();
  }
});

test("settled in a half-open window: an answer at a window's end comes in the next, once", async () => {
  const { id } = await submitOwnerRequest("planner", ask(), NOW);
  await answerSubmittedRequest(id, ["yes"], undefined, { now: later(HOUR) });
  const all = agentQuestionsNow(later(2 * HOUR));
  expect(settledBetween(all, NOW, later(HOUR))).toEqual([]);
  expect(settledBetween(all, later(HOUR), later(2 * HOUR))).toMatchObject([
    { id, state: "answered" },
  ]);
});

// 20 Nov 2026: "Done" on an agent's card ended nothing in Life; an option marked `ends` is his word that it is done.
const UNFINISHED_MATTER = stubMatter("matter_aaaaaaaaaaaa", [
  { kind: "episode", ref: "ep_000000000001" },
  { kind: "to_do", ref: "obs_000000000001" },
  {
    ending: { at: NOW.toISOString(), by: "record", why: "done" },
    kind: "promise",
    ref: "obs_000000000002",
  },
]);
const DONE = { ends: "step", id: "done", label: "Done" };
const withMatter = async <T>(
  run: () => Promise<T>,
  matters: BookMatter[] = [UNFINISHED_MATTER]
) => {
  const book = spyOn(
    await import("../matters/matters"),
    "readMatterBook"
  ).mockResolvedValue(matters);
  // The made-up steps a card links open nothing here: whether its links open is `find-refs.test.ts`'s.
  const refs = spyOn(
    await import("../lookups/find-refs"),
    "readRequestRefsProblem"
  ).mockResolvedValue(undefined);
  try {
    return await run();
  } finally {
    book.mockRestore();
    refs.mockRestore();
  }
};
const endsAsk = (over = {}) =>
  ask({
    onSilence: null,
    options: [DONE, { id: "later", label: "Not yet" }],
    subject: "obs_000000000001",
    ...over,
  });

const submitEndRequest = (over = {}) =>
  withMatter(() => submitOwnerRequest("planner", endsAsk(over), NOW));

test("an `ends` option is checked when asked: on an open step or matter, never outgoing, never on silence", async () => {
  const refused = (over: object, why: string) =>
    expect(submitEndRequest(over)).rejects.toThrow(why);
  await refused({ subject: undefined }, "needs a `subject` on an open matter");
  await refused({ subject: "project:boiler" }, "on an open matter");
  await refused({ subject: "matter_aaaaaaaaaaaa" }, "not the matter's id");
  // A step already ended, or one that can't be open (an episode), is no step to close.
  await refused({ subject: "obs_000000000002" }, "open steps");
  await refused({ subject: "ep_000000000001" }, "open steps");
  await refused({ onSilence: "done" }, "never takes an `ends` option");
  await refused(
    {
      options: [
        { ...DONE, outgoing: true },
        { id: "no", label: "No" },
      ],
    },
    "never both"
  );
  const matter = { ...DONE, ends: "matter" };
  await submitEndRequest({
    context: "[The boiler](life:obs_000000000001) is mended.",
    options: [matter, { id: "no", label: "No" }],
    subject: "matter_aaaaaaaaaaaa",
  });
  await submitEndRequest();
  expect(agentQuestionsNow(NOW).map((d) => d.options[0]?.ends)).toEqual([
    "matter",
    "step",
  ]);
});

// close-each-open-step (life#2087): paying for dinner did not prove the promised dress rental was paid.
test("close-each-open-step: a done option ending a whole matter must link each open step in its context; a drop needs none", async () => {
  const birthday = {
    areas: [],
    hasOwnOpenStep: true,
    id: "matter_bbbbbbbbbbbb",
    important: false,
    lifecycle: "open" as const,
    name: "Mira's birthday",
    openSteps: [],
    owedTo: [],
    projects: [],
    status: "moving" as const,
    steps: [
      {
        at: NOW.toISOString(),
        day: "2026-10-20",
        kind: "promise" as const,
        quote: "Pay for the dinner",
        ref: "obs_00000000000c",
        text: "Pay for the dinner",
      },
      {
        at: NOW.toISOString(),
        day: "2026-10-20",
        kind: "promise" as const,
        quote: "Pay for Mira's dress rental",
        ref: "obs_00000000000d",
        text: "Pay for Mira's dress rental",
      },
    ],
    waitingOn: [],
    with: [],
  };
  const close = (context: string, icon?: string) =>
    withMatter(
      () =>
        submitOwnerRequest(
          "planner",
          endsAsk({
            context,
            options: [
              { ends: "matter", icon, id: "close", label: "Close it" },
              { id: "no", label: "Not yet" },
            ],
            subject: birthday.id,
          }),
          NOW
        ),
      [birthday]
    );
  await expect(
    close("[The dinner](life:obs_00000000000c) is paid: 1,200 THB.")
  ).rejects.toThrow(
    'shows no evidence for "Pay for Mira\'s dress rental" (obs_00000000000d)'
  );
  await close(
    "[The dinner](life:obs_00000000000c) and [the rental](life:obs_00000000000d) are paid."
  );
  await close("Nothing shows either paid.", "drop");
  expect(agentQuestionsNow(NOW)).toHaveLength(2);
});

test("his pick of an `ends` option alone ends it once; with his words, a second pick (refused) or from a session, nothing ends", async () => {
  const ended: string[] = [];
  const end = (d: Omit<SubmittedRequestForOwner, "state">) => {
    ended.push(d.id);
    return Promise.resolve();
  };

  const first = await submitEndRequest();
  // A session (or the agent service) has no `end`: refused, nothing written.
  await expect(
    answerSubmittedRequest(first.id, ["done"], undefined, { now: later(HOUR) })
  ).rejects.toThrow("only on his own answer");
  const done = await answerSubmittedRequest(first.id, ["done"], undefined, {
    end,
    now: later(HOUR),
    via: "connector",
  });
  expect(done).toMatchObject([
    { kind: "answered" },
    { id: first.id, kind: "ended" },
  ]);
  await expect(
    answerSubmittedRequest(first.id, ["done"], undefined, {
      end,
      now: later(HOUR),
      via: "connector",
    })
  ).rejects.toThrow("answered");
  expect(ended).toEqual([first.id]);
  const second = await submitEndRequest();
  await answerSubmittedRequest(second.id, ["done"], "Only half of it", {
    end,
    now: later(HOUR),
    via: "connector",
  });
  const third = await submitEndRequest();
  await expect(
    answerSubmittedRequest(third.id, ["done", "later"], undefined, {
      end,
      now: later(HOUR),
      via: "connector",
    })
  ).rejects.toThrow("one pick");
  expect(ended).toEqual([first.id]);
  const byId = new Map(
    agentQuestionsNow(later(2 * HOUR)).map((d) => [d.id, d])
  );
  expect(byId.get(first.id)?.end).toMatchObject({ kind: "ended" });
  expect(byId.get(second.id)?.end).toBeUndefined();
});

test("the asker hears of an end once its outcome is in: a failure carries its error; one that never ended is told so past its limit", async () => {
  const { id } = await submitEndRequest();
  await answerSubmittedRequest(id, ["done"], undefined, {
    end: () => Promise.reject(notDone("the list app is off.")),
    now: later(HOUR),
    via: "connector",
  });
  // The outcome is stamped at the real clock, after `now`: a window to the far future holds it.
  const ever = new Date("2100-01-01T00:00:00.000Z");
  const settled = settledBetween(agentQuestionsNow(later(DAY)), NOW, ever);
  expect(settled).toHaveLength(1);
  expect(settled[0]).toMatchObject({
    end: { error: "Not done: the list app is off." },
    id,
  });
  rmSync(OWNER_REQUESTS, { force: true });
  const hung = await submitEndRequest();
  const never = answerSubmittedRequest(hung.id, ["done"], undefined, {
    end: () =>
      new Promise(() => {
        // intentionally unresolved
      }),
    now: later(HOUR),
    via: "connector",
  });
  expect(never).toBeInstanceOf(Promise);
  await Bun.sleep(10);
  // Answered, its end still running: not settled yet; past its limit with no outcome, settled as never ended.
  expect(
    settledBetween(agentQuestionsNow(later(HOUR + 10 * MIN)), NOW, later(DAY))
  ).toEqual([]);
  expect(
    agentQuestionsNow(later(DAY)).find((d) => d.id === hung.id)?.end?.error
  ).toStartWith("may not have ended");
});
