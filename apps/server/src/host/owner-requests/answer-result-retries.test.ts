import type { Mock } from "bun:test";
import {
  afterAll,
  afterEach,
  beforeEach,
  expect,
  test as it,
  spyOn,
} from "bun:test";
import { rmSync } from "node:fs";

import { DAY } from "../../core/clock";
import { OWNER_ASKER } from "../../core/life-names";
import { mayHaveGone, notSent } from "../../core/refused";
import { cursorAt } from "../../memory/asks/draft";
import type { OpenRequestForOwner } from "../../memory/needs-owner/owner-request-model";
import * as ownerRequestModel from "../../memory/needs-owner/owner-request-model";
import { submitOwnerRequest } from "../../memory/needs-owner/submit-owner-request";
import { agentQuestionVersionOf } from "../../memory/needs-owner/submitted-request-summary";
import { readSubmittedRequestVersion } from "../../memory/needs-owner/submitted-request-version-reads";
import * as draftSend from "../../memory/owner-requests/draft-send";
import { typedRequestOf } from "../../memory/owner-requests/request-submission";
import { OWNER_REQUESTS } from "../../memory/owner-requests/submitted-request-events";
import { readAll } from "../../memory/owner-requests/submitted-request-state";
import { agentQuestionsNow } from "../../memory/owner-requests/submitted-requests";
import { CORRECTIONS } from "../../memory/store/memory-paths";
import { expectWire } from "../../test-data/connector/wire-fixture";
import { answerWithResult } from "./answer-result";
import { undoAnswer } from "./answer-undo";

// Made-up people, chats and ids throughout.

const draft = { channel: "whatsapp", text: "Can you come Friday?", to: "Kit" };
const readChat = () =>
  Promise.resolve({
    ...draft,
    chat: "155@s.whatsapp.net",
    to: "Kit Moreau (WA) (155@s.whatsapp.net)",
  });
const OPTIONS = [
  { id: "send", label: "Send it", outgoing: true as const },
  { id: "wait", label: "Wait" },
];
const card = (asker = "planner") =>
  submitOwnerRequest(
    asker,
    {
      context: "A made-up reason to ask.",
      deadline: new Date(Date.now() + 2 * DAY).toISOString(),
      draft: { ...draft, styleDigest: "none" },
      onSilence: "wait",
      options: OPTIONS,
      question: "Send Kit the message?",
      title: "Ask Kit",
    },
    undefined,
    readChat
  );

const VERSION = "0000000000000000";
const versionNow = async (ref: string) => {
  const stored = readAll().get(ref);
  return stored ? await readSubmittedRequestVersion(stored) : VERSION;
};
const versionKnown = (ref: string) => {
  const stored = readAll().get(ref);
  return stored ? agentQuestionVersionOf(stored) : VERSION;
};

const openQuestionOf = async (
  ref: string,
  deadline: string | null
): Promise<OpenRequestForOwner> => ({
  about: [],
  asker: "planner",
  at: null,
  cardVersion: await versionNow(ref),
  clips: [],
  confirm: [],
  context: null,
  deadline,
  draft: null,
  goal: null,
  group: "agent question",
  kind: "agent question",
  lifeLinks: [],
  likelyPeople: [],
  links: [],
  matter: null,
  notSent: null,
  onMatters: [],
  onSilence: null,
  isWaitingOnOwner: false,
  options: [],
  pushId: "",
  question: "Send Kit the message?",
  ref,
  ridesOn: { matterIds: [], matters: 0, observations: 0, pages: 0 },
  said: null,
  since: null,
  subject: null,
  title: "Ask Kit",
});

let listed: Mock<typeof ownerRequestModel.readSingleOpenRequestForOwner>;
let sends: Mock<typeof draftSend.sendDraft>;
beforeEach(() => {
  rmSync(OWNER_REQUESTS, { force: true });
  rmSync(CORRECTIONS, { force: true });
  listed = spyOn(
    ownerRequestModel,
    "readSingleOpenRequestForOwner"
  ).mockImplementation(async (ref) => {
    const found = agentQuestionsNow().find(
      (d) => d.state === "open" && d.id === ref
    );
    return found ? await openQuestionOf(found.id, found.deadline) : undefined;
  });
  sends = spyOn(draftSend, "sendDraft");
});
afterEach(() => {
  listed.mockRestore();
  sends.mockRestore();
});
afterAll(() => {
  rmSync(OWNER_REQUESTS, { force: true });
  rmSync(CORRECTIONS, { force: true });
});

