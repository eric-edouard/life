import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { appendFileSync, rmSync } from "node:fs";

import { DAY } from "../../core/clock";
import { appendJsonl } from "../../core/jsonl";
import { LIFE_ASKER } from "../../core/life-names";
import { setSettings } from "../../core/settings";
import type { OpenRequestForOwner } from "../../memory/needs-owner/owner-request-model";
import {
  markRuntimeApprovalContinued,
  submitOwnerRequest,
} from "../../memory/needs-owner/submit-owner-request";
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
import type { People } from "../../memory/people/people-types";
import { readPeople } from "../../memory/people/read-people";
import { expectWire } from "../../test-data/connector/wire-fixture";
import { answerWithResult } from "../owner-requests/answer-result";
import { readLifeConversation } from "./life-thread";

// The thread as the phone's end-to-end tests read it (`apps/ios/E2E`): one made-up draft card in each state.
// Made-up people and chats throughout.

const spies: { mockRestore: () => void }[] = [];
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
let peopleFixture: People;

/** The ids of the cards the open requests hold open now. */
let open: string[] = [];

/** `read_life_conversation` with the cards of `open` as the open requests hold them (`submittedRequestOf`: the card's own part). */
const thread = async (o: { isHisPhone?: boolean } = {}) => {
  const page = await readLifeConversation(o);
  if (!("items" in page)) {
    throw new Error("expected full thread page");
  }
  return { ...page, version: "fixed" };
};

