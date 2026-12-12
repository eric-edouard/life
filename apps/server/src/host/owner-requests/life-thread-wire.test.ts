import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { rmSync } from "node:fs";
import { DAY } from "../../core/clock";
import { appendJsonl } from "../../core/jsonl";
import { setSettings } from "../../core/settings";
import { recordDelivered } from "../../memory/owner-requests/owner-request-delivery";
import { submitOwnerRequest } from "../../memory/owner-requests/submit-owner-request";
import {
  Added,
  AnswerWithdrawn,
  DECISIONS,
  DECISIONS_VERSION,
  Ran,
  Withdrawn,
  withdrawnOf,
} from "../../memory/owner-requests/submitted-request-events";
import {
  agentQuestionCheckOf,
  submittedRequestOf,
} from "../../memory/owner-requests/submitted-request-summary";
import { withNetworkIdentity } from "../../memory/people/network-identity";
import { expectWire } from "../../test-data/connector/wire-fixture";
import { answerWithResult } from "./answer-result";
import { readThread } from "./life-thread";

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
/** Who the cards' chats resolve to, as the inbox's `withNetworkIdentities` reads them. */
const PEOPLE = {
  nameOf: () => "Sam",
  partyOf: () => KIT,
  resolve: () => KIT.ref,
} as never;

/** The ids of the cards the inbox holds open now. */
let open: string[] = [];

/** `read_life_conversation` with the cards of `open` as the inbox holds them (`submittedRequestOf`: the card's own part). */
const thread = async () => {
  const page = (await readThread()) as { items: unknown[] };
  return { ...page, version: "fixed" };
};

beforeEach(async () => {
  open = [];
  spies.push(
    spyOn(await import("./inbox"), "readOpenRequests").mockImplementation(
      async () => {
        const { agentQuestionsNow } = await import(
          "../../memory/owner-requests/submitted-requests"
        );
        return agentQuestionsNow()
          .filter((d) => open.includes(d.id))
          .map((d) =>
            withNetworkIdentity(
              {
                about: [],
                agent: null,
                asker: d.asker,
                at: d.at,
                cardVersion: agentQuestionCheckOf(d, { statuses: {} })
                  .cardVersion,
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
                openingPart: "now",
                pushId: `push-${d.id}`,
                question: d.question,
                ref: d.id,
                title: d.title,
              } as never,
              new Map(),
              PEOPLE
            )
          );
      }
    ),
    spyOn(
      await import("../../memory/people/read-people"),
      "readPeople"
    ).mockResolvedValue(PEOPLE),
    spyOn(
      await import("../../memory/matters/matters"),
      "readMatterBook"
    ).mockResolvedValue([]),
    spyOn(
      await import("../../memory/owner-requests/draft-send"),
      "sendDraft"
    ).mockResolvedValue(["$ev1"]),
    spyOn(
      await import("../../memory/owner-requests/owner-request-model"),
      "readRequestsForOwner"
    ).mockResolvedValue([])
  );
  rmSync(DECISIONS, { force: true });
  setSettings({ desk: { defaultRuntime: "claude", runtimes: { claude: {} } } });
});
afterEach(() => {
  for (const s of spies.splice(0)) {
    s.mockRestore();
  }
  setSettings({ desk: null });
  rmSync(DECISIONS, { force: true });
});

test("an open draft card, a sent iMessage draft with no Undo and a card that went outdated, as read_life_conversation gives them", async () => {
  open = [await card("whatsapp", "Ask Kit")];
  expectWire("read_life_conversation_draft", await thread(), true);
  rmSync(DECISIONS, { force: true });
  const sent = await card("imessage", "Ask Kit");
  open = [sent];
  const openPage = (await thread()) as {
    items: { decision?: { cardVersion: string; ref: string } }[];
  };
  await answerWithResult(
    sent,
    {
      cardVersion: openPage.items.find((i) => i.decision?.ref === sent)
        ?.decision?.cardVersion,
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
  rmSync(DECISIONS, { force: true });
  const gone = await card("whatsapp", "Ask Kit");
  appendJsonl(DECISIONS, Withdrawn, [
    withdrawnOf(gone, new Date(), "Kit wrote since"),
  ]);
  const outdated = await thread();
  expect(JSON.stringify(outdated)).toContain('"outdated"');
  expectWire("read_life_conversation_outdated", outdated, true);
});

test("an open card his Later holds is later, with the day it comes back, and on no part of his opening screen", async () => {
  const held = await card("whatsapp", "Ask Kit");
  open = [held];
  const later = spyOn(
    await import("../../memory/owner-requests/defer-owner-request"),
    "readLaterUntil"
  ).mockReturnValue(() => "2026-11-19T09:00:00.000Z");
  const page = await thread();
  later.mockRestore();
  expect(JSON.stringify(page)).toContain('"later"');
  expect((page as unknown as { opening: unknown }).opening).toMatchObject({
    greeting: "Hi. Nothing's waiting on you.",
    parts: [],
  });
  expectWire("read_life_conversation_later", page, true);
});

test("closed-card-keeps-outcome: a closed card carries what his answer added and ran, never what a voided answer made", async () => {
  const id = await card("whatsapp", "Ask Kit");
  open = [id];
  const openPage = (await thread()) as {
    items: { decision?: { cardVersion: string; ref: string } }[];
  };
  await answerWithResult(
    id,
    {
      cardVersion: openPage.items.find((i) => i.decision?.ref === id)?.decision
        ?.cardVersion,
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
  const line = { at, id, schemaVersion: DECISIONS_VERSION } as const;
  appendJsonl(DECISIONS, Added, [
    { ...line, eventId: "ev-made-up", kind: "added" as const },
  ]);
  appendJsonl(DECISIONS, Ran, [
    { ...line, kind: "ran" as const, runId: "run-made-up" },
  ]);
  const closed = await thread();
  expect(JSON.stringify(closed)).toContain(
    `"added":{"at":"${at}","eventId":"ev-made-up"}`
  );
  expect(JSON.stringify(closed)).toContain(
    `"ran":{"at":"${at}","runId":"run-made-up"}`
  );
  expectWire("read_life_conversation_closed_outcomes", closed, true);
  // His Undo voids the answer; the card then goes: what that answer made is no outcome of the closed card.
  appendJsonl(DECISIONS, AnswerWithdrawn, [
    { ...line, kind: "answer-withdrawn" as const },
  ]);
  appendJsonl(DECISIONS, Withdrawn, [
    withdrawnOf(id, new Date(), "Kit wrote since"),
  ]);
  const voided = JSON.stringify(await thread());
  expect(voided).toContain('"outdated"');
  expect(voided).toContain('"added":null');
  expect(voided).toContain('"ran":null');
});
