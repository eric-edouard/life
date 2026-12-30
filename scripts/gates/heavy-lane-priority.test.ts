import { expect, test } from "bun:test";

import { isMac } from "../../apps/server/src/core/platform";
import { testWorkspace } from "../shared/test-workspace";

test.if(isMac)("a heavy job and what it starts run behind Life", () => {
  using state = testWorkspace();
  // The scheduling priority `ps` shows; `nice` leaves it at 31, ordinary work's.
  const priority = Number.parseInt(
    Bun.spawnSync(
      ["bash", "tools/heavy.sh", "sh", "-c", "sh -c 'ps -o pri= -p $$'; true"],
      {
        env: {
          ...process.env,
          HEAVY_HELD: "",
          HEAVY_LANE: "release",
          LIFE_TOOLS_STATE: state.path,
        },
        timeout: 15_000,
      }
    ).stdout.toString(),
    10
  );
  expect(priority).toBeGreaterThan(0);
  expect(priority).toBeLessThan(31);
});