const call = (
  ref: string,
  options: string[],
  answerKey?: string,
  extra = {}
) => {
  const steps: Record<string, unknown>[] = [];
  const result = answerWithResult(
    ref,
    {
      ...(options.length === 1 && options[0] === "later"
        ? {}
        : { cardVersion: versionKnown(ref) }),
      options,
      ...extra,
    },
    {
      reader: { clientId: "test", kind: "app" as const },
      ...(answerKey === undefined ? {} : { answerKey }),
      report: (s) => {
        steps.push(s);
      },
    }
  );
  return { result, steps };
};

it("a not-sent outcome reopens the card: the result says so and whether to try again; the same tap again returns it, a new tap sends once", async () => {
  sends.mockRejectedValueOnce(
    notSent("someone wrote in Kit Moreau since this draft was written")
  );
  const { id } = await card();
  const first = await call(id, ["send"], "tap-1").result;
  expectWire("answer_request_for_owner_not_sent", first, true);
  expect(first).toMatchObject({
    asker: { told: "not_told" },
    changed: { options: ["send"], state: "open" },
    send: {
      canRetry: true,
      state: "not_sent",
    },
  });
  expect(JSON.stringify(first.send)).toContain("someone wrote");
  // The tap again (a dropped stream): the stored result, no second send.
  const again = await call(id, ["send"], "tap-1").result;
  expect(again).toMatchObject({ send: { state: "not_sent" } });
  expect(sends).toHaveBeenCalledTimes(1);
  expect(agentQuestionsNow()[0]?.notSent).toBeDefined();
  // His new tap sends, with the attempt's instant as its baseline.
  sends.mockResolvedValueOnce(["$ev2"]);
  const second = await call(id, ["send"], "tap-2").result;
  expect(second).toMatchObject({ send: { eventId: "$ev2", state: "sent" } });
  expect(sends).toHaveBeenCalledTimes(2);
  expect(sends.mock.calls[1]?.[2]).toMatchObject({
    since: new Date(agentQuestionsNow()[0]?.notSent?.at ?? ""),
  });
  // And the same tap again after it sent: the stored sent, nothing more.
  const third = await call(id, ["send"], "tap-2").result;
  expect(third).toMatchObject({ send: { eventId: "$ev2", state: "sent" } });
  expect(sends).toHaveBeenCalledTimes(2);
});

it("an older not-sent tap replayed returns its own stored result and sends nothing; a different key and answer on an open call is refused", async () => {
  sends.mockRejectedValueOnce(notSent("someone wrote"));
  sends.mockRejectedValueOnce(notSent("someone wrote again"));
  const { id } = await card();
  await call(id, ["send"], "tap-a").result;
  await call(id, ["send"], "tap-b").result;
  expect(sends).toHaveBeenCalledTimes(2);
  const replay = await call(id, ["send"], "tap-a").result;
  expect(replay).toMatchObject({
    send: {
      state: "not_sent",
    },
  });
  expect(JSON.stringify(replay.send)).toContain("someone wrote");
  expect(sends).toHaveBeenCalledTimes(2);
  sends.mockImplementation(
    () =>
      new Promise((r) => {
        setTimeout(() => {
          r(["$e"]);
        }, 50);
      })
  );
  const first = call(id, ["send"], "x").result;
  await expect(call(id, ["wait"], "y").result).rejects.toThrow("Not done");
  await first;
  sends.mockReset();
});

it("a never-retryable not-sent says canRetry false; may have gone stays answered", async () => {
  sends.mockRejectedValueOnce(notSent("the file is gone", { canRetry: false }));
  const { id } = await card();
  expect((await call(id, ["send"], "a").result).send).toMatchObject({
    canRetry: false,
    state: "not_sent",
  });
  sends.mockRejectedValueOnce(mayHaveGone("no answer"));
  expect((await call(id, ["send"], "b").result).send).toMatchObject({
    canRetry: false,
    state: "may_have_gone",
  });
  // The same answer again is its first result; another answer finds no open check.
  expect((await call(id, ["send"], "c").result).send).toMatchObject({
    state: "may_have_gone",
  });
  await expect(call(id, ["wait"], "c").result).rejects.toThrow(
    "no longer open"
  );
  expect(sends).toHaveBeenCalledTimes(2);
});

