import { beforeEach, expect, test } from "bun:test";
import { rmSync } from "node:fs";

import { DAY, MIN } from "../../core/clock";
import { submitOwnerRequest } from "../needs-owner/submit-owner-request";
import { OWNER_REQUESTS } from "./submitted-request-events";
import { agentQuestionsNow } from "./submitted-requests";

const now = new Date("2026-12-01T09:00:00Z");
const later = (ms: number) => new Date(now.getTime() + ms);
beforeEach(() => rmSync(OWNER_REQUESTS, { force: true }));
test("request-memo-clock-and-ledger: unchanged reads reuse the fold until a boundary or append", async () => {
  const ask = {
    context: "A quote arrived.",
    deadline: later(2 * DAY).toISOString(),
    onSilence: "wait",
    options: [
      { id: "yes", label: "Book" },
      { id: "wait", label: "Wait" },
    ],
    question: "Book a plumber?",
    title: "Fix boiler",
  };
  await submitOwnerRequest("planner", ask, now);
  const first = agentQuestionsNow(now);
  expect(agentQuestionsNow(later(MIN))).toBe(first);
  const expired = agentQuestionsNow(later(2 * DAY));
  expect(expired).not.toBe(first);
  expect(agentQuestionsNow(now)).not.toBe(expired);
  await submitOwnerRequest(
    "planner",
    { ...ask, title: "Another choice" },
    later(MIN)
  );
  expect(agentQuestionsNow(later(MIN))).not.toBe(first);
});