beforeEach(async () => {
  open = [];
  const basePeople = await readPeople();
  peopleFixture = {
    ...basePeople,
    isGuess: () => false,
    nameOf: () => "Sam",
    partyOf: () => KIT,
    resolve: () => KIT.ref,
  };
  class WireOpenRequest {
    get goal(): null {
      return null;
    }
    get lifeLinks(): OpenRequestForOwner["lifeLinks"] {
      return [];
    }
    get matter(): null {
      return null;
    }
    get ridesOn(): OpenRequestForOwner["ridesOn"] {
      return { matterIds: [], matters: 0, observations: 0, pages: 0 };
    }
    get said(): null {
      return null;
    }
    get since(): null {
      return null;
    }
    get subject(): null {
      return null;
    }
  }
  const readMockOpenRequests = async (): Promise<OpenRequestForOwner[]> => {
    const { agentQuestionsNow } =
      await import("../../memory/owner-requests/submitted-requests");
    return agentQuestionsNow()
      .filter((d) => open.includes(d.id))
      .map((d) =>
        withNetworkIdentity(
          Object.assign(new WireOpenRequest(), {
            about: [],
            agent: null,
            asker: d.asker,
            at: d.at,
            cardVersion: agentQuestionCheckOf(d, { statuses: {} }).cardVersion,
            clips: [],
            context: d.context || null,
            deadline: d.deadline,
            draft: d.draft ?? null,
            group: "agent question" as const,
            isPlan: false,
            kind: "agent question" as const,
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
          }),
          new Map(),
          peopleFixture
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
    ).mockResolvedValue(peopleFixture),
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

const cardVersionOf = (
  page: Awaited<ReturnType<typeof thread>>,
  ref: string
): string | undefined => {
  for (const item of page.items) {
    if (
      item.kind === "ask" &&
      "ref" in item.requestForOwner &&
      item.requestForOwner.ref === ref &&
      "cardVersion" in item.requestForOwner &&
      typeof item.requestForOwner.cardVersion === "string"
    ) {
      return item.requestForOwner.cardVersion;
    }
  }
  return undefined;
};

test("an open draft card, a sent iMessage draft with no Undo and a card that went outdated, as read_life_conversation gives them", async () => {
  open = [await card("whatsapp", "Ask Kit")];
  expectWire("read_life_conversation_draft", await thread(), true);
  rmSync(OWNER_REQUESTS, { force: true });
  const sent = await card("imessage", "Ask Kit");
  open = [sent];
  const openPage = await thread();
  await answerWithResult(
    sent,
    {
      cardVersion: cardVersionOf(openPage, sent),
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

test("continuing a withdrawn runtime approval marks the closed card in the thread", async () => {
  const now = new Date();
  const { id } = await submitOwnerRequest(
    LIFE_ASKER,
    {
      context: "List project files",
      deadline: new Date(Date.now() + DAY).toISOString(),
      onSilence: "deny",
      options: [
        { id: "allow", label: "Allow" },
        { id: "deny", label: "Not now" },
      ],
      question: "Allow command?",
      title: "Allow command?",
    },
    now,
    undefined,
    {
      runtimeApproval: {
        requestId: "req-1",
        requestKind: "command",
        source: "worker",
        threadId: "worker-1",
        turnId: 42,
      },
    }
  );
  appendJsonl(OWNER_REQUESTS, Withdrawn, [
    withdrawnOf(id, now, "The computer restarted"),
  ]);
  const result = await markRuntimeApprovalContinued(id, now);
  expect(result.alreadyContinued).toBe(false);
  expectWire("read_life_conversation_continued", await thread(), true);
});

test("card-push-level: his phone alone reads how loud an open card may notify it; read unsuccessfully it has no level", async () => {
  const id = await card("whatsapp", "Ask Kit");
  open = [id];
  const levelNow = async () =>
    (await thread({ isHisPhone: true })).items.map((i) =>
      "pushLevel" in i ? i.pushLevel : undefined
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
  const openPage = await thread();
  await answerWithResult(
    id,
    {
      cardVersion: cardVersionOf(openPage, id),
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

/** When he sent it: a minute before its send ended. */
const HIS_SEND = new Date(Date.now() - 60_000).toISOString();

/** A made-up message he typed himself into the card's chat, and how its send ended. */
const typedInto = (
  id: string,
  end: { eventId: string } | { error: string }
) => {
  const line = {
    at: new Date().toISOString(),
    id,
    schemaVersion: OWNER_REQUESTS_VERSION,
  } as const;
  const lines = [
    {
      ...line,
      asker: "owner",
      context: "",
      deadline: new Date(Date.now() + 3_600_000).toISOString(),
      draft: {
        bubbles: ["Can’t do Friday", "Saturday?"],
        channel: "whatsapp",
        chat: "155@s.whatsapp.net",
        styleDigest: "none",
        to: "Kit Moreau",
      },
      kind: "asked",
      onSilence: "drop",
      options: OPTIONS,
      origin: "typed",
      question: "Send it?",
      recommended: "send",
      title: "Your message",
    },
    {
      ...line,
      at: HIS_SEND,
      kind: "answered",
      options: ["send"],
      via: "connector",
    },
    { ...line, ...end, kind: "error" in end ? "send-failed" : "sent" },
  ];
  appendFileSync(
    OWNER_REQUESTS,
    lines.map((l) => `${JSON.stringify(l)}\n`).join("")
  );
};

test("own-message-over-draft: a draft his own message took the place of says so on his apps alone, with his words until he deletes them", async () => {
  const expectOwn = async (ownMessage: object) => {
    const { items } = await thread({ isHisPhone: true });
    expect(items).toMatchObject([
      { requestForOwner: { withdrawn: { ownMessage } } },
    ]);
  };
  const instead = async (own: string, end: Parameters<typeof typedInto>[1]) => {
    rmSync(OWNER_REQUESTS, { force: true });
    const id = await card("whatsapp", "Ask Kit");
    typedInto(own, end);
    appendJsonl(OWNER_REQUESTS, Withdrawn, [
      withdrawnOf(id, new Date(), "he sent a newer draft instead", {
        replacedBy: own,
      }),
    ]);
  };
  const words = ["Can’t do Friday", "Saturday?"];
  await instead("dec_00000000a001", { eventId: "$own1" });
  await expectOwn({ isSent: true, words });
  expectWire(
    "read_life_conversation_own_message",
    await thread({ isHisPhone: true }),
    true
  );
  // Any other reader learns nothing of what he typed.
  expect(JSON.stringify(await thread())).not.toContain("ownMessage");
  expect(JSON.stringify(await thread())).not.toContain(words[0]);

  const unsure = "dec_00000000a002";
  await instead(unsure, { error: "may have gone: no answer from WhatsApp" });
  await expectOwn({ isSent: false, words });
  const corrections = await import("../../memory/corrections/corrections");
  const real = corrections.deletionsNow();
  const gone = spyOn(corrections, "deletionsNow").mockReturnValue({
    ...real,
    refs: new Set([unsure]),
  });
  await expectOwn({ words: null });
  gone.mockRestore();
  // It landed after all and he deleted it: Life never had its id, so any deletion since hides the words.
  const since = spyOn(corrections, "hasDeletedSince").mockReturnValue(true);
  await expectOwn({ isSent: false, words: null });
  expect(since).toHaveBeenCalledWith(new Date(HIS_SEND));
  since.mockReturnValue(false);
  await expectOwn({ isSent: false, words });
  since.mockRestore();

  // Written in the network's own app: Life knows when, and has no words to show here.
  rmSync(OWNER_REQUESTS, { force: true });
  const answered = await card("whatsapp", "Ask Kit");
  const at = new Date().toISOString();
  appendJsonl(OWNER_REQUESTS, Withdrawn, [
    withdrawnOf(answered, new Date(), "he answered in the chat himself", {
      answeredInChatAt: at,
    }),
  ]);
  await expectOwn({ at, isSent: true, words: null });
  // A newer draft of an agent's is no message of his.
  rmSync(OWNER_REQUESTS, { force: true });
  const old = await card("whatsapp", "Ask Kit");
  const newer = await card("imessage", "Ask Kit again");
  appendJsonl(OWNER_REQUESTS, Withdrawn, [
    withdrawnOf(old, new Date(), "a newer draft", { replacedBy: newer }),
  ]);
  expect(JSON.stringify(await thread({ isHisPhone: true }))).not.toContain(
    "ownMessage"
  );
});