it("two calls at once on one check: one answer, both get its result", async () => {
  sends.mockResolvedValue(["$ev3"]);
  const { id } = await card();
  const [a, b] = await Promise.all([
    call(id, ["send"]).result,
    call(id, ["send"]).result,
  ]);
  expect(a).toBe(b);
  expect(sends).toHaveBeenCalledTimes(1);
});

// 19 Nov 2026 (review A, B2): two keyless calls with different answers: the second was handed the first's result as its own.
it("two calls at once with different answers: the second is refused by the card as stored, keyed or not; only the first is written", async () => {
  sends.mockImplementation(
    () =>
      new Promise((r) => {
        setTimeout(() => {
          r(["$e"]);
        }, 50);
      })
  );
  const { id } = await card();
  const first = call(id, ["send"]).result;
  // Each runs in its own turn of owner-requests.lock: the second finds the card answered.
  await expect(call(id, ["wait"]).result).rejects.toThrow(
    /no longer open|is answered/
  );
  await expect(call(id, ["wait"], "same").result).rejects.toThrow(
    /no longer open|is answered/
  );
  expect((await first).changed).toMatchObject({ options: ["send"] });
  sends.mockReset();
});

// Plan 2026-12-18-unified-draft, rev 6 Q': his Send waits its turn behind another send into the chat; he undoes it and
// taps Send again, the same words on the same card version. The first send's turn comes and goes nowhere; the second
// is not handed the first's result, and goes once.
it("send-undo-send-while-queued: only the newer answer's send goes, once; a retry of it shares its result", async () => {
  const { id } = await card();
  const now = new Date();
  // His typed 👍 into the same chat, its send held: it holds the chat's one send turn and withdraws no card.
  const like = await submitOwnerRequest(
    OWNER_ASKER,
    typedRequestOf(
      {
        draft: {
          channel: "whatsapp",
          onMessage: "whatsapp:1",
          reaction: "👍",
          to: "Kit",
        },
        name: "Kit",
      },
      now
    ),
    now,
    // A reaction has no files to read.
    ({ files: _files, ...d }) =>
      Promise.resolve({
        ...d,
        chat: "155@s.whatsapp.net",
        to: "Kit Moreau (WA) (155@s.whatsapp.net)",
      }),
    { seenUpTo: cursorAt(now), typed: true }
  );
  const released = Promise.withResolvers<string[]>();
  const handed: string[] = [];
  sends.mockImplementation((d) => {
    handed.push(d.reaction ?? d.text ?? "");
    return d.reaction === undefined
      ? Promise.resolve([`$e${handed.length}`])
      : released.promise;
  });
  const ahead = call(like.id, ["send"]).result;
  await until(() => handed.includes("👍"));
  const a = call(id, ["send"], "tap-a");
  await until(() => a.steps.some((s) => s.step === "queued"));
  await undoAnswer(id);
  const b = call(id, ["send"], "tap-b");
  await until(() => b.steps.some((s) => s.step === "queued"));
  // The same tap again while B waits: it shares B's result, nothing more is written or sent.
  const bAgain = call(id, ["send"], "tap-b");
  released.resolve(["$like"]);
  await ahead;
  await expect(a.result).rejects.toThrow("changed since you saw it");
  const [bResult, bAgainResult] = await Promise.all([b.result, bAgain.result]);
  expect(bResult.send).toMatchObject({ state: "sent" });
  expect(bAgainResult).toBe(bResult);
  expect(handed.filter((t) => t === draft.text)).toEqual([draft.text]);
  sends.mockReset();
});

/** Waits a tick at a time until `isDone` (bounded: a test's own timeout ends it). */
const until = async (isDone: () => boolean) => {
  while (!isDone()) {
    await Bun.sleep(1);
  }
};
