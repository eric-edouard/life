import { expect, test } from "bun:test";

import { newestCompactionOf } from "./t3-compaction";

// ask-life-compaction-unheard: which compaction the main session's thread is on, read from T3's own rows.

const run = (ordinal: number, status: string, userMessageId = "his") => ({
  activeAttemptId: null,
  id: `run_${ordinal}`,
  ordinal,
  startedAt: null,
  status,
  threadId: "life-main-1",
  userMessageId,
});
const compaction = (runId: string, status = "completed") => ({
  id: `item_${runId}`,
  runId,
  status,
  type: "compaction",
});

test("the newest finished compaction counts, wherever it happened; a swap under way counts already", () => {
  const runs = [run(3, "completed"), run(1, "completed"), run(2, "completed")];
  expect(newestCompactionOf({ runs, turnItems: [] })).toBeUndefined();
  expect(
    newestCompactionOf({
      runs,
      turnItems: [compaction("run_2"), compaction("run_1")],
    })
  ).toBe("run_2");
  expect(
    newestCompactionOf({ runs, turnItems: [compaction("run_3", "failed")] })
  ).toBeUndefined();
  const swap = "prepared-compact:life-main-1:run_3";
  const turnItems = [compaction("run_2")];
  expect(
    newestCompactionOf({ runs: [...runs, run(4, "starting", swap)], turnItems })
  ).toBe("run_4");
  // It found no copy to swap in: nothing was compacted.
  expect(
    newestCompactionOf({
      runs: [...runs, run(4, "completed", swap)],
      turnItems,
    })
  ).toBe("run_2");
});
