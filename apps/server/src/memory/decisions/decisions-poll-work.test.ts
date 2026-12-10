import { afterAll, beforeEach, expect, spyOn, test } from "bun:test";
import { rmSync } from "node:fs";
import { HOUR, MIN } from "../../core/clock";
import { DECISIONS } from "./agent-question-lines";
import { readOpenAgentQuestions } from "./agent-questions";
import { requestDecision, withdrawDeletedDecisions } from "./decision-ask";
// biome-ignore lint/performance/noNamespaceImport: the test counts the index reads
import * as store from "./decision-store";

// An unchanged poll does constant work: the open cards' closure is read from the index once per change of the fold's
// files or of its next clock boundary, never on every poll.

const NOW = new Date("2026-11-18T09:00:00.000Z");
const later = (ms: number) => new Date(NOW.getTime() + ms);
const reads = spyOn(store, "readDecisionClosureLines");

const ask = (n: number) => ({
  context: `Quote ${n} came in.`,
  deadline: later(2 * HOUR).toISOString(),
  links: [],
  onSilence: "wait",
  options: [
    { id: "yes", label: "Yes" },
    { id: "wait", label: "Wait" },
  ],
  question: `Book job ${n}?`,
  title: `Job ${n}`,
});

beforeEach(() => rmSync(DECISIONS, { force: true }));
afterAll(() => reads.mockRestore());

test("decisions-poll-work: unchanged polls read the closure once; a line or a clock boundary reads it again", async () => {
  const { id } = await requestDecision("planner", ask(1), NOW);
  reads.mockClear();
  for (let i = 0; i < 50; i += 1) {
    expect(readOpenAgentQuestions(later(MIN)).map((d) => d.id)).toEqual([id]);
  }
  expect(reads).toHaveBeenCalledTimes(1);
  // Past its deadline: the next clock boundary, read again once.
  readOpenAgentQuestions(later(3 * HOUR));
  readOpenAgentQuestions(later(3 * HOUR));
  expect(reads).toHaveBeenCalledTimes(2);
  // A line written: read again (nothing unsettled is left, so no closure to read).
  withdrawDeletedDecisions([id], later(3 * HOUR));
  expect(readOpenAgentQuestions(later(3 * HOUR))).toEqual([]);
  expect(reads).toHaveBeenCalledTimes(2);
});
