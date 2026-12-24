import { expect, spyOn, test } from "bun:test";
import { rmSync } from "node:fs";
import { join } from "node:path";

import { writeJson } from "../../core/files";
import { LIFE_STATE_DIR } from "../../core/paths";
import * as setup from "../health/broken-setup";
import { readOpenRequests } from "./open-requests";

test("unlock-alert-first: the old Unlock's alert is the first open request, before other broken setup", async () => {
  const state = join(LIFE_STATE_DIR, "watch", "old-unlock.json");
  const other = spyOn(setup, "readBroken").mockReturnValue([
    {
      line: "A made-up part stopped.",
      ref: "fix:broken/ai",
      title: "A part stopped",
    },
  ]);
  try {
    writeJson(state, { isNotPutBack: false, isTold: true, isUnsafe: true });
    const refs = (await readOpenRequests()).map((c) => c.ref);
    expect(refs.slice(0, 2)).toEqual([
      "fix:broken/old-unlock",
      "fix:broken/ai",
    ]);
  } finally {
    other.mockRestore();
    rmSync(state, { force: true });
  }
});
