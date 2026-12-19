import { describe, expect, it } from "bun:test";

import { testWorkspace } from "../shared/test-workspace";

describe("heavy lane priority", (): void => {
  it("a job runs at niceness 10 at least, never stacked inside another heavy job", () => {
    using state = testWorkspace();
    const nice = (...outer: string[]) =>
      Number(
        Bun.spawnSync(
          [...outer, "bash", "tools/heavy.sh", "sh", "-c", "ps -o nice= -p $$"],
          {
            env: {
              ...process.env,
              HEAVY_HELD: "",
              HEAVY_LANE: "release",
              LIFE_TOOLS_STATE: state.path,
            },
            timeout: 15_000,
          }
        ).stdout.toString()
      );
    const once = nice();
    expect(once).toBeGreaterThanOrEqual(10);
    expect(
      nice("env", "HEAVY_HELD=", "HEAVY_LANE=light", "bash", "tools/heavy.sh")
    ).toBe(once);
  });
});
