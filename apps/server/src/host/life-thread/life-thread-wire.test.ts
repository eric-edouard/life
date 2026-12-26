import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { rmSync } from "node:fs";

import { DAY } from "../../core/clock";
import { appendJsonl } from "../../core/jsonl";
import { setSettings } from "../../core/settings";
import type { OpenRequestForOwner } from "../../memory/needs-owner/owner-request-model";
import { submitOwnerRequest } from "../../memory/needs-owner/submit-owner-request";
import {
  agentQuestionCheckOf,
  submittedRequestOf,
} from "../../memory/needs-owner/submitted-request-summary";
import { recordDelivered } from "../../memory/owner-requests/record-delivered";
import {
  Added,
  AnswerWithdrawn,
  OWNER_REQUESTS,
  OWNER_REQUESTS_VERSION,
  Ran,
  Withdrawn,
  withdrawnOf,
} from "../../memory/owner-requests/submitted-request-events";
import { withNetworkIdentity } from "../../memory/people/network-identity";
import { expectWire } from "../../test-data/connector/wire-fixture";
import { answerWithResult } from "../owner-requests/answer-result";
import { readLifeConversation } from "./life-thread";

// The thread as the phone's end-to-end tests read it (`apps/ios/E2E`): one made-up draft card in each state.
// Made-up people and chats throughout.

const spies: ReturnType<typeof spyOn>[] = [];
const OPTIONS = [
  { id: "send", label: "Send it", outgoing: true as const },
  { id: "wait", label: "Wait" },
];
const card = async (channel: string, title: string) => {
  const draft = { channel, text: "Can you come Friday?", to: "Kit" };
  const { id } = await submitOwnerRequest(
    "planner",
    {
      context: "A made-up reason to ask.",
      deadline: new Date(Date.now() + 2 * DAY).toISOString(),
      draft: { ...draft, styleDigest: "none" },
      onSilence: "wait",
      options: OPTIONS,
      question: "Send Kit the message?",
      recommended: "send",
      title,
    },
    new Date(Date.now() - 3_600_000),
    () =>
      Promise.resolve({
        ...draft,
        chat: "155@s.whatsapp.net",
        recent: [
          {
            at: new Date(Date.now() - 7_200_000).toISOString(),
            sender: KIT,
            text: "Are you around this week?",
          },
        ],
        to: "Kit Moreau",
      })
  );
  recordDelivered(
    id,
    { rules: ["good moment"], verdict: "deliver" },
    new Date(Date.now() - 3_600_000)
  );
  return id;
};

const KIT = {
  kind: "person" as const,
  name: "Kit Moreau",
  ref: "person:inf_kit",
};
/** Who the cards' chats resolve to, as the open requests' `withNetworkIdentities` reads them. */
const PEOPLE = {
  isGuess: () => false,
  nameOf: () => "Sam",
  partyOf: () => KIT,
  resolve: () => KIT.ref,
} as never;

/** The ids of the cards the open requests hold open now. */
let open: string[] = [];

/** `read_life_conversation` with the cards of `open` as the open requests hold them (`submittedRequestOf`: the card's own part). */
const thread = async (o: { isHisPhone?: boolean } = {}) => {
  const page = (await readLifeConversation(o)) as { items: unknown[] };
  return { ...page, version: "fixed" };
};

beforeEach(async () => {
  open = [];
  const readMockOpenRequests = async (): Promise<OpenRequestForOwner[]> => {
    const { agentQuestionsNow } =
      await import("../../memory/owner-requests/submitted-requests");
    return agentQuestionsNow()
      .filter((d) => open.includes(d.id))
      .map((d) =>
        withNetworkIdentity(
          {
            about: [],
            agent: null,
            asker: d.asker,
            at: d.at,
            cardVersion: agentQuestionCheckOf(d, { statuses: {} }).cardVersion,
            clips: [],
            context: d.context || null,
            deadline: d.deadline,
            draft: d.draft ?? null,
            group: "agent question",
            isPlan: false,
            kind: "agent question",
            likelyPeople: [],
            links: [],
            onMatters: [],
            onSilence: d.onSilence,
            ...submittedRequestOf(d),
            confirm: [],
            isWaitingOnOwner: true,
            pushId: `push-${d.id}`,
            question: d.question,
            ref: d.id,
            title: d.title,
          } as never,
          new Map(),
          PEOPLE
        )
      );
  };
  spies.push(
    spyOn(
      await import("../open-requests/open-requests"),
      "readOpenRequests"
    ).mockImplementation(readMockOpenRequests),
    spyOn(
      await import("../../memory/needs-owner/owner-request-model"),
      "readSingleOpenRequestForOwner"
    ).mockImplementation(async (ref) =>
      (await readMockOpenRequests()).find((c) => c.ref === ref)
    ),
    spyOn(
      await import("../../memory/people/read-people"),
      "readPeople"
    ).mockResolvedValue(PEOPLE),
    spyOn(
      await import("../../memory/needs-owner/owner-request-model"),
      "readRequestMatters"
    ).mockResolvedValue([]),
    spyOn(
      await import("../../memory/owner-requests/draft-send"),
      "sendDraft"
    ).mockResolvedValue(["$ev1"]),
    spyOn(
      await import("../../memory/needs-owner/owner-request-model"),
      "readRequestsForOwner"
    ).mockResolvedValue([])
  );
  rmSync(OWNER_REQUESTS, { force: true });
  setSettings({
    agentService: {
      defaultSelection: { instanceId: "claude", model: "default" },
    },
  });
});
afterEach(() => {
  for (const s of spies.splice(0)) {
    s.mockRestore();
  }
  setSettings({ agentService: null });
  rmSync(OWNER_REQUESTS, { force: true });
});

