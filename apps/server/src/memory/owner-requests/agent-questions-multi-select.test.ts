import { beforeEach, expect, test } from "bun:test";
import { rmSync } from "node:fs";

import { DAY } from "../../core/clock";
import { answerSubmittedRequest } from "../needs-owner/answer-submitted-request";
import { submitOwnerRequest } from "../needs-owner/submit-owner-request";
import { OWNER_REQUESTS } from "./submitted-request-events";
import { agentQuestionsNow } from "./submitted-requests";

const NOW = new Date("2026-11-18T09:00:00.000Z");
const ask = (over = {}) => ({
  context: "Three venues are free on Saturday.",
  deadline: new Date(NOW.getTime() + 2 * DAY).toISOString(),
  links: [],
  onSilence: null,
  options: [
    { id: "yes", label: "Book Kit" },
    { id: "wait", label: "Wait" },
  ],
  question: "Book Kit to fix the boiler?",
  title: "Plan the party",
  ...over,
});
const draft = { channel: "whatsapp", text: "Can you come Friday?", to: "Kit" };
const readChat = () =>
  Promise.resolve({ ...draft, chat: "155@s.whatsapp.net", to: "Kit Moreau" });

beforeEach(() => rmSync(OWNER_REQUESTS, { force: true }));

test("a multi-select card takes several picks, its plain no alone; any other card one", async () => {
  const pick = {
    multiSelect: true,
    onSilence: null,
    options: [
      { id: "kit", label: "Kit" },
      { id: "ana", label: "Ana" },
      { id: "sam", label: "Sam" },
      { id: "lee", label: "Lee" },
    ],
    question: "Who should I invite?",
    recommended: "kit",
  } as const;
  const { id } = await submitOwnerRequest("planner", ask(pick), NOW);
  await expect(
    answerSubmittedRequest(id, ["kit", "drop"], undefined, { now: NOW })
  ).rejects.toThrow("plain no is picked alone");
  await answerSubmittedRequest(id, ["kit", "sam"], undefined, { now: NOW });
  expect(agentQuestionsNow(NOW)[0]?.answer?.options).toEqual(["kit", "sam"]);

  const one = await submitOwnerRequest("planner", ask(), NOW);
  await expect(
    answerSubmittedRequest(one.id, ["yes", "wait"], undefined, { now: NOW })
  ).rejects.toThrow("one pick");
  await expect(
    submitOwnerRequest(
      "planner",
      ask({
        ...pick,
        draft,
        options: [
          { id: "send", label: "Send it", outgoing: true },
          ...pick.options.slice(1),
        ],
      }),
      NOW,
      readChat
    )
  ).rejects.toThrow("multiSelect");
  await expect(
    submitOwnerRequest(
      "planner",
      ask({
        ...pick,
        options: [
          ...pick.options.slice(0, 3),
          { icon: "drop", id: "drop", label: "Drop" },
        ],
        recommended: "drop",
      }),
      NOW
    )
  ).rejects.toThrow("plain no");
});
