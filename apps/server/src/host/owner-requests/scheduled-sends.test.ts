import { afterAll, beforeEach, expect, spyOn, test } from "bun:test";
import { mkdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import type { Push } from "@life/push-relay/push";
import { McpServer } from "@modelcontextprotocol/server";

import * as clockMod from "../../core/clock";
import { DAY, HOUR, MIN } from "../../core/clock";
import { writeJson } from "../../core/files";
import { sha256Hex } from "../../core/hash";
import { appendJsonl } from "../../core/jsonl";
import { OWNER_ASKER } from "../../core/life-names";
import { pushIdOf } from "../../core/push-id";
import { notSent } from "../../core/refused";
import { isChatCheckedOf } from "../../memory/asks/draft";
import { ASK_FILES_DIR, askFilePathOf } from "../../memory/asks/review-files";
import type { StoredReviewFile } from "../../memory/asks/review-files";
import { recordCorrection } from "../../memory/corrections/record-corrections";
import { appendOwnerInstruction } from "../../memory/matters/apply-instruction";
import { INSTRUCTIONS } from "../../memory/matters/instructions";
import { answerSubmittedRequest } from "../../memory/needs-owner/answer-submitted-request";
import { withdrawDraftsAnsweredInChat } from "../../memory/needs-owner/answered-himself";
import { editDraftByHand } from "../../memory/needs-owner/hand-edit";
import { submitOwnerRequest } from "../../memory/needs-owner/submit-owner-request";
import { agentQuestionCheckOf } from "../../memory/needs-owner/submitted-request-summary";
import * as draftSend from "../../memory/owner-requests/draft-send";
import {
  draftVisibilityOf,
  isShownTo,
} from "../../memory/owner-requests/draft-visibility";
import { MISSED_SCHEDULED_SEND } from "../../memory/owner-requests/owner-request-delivery";
import {
  cardVersionOf,
  OwnerAnswerInput,
} from "../../memory/owner-requests/owner-request-version";
import {
  OWNER_REQUESTS,
  OWNER_REQUESTS_VERSION,
  SubmittedRequestEvent,
} from "../../memory/owner-requests/submitted-request-events";
import {
  isSettledOf,
  readAll,
  sendAtAheadOf,
} from "../../memory/owner-requests/submitted-request-state";
import { lapsedAtOf } from "../../memory/owner-requests/submitted-request-windows";
import {
  agentQuestionsNow,
  readOpenSubmittedRequests,
  readSubmittedRequestById,
} from "../../memory/owner-requests/submitted-requests";
import { readPeople } from "../../memory/people/read-people";
import { CORRECTIONS } from "../../memory/store/memory-paths";
import { storedCardVersionNow } from "../../test-data/card-version";
import { lifeServerOf } from "../http/mcp-tool";
import { OWNER_REQUEST_AND_CONVERSATION_TOOLS } from "../http/tools/owner-request-tools";
import { agentPageOf } from "../life-thread/agent-page";
import { itemStateOf } from "../life-thread/life-thread";
import { replyOf } from "../life-thread/reply-about";
import * as openRequests from "../open-requests/open-requests";
import {
  answerWithResult,
  editDraftWithVersion,
  unscheduleWithResult,
} from "./answer-result";
import { DRAFT_FILES_DIR, sweepDraftFiles } from "./draft-files";
import { SEEN } from "./owner-request-push";
import {
  fireDueScheduledSends,
  pushFailedScheduledSend,
  sendScheduledCard,
} from "./scheduled-sends";
import { sendCardOnHisAsk } from "./send-on-his-ask";

// Synthetic tests for scheduled sends (plan/2026-12-31-scheduled-sends.md, milestone D02).
// Made-up people, chats and ids throughout; never touches live data or sends a real message.

const ANA = "person:ana_valdez";
const BASE_NOW = new Date("2026-12-31T10:00:00.000Z");
const SEND_AT = new Date(BASE_NOW.getTime() + 12 * HOUR).toISOString();
const DEADLINE = new Date(BASE_NOW.getTime() + 24 * HOUR).toISOString();

const baseDraft = {
  channel: "whatsapp",
  text: "Happy birthday Ana!",
  to: "Ana",
};

const readChat = () =>
  Promise.resolve({
    ...baseDraft,
    chat: "5550100@s.whatsapp.net",
    to: "Ana Valdez (WA) (5550100@s.whatsapp.net)",
  });

const peopleOf =
  (who: string | null = ANA, isGuess = false) =>
  () =>
    Promise.resolve({ isGuess: () => isGuess, resolve: () => who });

const ownerAppCall = {
  isHisPhone: true as const,
  reader: { clientId: "phone", kind: "app" as const },
  report: () => undefined,
};

const submitScheduledDraft = (
  overrides: Record<string, unknown> = {},
  opts: {
    asker?: string;
    held?: Parameters<typeof submitOwnerRequest>[4];
    now?: Date;
  } = {}
) =>
  submitOwnerRequest(
    opts.asker ?? OWNER_ASKER,
    {
      context: "He asked to wish Ana happy birthday tomorrow.",
      deadline: DEADLINE,
      draft: baseDraft,
      onSilence: "drop",
      options: [
        { id: "send", label: "Send", outgoing: true as const },
        { id: "drop", label: "Don't send" },
      ],
      question: "Schedule this message to Ana?",
      sendAt: SEND_AT,
      title: "Happy birthday Ana",
      ...overrides,
    },
    opts.now ?? BASE_NOW,
    async () => ({
      ...(await readChat()),
      ...(typeof overrides.draft === "object" && overrides.draft !== null
        ? overrides.draft
        : {}),
    }),
    opts.held
  );

const sends = spyOn(draftSend, "sendDraft");
const readOpen = openRequests.readOpenRequestForOwner;
const openSpy = spyOn(
  openRequests,
  "readOpenRequestForOwner"
).mockImplementation(async (ref) => ({
  ...(await readOpen(ref)),
  cardVersion: storedCardVersionNow(ref),
}));

let fakeNow = BASE_NOW;
const clockSpy = spyOn(clockMod, "clock").mockImplementation(() => fakeNow);

beforeEach(() => {
  fakeNow = BASE_NOW;
  rmSync(OWNER_REQUESTS, { force: true });
  rmSync(INSTRUCTIONS, { force: true });
  rmSync(CORRECTIONS, { force: true });
  rmSync(SEEN, { force: true });
  sends.mockClear();
  sends.mockImplementation(() => Promise.resolve(["$ev_sched_1"]));
});

afterAll(() => {
  clockSpy.mockRestore();
  openSpy.mockRestore();
  sends.mockRestore();
  rmSync(OWNER_REQUESTS, { force: true });
  rmSync(INSTRUCTIONS, { force: true });
  rmSync(CORRECTIONS, { force: true });
  rmSync(SEEN, { force: true });
});

test("sendAt refusals: past, beyond 365 days, without draft, with replacesMessage, with reviewFiles, and cc under sendNow", async () => {
  await expect(
    submitScheduledDraft({
      sendAt: new Date(BASE_NOW.getTime() - MIN).toISOString(),
    })
  ).rejects.toThrow(/in the future/i);

  await expect(
    submitScheduledDraft({
      sendAt: new Date(BASE_NOW.getTime() + 366 * DAY).toISOString(),
    })
  ).rejects.toThrow(/365 days/i);

  await expect(
    submitOwnerRequest(
      OWNER_ASKER,
      {
        context: "No draft here.",
        deadline: DEADLINE,
        onSilence: "no",
        options: [
          { id: "yes", label: "Yes" },
          { id: "no", label: "No" },
        ],
        question: "Proceed?",
        sendAt: SEND_AT,
        title: "No draft",
      },
      BASE_NOW
    )
  ).rejects.toThrow(/only with a `draft`/i);

  await expect(
    submitScheduledDraft({
      draft: { ...baseDraft, replacesMessage: "msg_123" },
    })
  ).rejects.toThrow(/replacesMessage/i);

  const reviewBytes = Buffer.from("proof");
  const reviewHash = sha256Hex(reviewBytes);
  mkdirSync(ASK_FILES_DIR, { recursive: true });
  const reviewPath = askFilePathOf(`file_${reviewHash}`);
  writeFileSync(reviewPath, reviewBytes);
  const reviewFile: StoredReviewFile = {
    id: `file_${reviewHash}`,
    mime: "application/pdf",
    name: "proof.pdf",
    sha256: reviewHash,
    size: reviewBytes.length,
  };
  await expect(
    submitScheduledDraft(
      {
        reviewFiles: [{ path: reviewPath }],
      },
      {
        held: {
          resolveReviewFiles: () => Promise.resolve([reviewFile]),
        },
      }
    )
  ).rejects.toThrow(/reviewFiles/i);
  rmSync(reviewPath, { force: true });

  const mailWithCc = await submitOwnerRequest(
    OWNER_ASKER,
    {
      context: "Mail with cc.",
      deadline: DEADLINE,
      draft: {
        cc: "sam@example.invalid",
        channel: "mail",
        from: "me@example.invalid",
        subject: "Hello",
        text: "Hi Ana",
        to: "ana@example.invalid",
      },
      onSilence: "drop",
      options: [
        { id: "send", label: "Send", outgoing: true as const },
        { id: "drop", label: "Don't send" },
      ],
      question: "Send this mail?",
      sendAt: SEND_AT,
      title: "Mail Ana",
    },
    BASE_NOW,
    () =>
      Promise.resolve({
        cc: "sam@example.invalid",
        channel: "mail",
        from: "me@example.invalid",
        subject: "Hello",
        text: "Hi Ana",
        to: "ana@example.invalid",
      }),
    { silent: true }
  );
  const held = await sendCardOnHisAsk(mailWithCc, ownerAppCall, peopleOf());
  expect(held).toEqual({
    answered: false,
    why: "a mail to several people waits for his Send.",
  });
  expect(readSubmittedRequestById(mailWithCc.id, BASE_NOW)?.state).toBe("open");
});

test("cardVersionOf is unchanged when sendAt is absent and changes when sendAt is set", () => {
  const base = {
    about: [],
    draft: null,
    goal: null,
    group: "agent question" as const,
    options: [
      { id: "send", label: "Send", outgoing: true as const, takes: null },
    ],
    ref: "dec_000000000001",
    subject: null,
  };
  expect(cardVersionOf(base)).toBe(
    cardVersionOf({ ...base, sendAt: undefined })
  );
  expect(cardVersionOf(base)).toBe(cardVersionOf({ ...base, sendAt: null }));
  expect(cardVersionOf({ ...base, sendAt: SEND_AT })).not.toBe(
    cardVersionOf(base)
  );
});

test("scheduled state: leaves open list, badge, contest, push and lapse, stays identical after refold, and does not preempt at scheduling", async () => {
  const asked = await submitScheduledDraft();
  const openCard = readSubmittedRequestById(asked.id, BASE_NOW);
  expect(openCard?.state).toBe("open");
  if (!openCard) {
    throw new Error("expected openCard");
  }
  expect(agentQuestionCheckOf(openCard, { statuses: {} }).sendAt).toBe(SEND_AT);

  const res = await answerWithResult(
    asked.id,
    { cardVersion: storedCardVersionNow(asked.id), options: ["send"] },
    { ...ownerAppCall, answerKey: "tap_schedule_1" },
    "connector"
  );
  expect(res).toMatchObject({
    ref: asked.id,
    scheduledFor: SEND_AT,
    send: null,
  });
  expect(sends).toHaveBeenCalledTimes(0);

  // Another asker's card into the same chat does NOT contest a scheduled card (scheduled is in no contest).
  const other = await submitOwnerRequest(
    "paired_agent",
    {
      context: "Another draft in the same chat.",
      deadline: DEADLINE,
      draft: { ...baseDraft, text: "Another draft" },
      onSilence: "drop",
      options: [
        { id: "send", label: "Send", outgoing: true as const },
        { id: "drop", label: "Don't send" },
      ],
      question: "Send another draft?",
      title: "Another draft",
    },
    BASE_NOW,
    async () => ({ ...(await readChat()), text: "Another draft" })
  );
  expect(readSubmittedRequestById(other.id, BASE_NOW)?.state).toBe("open");

  const sched = readSubmittedRequestById(asked.id, BASE_NOW);
  if (!sched) {
    throw new Error("expected sched");
  }
  expect(sched.state).toBe("scheduled");
  expect(sched.answer).toBeUndefined();
  expect(isSettledOf(sched)).toBe(false);
  expect(
    readOpenSubmittedRequests(BASE_NOW).some((c) => c.id === asked.id)
  ).toBe(false);
  expect(lapsedAtOf(sched)).toBeUndefined();

  // Visibility matrix matches DRAFT_READERS.
  const vis = draftVisibilityOf(sched, { deleted: new Set(), now: BASE_NOW });
  expect(isShownTo("openRequests", vis)).toBe(false);
  expect(isShownTo("push", vis)).toBe(false);
  expect(isShownTo("firstMessage", vis)).toBe(false);
  expect(isShownTo("matterRow", vis)).toBe(false);
  expect(isShownTo("chatPage", vis)).toBe(true);
  expect(isShownTo("readMatter", vis)).toBe(true);
  expect(isShownTo("lifeThread", vis)).toBe(true);

  // Thread item state, reply-about, and agentPageOf.
  expect(
    itemStateOf({ isOpen: true, requestForOwner: sched, running: false })
  ).toBe("scheduled");
  const replied = replyOf(
    {
      screen: JSON.stringify({ open: asked.id, title: "Happy birthday Ana" }),
      words: "Change it to 10am",
    },
    {
      gone: new Set(),
      requests: new Map([[asked.id, sched]]),
      visibility: undefined,
    }
  );
  expect(replied.about?.line).toBe("Scheduled");
  const paged = agentPageOf(
    {
      earlier: BASE_NOW.toISOString(),
      items: [
        {
          at: BASE_NOW.toISOString(),
          isOpen: true,
          kind: "ask",
          ref: asked.id,
          state: "scheduled",
        },
      ],
    },
    10
  );
  expect(paged.openRequestsLeftOut).toBeUndefined();

  // Full open-card projection for scheduled card carries scheduledFor, cardVersion, draft, options.
  const projected = await openRequests.scheduledCardProjectionOf(
    sched,
    await readPeople(),
    { statuses: {} }
  );
  expect(projected.scheduledFor).toBe(SEND_AT);
  expect(projected.sendAt).toBeUndefined();
  expect(projected.cardVersion).toBe(storedCardVersionNow(asked.id));
  expect(projected.options.some((o) => o.outgoing === true)).toBe(true);

  // Refold gives identical state.
  const refolded = agentQuestionsNow(BASE_NOW).find((c) => c.id === asked.id);
  expect(refolded?.state).toBe("scheduled");
  expect(refolded?.schedule?.sendAt).toBe(SEND_AT);
});

test("fires once across two ticks, concurrent fires, and a crash after answered", async () => {
  const asked = await submitScheduledDraft();
  await answerWithResult(
    asked.id,
    { cardVersion: storedCardVersionNow(asked.id), options: ["send"] },
    ownerAppCall,
    "connector"
  );

  // Before sendAt: nothing fires.
  await sendScheduledCard(asked.id, { now: BASE_NOW });
  expect(sends).toHaveBeenCalledTimes(0);

  // At sendAt: two concurrent fires + two tick scans only send once.
  const dueNow = new Date(Date.parse(SEND_AT) + 5 * MIN);
  fakeNow = dueNow;
  const pushes: Push[] = [];
  const notify = (p: Push) => {
    pushes.push(p);
    return Promise.resolve(true);
  };
  await Promise.all([
    sendScheduledCard(asked.id, { notify, now: dueNow }),
    sendScheduledCard(asked.id, { notify, now: dueNow }),
  ]);
  fireDueScheduledSends(dueNow);
  fireDueScheduledSends(dueNow);
  await Bun.sleep(20);

  expect(sends).toHaveBeenCalledTimes(1);
  // Success is silent: no push.
  expect(pushes).toHaveLength(0);
  expect(readSubmittedRequestById(asked.id, dueNow)?.state).toBe("answered");

  // Crash after answered (already answered): calling sendScheduledCard again is a no-op.
  await sendScheduledCard(asked.id, { notify, now: dueNow });
  expect(sends).toHaveBeenCalledTimes(1);
});

test("stops: someone wrote before firing (always chat-checked from approval, even if hand-edited) and ask-before-send added after scheduling", async () => {
  // 1. Hand-edited scheduled card is still chat-checked at firing.
  const asked1 = await submitScheduledDraft();
  await answerWithResult(
    asked1.id,
    { cardVersion: storedCardVersionNow(asked1.id), options: ["send"] },
    ownerAppCall,
    "connector"
  );
  const editAt = new Date(BASE_NOW.getTime() + 10 * MIN);
  fakeNow = editAt;
  await editDraftByHand(
    asked1.id,
    { bubbles: [{ i: 0, text: "Happy birthday Ana! See you soon" }] },
    editAt
  );
  expect(readSubmittedRequestById(asked1.id, editAt)?.state).toBe("scheduled");

  const dueNow = new Date(Date.parse(SEND_AT) + 5 * MIN);
  fakeNow = dueNow;
  expect(
    isChatCheckedOf(
      { bubblesByOwner: [0], draft: {} },
      { isScheduled: true, isTyped: false, sentFrom: "phone" }
    )
  ).toBe(true);

  sends.mockImplementationOnce((_draft, _id, opts) => {
    expect(opts.isChatChecked).toBe(true);
    expect(opts.since.at).toBe(editAt.toISOString());
    return Promise.reject(
      Object.assign(notSent("someone wrote since"), {
        wrote: {
          at: new Date(editAt.getTime() + MIN).toISOString(),
          by: "Ana",
          id: "m_ana_1",
          sameSecond: ["m_ana_1"],
          text: "Thanks!",
        },
      })
    );
  });
  const pushes1: Push[] = [];
  await sendScheduledCard(asked1.id, {
    notify: (p) => {
      pushes1.push(p);
      return Promise.resolve(true);
    },
    now: dueNow,
  });
  const after1 = readSubmittedRequestById(asked1.id, dueNow);
  expect(after1?.state).toBe("open");
  expect(after1?.notSent?.error).toContain("someone wrote since");
  // Hand-edited card still pushes once with opaque pushId only.
  expect(pushes1).toEqual([
    {
      kind: "requestForOwner.new",
      level: "active",
      pushId: pushIdOf(asked1.id),
    },
  ]);

  // 2. ask-before-send added after scheduling via "ask" (silent card) stops it and pushes once.
  fakeNow = BASE_NOW;
  const asked2 = await submitScheduledDraft(
    {},
    { held: { mainSession: { cards: new Map() }, silent: true } }
  );
  const schedRes = await sendCardOnHisAsk(asked2, ownerAppCall, peopleOf());
  expect(schedRes.answered).toBe(true);
  expect(readSubmittedRequestById(asked2.id, BASE_NOW)?.state).toBe(
    "scheduled"
  );

  // Add ask-before-send after scheduling.
  appendOwnerInstruction({
    about: ANA,
    effect: "ask-before-send",
    said: "always ask before sending to Ana",
    scope: ANA,
    text: "always ask before sending to Ana",
  });
  fakeNow = dueNow;
  const pushes2: Push[] = [];
  await sendScheduledCard(asked2.id, {
    notify: (p) => {
      pushes2.push(p);
      return Promise.resolve(true);
    },
    now: dueNow,
    readPeopleNow: peopleOf(),
  });
  const after2 = readSubmittedRequestById(asked2.id, dueNow);
  expect(after2?.state).toBe("open");
  expect(after2?.notSent?.error).toContain("Always ask before sending");
  expect(pushes2).toEqual([
    {
      kind: "requestForOwner.new",
      level: "active",
      pushId: pushIdOf(asked2.id),
    },
  ]);
  // Calling pushFailedScheduledSend again for the same failure does not push twice.
  const pushedAgain = await pushFailedScheduledSend(asked2.id, dueNow, (p) => {
    pushes2.push(p);
    return Promise.resolve(true);
  });
  expect(pushedAgain).toBe("not_owed");
  expect(pushes2).toHaveLength(1);
});

test("slept past 2 h appends one durable send-failed line and pushes once even if previously pushed", async () => {
  const asked = await submitScheduledDraft();
  // Simulate card already pushed before approval.
  writeJson(SEEN, {
    open: [pushIdOf(asked.id)],
    seen: { [pushIdOf(asked.id)]: "2026-12-31" },
  });
  await answerWithResult(
    asked.id,
    { cardVersion: storedCardVersionNow(asked.id), options: ["send"] },
    ownerAppCall,
    "connector"
  );

  const lateNow = new Date(Date.parse(SEND_AT) + 2 * HOUR + MIN);
  fakeNow = lateNow;
  const pushes: Push[] = [];
  const notify = (p: Push) => {
    pushes.push(p);
    return Promise.resolve(true);
  };
  await sendScheduledCard(asked.id, { notify, now: lateNow });
  await sendScheduledCard(asked.id, { notify, now: lateNow });

  expect(sends).toHaveBeenCalledTimes(0);
  const after = readSubmittedRequestById(asked.id, lateNow);
  expect(after?.state).toBe("open");
  expect(after?.notSent?.error).toBe(MISSED_SCHEDULED_SEND);
  expect(pushes).toEqual([
    {
      kind: "requestForOwner.new",
      level: "active",
      pushId: pushIdOf(asked.id),
    },
  ]);
});

const scheduleOne = async () => {
  const asked = await submitScheduledDraft();
  const cardVersion = storedCardVersionNow(asked.id);
  await answerWithResult(
    asked.id,
    { cardVersion, options: ["send"] },
    ownerAppCall,
    "connector"
  );
  return { cardVersion, id: asked.id };
};

test("a crash mid-fire, or a restart before the failure push was accepted: the next tick still tells him, once; a failed Send now tells no one", async () => {
  const pushes: Push[] = [];
  const tick = async (now: Date) => {
    fakeNow = now;
    fireDueScheduledSends(now, (p) => {
      pushes.push(p);
      return Promise.resolve(true);
    });
    await Bun.sleep(20);
  };
  const { id } = await scheduleOne();
  // The process died right after `answered`: nothing in memory says it was ever scheduled.
  const line = readAll().get(id)?.schedule;
  appendJsonl(OWNER_REQUESTS, SubmittedRequestEvent, [
    {
      at: new Date(Date.parse(SEND_AT) + 1000).toISOString(),
      draftVersion: line?.draftVersion,
      id,
      kind: "answered",
      options: ["send"],
      schemaVersion: OWNER_REQUESTS_VERSION,
      via: "connector",
    },
  ]);
  const later = new Date(Date.parse(SEND_AT) + HOUR);
  await tick(later);
  await tick(new Date(later.getTime() + 2 * MIN));
  expect(pushes.map((p) => "pushId" in p && p.pushId)).toEqual([pushIdOf(id)]);

  rmSync(OWNER_REQUESTS, { force: true });
  fakeNow = BASE_NOW;
  const now = await scheduleOne();
  sends.mockImplementationOnce(() =>
    Promise.reject(notSent("the bridge is down"))
  );
  await answerWithResult(
    now.id,
    { cardVersion: now.cardVersion, options: ["send"], sendAtOnce: true },
    ownerAppCall,
    "connector"
  );
  await tick(new Date(BASE_NOW.getTime() + MIN));
  expect(pushes).toHaveLength(1);
});

test("a failure push not accepted stays owed until one is, then never again", async () => {
  const { id } = await scheduleOne();
  const dueNow = new Date(Date.parse(SEND_AT) + MIN);
  fakeNow = dueNow;
  sends.mockImplementationOnce(() =>
    Promise.reject(notSent("the bridge is down"))
  );
  await sendScheduledCard(id, {
    notify: () => Promise.resolve(false),
    now: dueNow,
  });
  expect(readSubmittedRequestById(id, dueNow)?.notSent?.error).toBe(
    "not sent: the bridge is down"
  );
  const pushWith = (accepted: boolean) =>
    pushFailedScheduledSend(id, dueNow, () => Promise.resolve(accepted));
  expect(await pushWith(false)).toBe("not_accepted");
  expect(await pushWith(true)).toBe("pushed");
  expect(await pushWith(true)).toBe("not_owed");
});

test("a Send now that did not go sends on Try again, never schedules again", async () => {
  const { cardVersion, id } = await scheduleOne();
  sends.mockImplementationOnce(() =>
    Promise.reject(notSent("the bridge is down"))
  );
  await answerWithResult(
    id,
    { cardVersion, options: ["send"], sendAtOnce: true },
    { ...ownerAppCall, answerKey: "now" },
    "connector"
  );
  const failed = readSubmittedRequestById(id, BASE_NOW);
  expect(failed?.state).toBe("open");
  expect(failed && sendAtAheadOf(failed, BASE_NOW)).toBeUndefined();
  const again = await answerWithResult(
    id,
    { cardVersion: storedCardVersionNow(id), options: ["send"] },
    { ...ownerAppCall, answerKey: "again" },
    "connector"
  );
  expect(again.send).toMatchObject({ state: "sent" });
  expect(sends).toHaveBeenCalledTimes(2);
});

test("Cancel (unschedule), Send now (sendAtOnce), repeat-tap separation, and hand edit racing the fire", async () => {
  // 1. Schedule, repeat scheduling tap, then sendAtOnce must NOT return remembered schedule result.
  const asked1 = await submitScheduledDraft();
  const ver1 = storedCardVersionNow(asked1.id);
  const firstTap = await answerWithResult(
    asked1.id,
    { cardVersion: ver1, options: ["send"] },
    { ...ownerAppCall, answerKey: "tap_1" },
    "connector"
  );
  expect(firstTap.scheduledFor).toBe(SEND_AT);
  const repeatTap = await answerWithResult(
    asked1.id,
    { cardVersion: ver1, options: ["send"] },
    { ...ownerAppCall, answerKey: "tap_1" },
    "connector"
  );
  expect(repeatTap.scheduledFor).toBe(SEND_AT);
  expect(sends).toHaveBeenCalledTimes(0);

  const sendNowRes = await answerWithResult(
    asked1.id,
    { cardVersion: ver1, options: ["send"], sendAtOnce: true },
    { ...ownerAppCall, answerKey: "tap_2" },
    "connector"
  );
  expect(sends).toHaveBeenCalledTimes(1);
  expect(sendNowRes.send).toMatchObject({ state: "sent" });

  // 2. Unschedule reopens card; a fire arriving after unschedule does nothing.
  const asked2 = await submitScheduledDraft();
  await answerWithResult(
    asked2.id,
    { cardVersion: storedCardVersionNow(asked2.id), options: ["send"] },
    ownerAppCall,
    "connector"
  );
  const unsched = await unscheduleWithResult(asked2.id);
  expect(unsched.changed).toMatchObject({ state: "open" });
  expect(readSubmittedRequestById(asked2.id, BASE_NOW)?.state).toBe("open");
  const dueNow = new Date(Date.parse(SEND_AT) + 5 * MIN);
  await sendScheduledCard(asked2.id, { now: dueNow });
  expect(sends).toHaveBeenCalledTimes(1);

  // 3. Hand edit via editDraftWithVersion keeps scheduled state and rebinds draftVersion.
  const asked3 = await submitScheduledDraft(
    {},
    { held: { mainSession: { cards: new Map() } } }
  );
  await answerWithResult(
    asked3.id,
    { cardVersion: storedCardVersionNow(asked3.id), options: ["send"] },
    ownerAppCall,
    "connector"
  );
  const edited = await editDraftWithVersion(
    asked3.id,
    { bubbles: [{ i: 0, text: "Happy birthday Ana! 🎉" }] },
    storedCardVersionNow(asked3.id)
  );
  expect(edited.changed).toEqual({ state: "scheduled" });
  const afterEdit = readSubmittedRequestById(asked3.id, BASE_NOW);
  expect(afterEdit?.state).toBe("scheduled");
  expect(afterEdit?.draft?.text).toBe("Happy birthday Ana! 🎉");

  // Racing fire and edit: fire sends once, edit after answered is refused.
  fakeNow = dueNow;
  await sendScheduledCard(asked3.id, { now: dueNow });
  expect(sends).toHaveBeenCalledTimes(2);
  await expect(
    editDraftWithVersion(
      asked3.id,
      { bubbles: [{ i: 0, text: "Too late edit" }] },
      String(edited.cardVersion)
    )
  ).rejects.toThrow();
});

test("main session revises and withdraw replace/cancel scheduled card; unrelated chat message leaves it scheduled; draft files kept past 7 days; deleted card never fires", async () => {
  // 1. Main session revises its own scheduled card.
  const cards = new Map<string, string>();
  const asked1 = await submitScheduledDraft(
    {},
    { held: { mainSession: { cards } } }
  );
  await answerWithResult(
    asked1.id,
    { cardVersion: storedCardVersionNow(asked1.id), options: ["send"] },
    ownerAppCall,
    "connector"
  );
  const revised = await submitScheduledDraft(
    {
      draft: { ...baseDraft, text: "Happy birthday Ana, updated!" },
      revises: asked1.id,
    },
    { held: { mainSession: { cards } } }
  );
  expect(readSubmittedRequestById(asked1.id, BASE_NOW)?.state).toBe(
    "withdrawn"
  );
  expect(readSubmittedRequestById(revised.id, BASE_NOW)?.state).toBe("open");

  // 2. Main session withdraws a scheduled card.
  await answerWithResult(
    revised.id,
    { cardVersion: storedCardVersionNow(revised.id), options: ["send"] },
    ownerAppCall,
    "connector"
  );
  await submitOwnerRequest(
    OWNER_ASKER,
    { why: "owner changed mind", withdraw: revised.id },
    BASE_NOW
  );
  expect(readSubmittedRequestById(revised.id, BASE_NOW)?.state).toBe(
    "withdrawn"
  );

  // 3. Owner's own unrelated message in the chat leaves a scheduled card scheduled.
  const asked3 = await submitScheduledDraft();
  await answerWithResult(
    asked3.id,
    { cardVersion: storedCardVersionNow(asked3.id), options: ["send"] },
    ownerAppCall,
    "connector"
  );
  const withdrawnByChat = await withdrawDraftsAnsweredInChat(
    new Date(BASE_NOW.getTime() + HOUR),
    () => [
      [
        {
          at: new Date(BASE_NOW.getTime() + 5 * MIN).toISOString(),
          chat: "5550100@s.whatsapp.net",
          fromMe: true,
          id: "m_own_1",
          sender: "me",
          source: "whatsapp",
          text: "On my way",
        },
      ],
    ],
    () => []
  );
  expect(withdrawnByChat).not.toContain(asked3.id);
  expect(readSubmittedRequestById(asked3.id, BASE_NOW)?.state).toBe(
    "scheduled"
  );

  // 4. Draft files of a scheduled card are kept past 7 days.
  const fileDir = join(DRAFT_FILES_DIR, "sched_test_hash");
  mkdirSync(fileDir, { recursive: true });
  const filePath = join(fileDir, "card.txt");
  writeFileSync(filePath, "hello");
  const tenDaysAgo = new Date(BASE_NOW.getTime() - 10 * DAY);
  utimesSync(filePath, tenDaysAgo, tenDaysAgo);
  const sched3 = readSubmittedRequestById(asked3.id, BASE_NOW);
  if (!sched3?.draft) {
    throw new Error("expected sched3 with draft");
  }
  const { draft: drafted } = sched3;
  const removed = sweepDraftFiles(() => [
    {
      ...sched3,
      draft: {
        ...drafted,
        files: [
          {
            mime: "text/plain",
            name: "card.txt",
            path: filePath,
            sha256: "0".repeat(64),
            size: 5,
          },
        ],
      },
    },
  ]);
  expect(removed).toBe(0);
  rmSync(fileDir, { force: true, recursive: true });

  // 5. Deleted card never fires.
  await recordCorrection({
    kind: "deleted",
    refs: [asked3.id],
    said: "delete this scheduled card",
    withSources: false,
  });
  const dueNow = new Date(Date.parse(SEND_AT) + 5 * MIN);
  await sendScheduledCard(asked3.id, { now: dueNow });
  expect(sends).toHaveBeenCalledTimes(0);
});

test("sendAtOnce and unschedule are refused for paired agent, main session, worker, non-owner-app client, and CLI", async () => {
  const answerTool = OWNER_REQUEST_AND_CONVERSATION_TOOLS.find(
    (t) => t.name === "answer_request_for_owner"
  );
  if (!answerTool) {
    throw new Error("expected answer_request_for_owner tool");
  }
  expect(answerTool.isHisOnly).toBe(true);
  expect(answerTool.surfaces).toEqual(["connector"]);

  const asked = await submitScheduledDraft();
  await answerWithResult(
    asked.id,
    { cardVersion: storedCardVersionNow(asked.id), options: ["send"] },
    ownerAppCall,
    "connector"
  );

  // Non-owner-app caller (paired app / external connector client / paired agent) is refused.
  const nonOwnerCall: Parameters<typeof answerTool.run>[1] = {
    can: {
      actsOnHisTurnOnly: false,
      isHisRead: true,
      requiresSaid: false,
      word: "his",
      writesQuietLine: false,
    },
    isHisPhone: false,
    isMacApp: false,
    reader: { clientId: "other-app", kind: "app" },
    report: () => undefined,
    server: lifeServerOf(
      "connector",
      new McpServer({ name: "test", version: "1.0.0" })
    ),
  };

  expect(() =>
    answerTool.run(
      { options: [], ref: asked.id, unschedule: true },
      nonOwnerCall
    )
  ).toThrow(/Only Life on your phone or Mac/i);

  expect(() =>
    answerTool.run(
      {
        cardVersion: storedCardVersionNow(asked.id),
        options: ["send"],
        ref: asked.id,
        sendAtOnce: true,
      },
      nonOwnerCall
    )
  ).toThrow(/Only Life on your phone or Mac/i);

  // CLI schema (`OwnerAnswerInput`, strict) refuses both sendAtOnce and unschedule.
  expect(
    OwnerAnswerInput.safeParse({ options: ["send"], sendAtOnce: true }).success
  ).toBe(false);
  expect(
    OwnerAnswerInput.safeParse({ options: [], unschedule: true }).success
  ).toBe(false);

  // Direct `answerSubmittedRequest` via "session" (CLI) refuses sending a scheduled card.
  await expect(
    answerSubmittedRequest(asked.id, ["send"], undefined, {
      fromScheduled: "send_at_once",
      now: BASE_NOW,
      via: "session",
    })
  ).rejects.toThrow(/only on his own answer/i);
});

test("scheduled send crossing sendAt + 2h while queued before beforeHandOff or before write lock never sends", async () => {
  // 1. Starts firing within window, then clock crosses sendAt + 2h before `beforeHandOff`.
  const asked1 = await submitScheduledDraft();
  await answerWithResult(
    asked1.id,
    { cardVersion: storedCardVersionNow(asked1.id), options: ["send"] },
    ownerAppCall,
    "connector"
  );
  const justBeforeExpiry = new Date(Date.parse(SEND_AT) + 2 * HOUR - MIN);
  const pastExpiry = new Date(Date.parse(SEND_AT) + 2 * HOUR + MIN);
  fakeNow = justBeforeExpiry;

  let handed = false;
  sends.mockImplementationOnce(async (_draft, _id, steps) => {
    // Advance clock past the 2h window while queued / readying send before `beforeHandOff`.
    fakeNow = pastExpiry;
    await steps.beforeHandOff?.();
    handed = true;
    return ["$ev_should_never_send"];
  });

  const pushes: Push[] = [];
  await sendScheduledCard(asked1.id, {
    notify: (p) => {
      pushes.push(p);
      return Promise.resolve(true);
    },
  });

  expect(handed).toBe(false);
  const after1 = readSubmittedRequestById(asked1.id, pastExpiry);
  expect(after1?.state).toBe("open");
  expect(after1?.sendStarted).toBeUndefined();
  expect(after1?.notSent?.error).toBe(MISSED_SCHEDULED_SEND);
  expect(pushes).toEqual([
    {
      kind: "requestForOwner.new",
      level: "active",
      pushId: pushIdOf(asked1.id),
    },
  ]);

  // 2. Direct `answerSubmittedRequest` with `fromScheduled: "fire"` past sendAt + 2h fails closed under lock.
  rmSync(OWNER_REQUESTS, { force: true });
  fakeNow = BASE_NOW;
  const asked2 = await submitScheduledDraft();
  await answerWithResult(
    asked2.id,
    { cardVersion: storedCardVersionNow(asked2.id), options: ["send"] },
    ownerAppCall,
    "connector"
  );
  const callsBefore = sends.mock.calls.length;
  await expect(
    answerSubmittedRequest(asked2.id, ["send"], undefined, {
      fromScheduled: "fire",
      now: pastExpiry,
      via: "connector",
    })
  ).rejects.toThrow(MISSED_SCHEDULED_SEND.replace(/^not sent: /, ""));
  expect(sends).toHaveBeenCalledTimes(callsBefore);
  expect(readSubmittedRequestById(asked2.id, pastExpiry)?.state).toBe(
    "scheduled"
  );
});
