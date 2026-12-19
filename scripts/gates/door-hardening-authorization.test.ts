import { describe, expect, it } from "bun:test";

import { isDoorMerge, makeCommandHarness } from "./door-hardening-fixture.test";

const TIMEOUT_MS = 30_000;
const TRAILER_PATTERN =
  /^commit_message=Merged-through-door: [0-9a-f]{40} (?:[0-9a-f]{40}|none)$/u;
const cliHarness = makeCommandHarness();
describe("merge authorization", (): void => {
  // Regression case: door-merge-trailer
  it(
    "records the exact unreviewed head in the merge trailer without telemetry",
    async (): Promise<void> => {
      const f = cliHarness();
      try {
        f.config.pr.body = "Summary";
        expect((await f.run("merge-pr.ts", ["7"])).exitCode).toBe(0);
        const call = f.calls().find(isDoorMerge) ?? [];
        expect(call).toContain(`sha=${f.head}`);
        expect(
          call.some(
            (arg: string): boolean =>
              TRAILER_PATTERN.test(arg) && arg.includes(f.head)
          )
        ).toBe(true);
        expect(
          f
            .calls()
            .some((args: string[]): boolean =>
              args.some((arg: string): boolean => arg.includes("log.ts"))
            )
        ).toBe(false);
      } finally {
        f.cleanup();
      }
    },
    TIMEOUT_MS
  );
});
