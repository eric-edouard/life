import {
  afterAll,
  beforeEach,
  describe,
  expect,
  it,
  spyOn,
  test,
} from "bun:test";
import { rmSync } from "node:fs";
import { appendFile, rm } from "node:fs/promises";
import { HOUR, MIN } from "../../core/clock";
import { countReads, rowsFrom } from "../../test-data/read-counter";
// biome-ignore lint/performance/noNamespaceImport: the test counts the index reads
import * as store from "./owner-request-store";
import {
  submitOwnerRequest,
  withdrawRequestsForDeletedSources,
} from "./submit-owner-request";
import { DECISIONS, DECISIONS_VERSION } from "./submitted-request-events";
import { CARD_FOLD } from "./submitted-request-state";
import {
  readOpenSubmittedRequests,
  readSubmittedRequestsByIds,
} from "./submitted-requests";

// An unchanged poll does constant work: the open cards' closure is read from the index once per change of the fold's
// files or of its next clock boundary, never on every poll.

const NOW = new Date("2026-11-18T09:00:00.000Z");
const later = (ms: number) => new Date(NOW.getTime() + ms);
const reads = spyOn(store, "readRequestClosureEvents");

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
  const { id } = await submitOwnerRequest("planner", ask(1), NOW);
  reads.mockClear();
  for (let i = 0; i < 50; i += 1) {
    expect(readOpenSubmittedRequests(later(MIN)).map((d) => d.id)).toEqual([
      id,
    ]);
  }
  expect(reads).toHaveBeenCalledTimes(1);
  // Past its deadline: the next clock boundary, read again once.
  readOpenSubmittedRequests(later(3 * HOUR));
  readOpenSubmittedRequests(later(3 * HOUR));
  expect(reads).toHaveBeenCalledTimes(2);
  // A line written: read again (nothing unsettled is left, so no closure to read).
  withdrawRequestsForDeletedSources([id], later(3 * HOUR));
  expect(readOpenSubmittedRequests(later(3 * HOUR))).toEqual([]);
  expect(reads).toHaveBeenCalledTimes(2);
});

describe("card-poll-read-budget", () => {
  const openId = "dec_ffffffffffff";
  const few = 2;
  const many = 200;
  const hex = 16;
  const idDigits = 12;
  const draft = {
    channel: "whatsapp",
    chat: "166@s.whatsapp.net",
    styleDigest: "none",
    text: "Running late",
    to: "Mai Tran",
  };
  const line = (o: object): string =>
    `${JSON.stringify({ schemaVersion: DECISIONS_VERSION, ...o })}\n`;
  const asked = (id: string): string =>
    line({
      ...ask(1),
      asker: "planner",
      at: NOW.toISOString(),
      draft,
      id,
      kind: "asked",
    });
  /** Cards read, rows of the card index and records decoded to read the open card, with `history` settled cards before it in its chat. */
  const readsWith = async (history: number): Promise<number[]> => {
    await rm(DECISIONS, { force: true });
    const old = Array.from({ length: history }, (_, i) => {
      const id = `dec_${i.toString(hex).padStart(idDigits, "0")}`;
      return `${asked(id)}${line({ at: NOW.toISOString(), id, kind: "withdrawn", why: "old" })}`;
    });
    await appendFile(DECISIONS, `${old.join("")}${asked(openId)}`);
    // The index caught up first: what is counted is the poll's read, not the mirror's catch-up.
    store.readUnsettledRequestIds(CARD_FOLD);
    let read: string[] = [];
    const count = await countReads(() => {
      read = readSubmittedRequestsByIds([openId], later(MIN)).map((d) => d.id);
    });
    return [read.length, rowsFrom(count, "decision_cards"), count.decoded];
  };

  it("an open draft card's read takes its chat's unsettled cards and recent lines, never the chat's settled history", async () => {
    // Once to warm the process's caches (settings, merges), then with little and much history.
    await readsWith(few);
    expect(await readsWith(many)).toStrictEqual(await readsWith(few));
  });
});