test("an open draft card, a sent iMessage draft with no Undo and a card that went outdated, as read_life_conversation gives them", async () => {
  open = [await card("whatsapp", "Ask Kit")];
  expectWire("read_life_conversation_draft", await thread(), true);
  rmSync(OWNER_REQUESTS, { force: true });
  const sent = await card("imessage", "Ask Kit");
  open = [sent];
  const openPage = (await thread()) as {
    items: { requestForOwner?: { cardVersion: string; ref: string } }[];
  };
  await answerWithResult(
    sent,
    {
      cardVersion: openPage.items.find((i) => i.requestForOwner?.ref === sent)
        ?.requestForOwner?.cardVersion,
      options: ["send"],
    },
    {
      answerKey: "tap-1",
      reader: { clientId: "test", kind: "app" as const },
      report: () => undefined,
    }
  );
  open = [];
  const settled = await thread();
  expect(JSON.stringify(settled)).toContain('"settled"');
  expect(JSON.stringify(settled)).toContain('"undo":null');
  // Answered, it stays the card he was asked: its draft and the chat it went to, beside what came of it.
  expect(JSON.stringify(settled)).toContain('"text":"Can you come Friday?"');
  expect(JSON.stringify(settled)).toContain('"head":{"name":"Kit Moreau"');
  expectWire("read_life_conversation_settled_imessage", settled, true);
  rmSync(OWNER_REQUESTS, { force: true });
  const gone = await card("whatsapp", "Ask Kit");
  appendJsonl(OWNER_REQUESTS, Withdrawn, [
    withdrawnOf(gone, new Date(), "Kit wrote since"),
  ]);
  const outdated = await thread();
  expect(JSON.stringify(outdated)).toContain('"outdated"');
  expectWire("read_life_conversation_outdated", outdated, true);
});

test("card-push-level: his phone alone reads how loud an open card may notify it; read unsuccessfully it has no level", async () => {
  const id = await card("whatsapp", "Ask Kit");
  open = [id];
  const levelNow = async () =>
    (await thread({ isHisPhone: true })).items.map((i) =>
      typeof i === "object" && i !== null && "pushLevel" in i
        ? i.pushLevel
        : undefined
    );
  expect(await levelNow()).toEqual(["active"]);
  expectWire(
    "read_life_conversation_push_level",
    await thread({ isHisPhone: true }),
    true
  );
  expect(JSON.stringify(await thread())).not.toContain("pushLevel");
  // His thread still shows when the levels can't be read.
  const marks = spyOn(
    await import("../messaging/chat-marks"),
    "readChatMarks"
  ).mockImplementation(() => {
    throw new Error("made up");
  });
  expect(await levelNow()).toEqual([undefined]);
  marks.mockRestore();
  recordDelivered(id, { silent: true, verdict: "deliver" });
  expect(await levelNow()).toEqual(["none"]);
});

test("an open card his Later holds is later, with the day it comes back", async () => {
  const held = await card("whatsapp", "Ask Kit");
  open = [held];
  const later = spyOn(
    await import("../../memory/owner-requests/defer-owner-request"),
    "readLaterUntil"
  ).mockReturnValue(() => "2026-11-19T09:00:00.000Z");
  const page = await thread();
  later.mockRestore();
  expect(JSON.stringify(page)).toContain('"later"');
  expectWire("read_life_conversation_later", page, true);
});

test("closed-card-keeps-outcome: a closed card carries what his answer added, never what a voided answer made", async () => {
  const id = await card("whatsapp", "Ask Kit");
  open = [id];
  const openPage = (await thread()) as {
    items: { requestForOwner?: { cardVersion: string; ref: string } }[];
  };
  await answerWithResult(
    id,
    {
      cardVersion: openPage.items.find((i) => i.requestForOwner?.ref === id)
        ?.requestForOwner?.cardVersion,
      options: ["wait"],
    },
    {
      answerKey: "tap-1",
      reader: { clientId: "test", kind: "app" as const },
      report: () => undefined,
    }
  );
  open = [];
  const at = new Date().toISOString();
  const line = { at, id, schemaVersion: OWNER_REQUESTS_VERSION } as const;
  appendJsonl(OWNER_REQUESTS, Added, [
    { ...line, eventId: "ev-made-up", kind: "added" as const },
  ]);
  const closed = await thread();
  expect(JSON.stringify(closed)).toContain(
    `"added":{"at":"${at}","eventId":"ev-made-up"}`
  );
  expectWire("read_life_conversation_closed_outcomes", closed, true);
  // An admin command's end, as his closed card says it.
  appendJsonl(OWNER_REQUESTS, Ran, [
    {
      ...line,
      exitCode: 1,
      kind: "ran" as const,
      lastLine: "Could not find service",
      result: "failed" as const,
    },
  ]);
  expect(JSON.stringify(await thread())).toContain(
    `"ran":{"at":"${at}","error":null,"lastLine":"Could not find service","result":"failed"}`
  );
  // His Undo voids the answer; the card then goes: what that answer made is no outcome of the closed card.
  appendJsonl(OWNER_REQUESTS, AnswerWithdrawn, [
    { ...line, kind: "answer-withdrawn" as const },
  ]);
  appendJsonl(OWNER_REQUESTS, Withdrawn, [
    withdrawnOf(id, new Date(), "Kit wrote since"),
  ]);
  const voided = JSON.stringify(await thread());
  expect(voided).toContain('"outdated"');
  expect(voided).toContain('"added":null');
});
