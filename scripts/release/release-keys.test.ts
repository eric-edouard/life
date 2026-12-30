import { describe, expect, it } from "bun:test";

import { release } from "./release-main-fixture";

const loadsIn = (calls: string): number =>
  calls.match(/^keys loaded$/gmu)?.length ?? 0;

describe("release-main.sh and the shell keys", () => {
  it.concurrent("ticks-never-load-keys: only a mail or a relay deploy loads them", async () => {
    // regression case: ticks-never-load-keys
    const [quiet, tests, relay, mailed] = await Promise.all([
      release({ diverged: false, held: "made-up reason" }),
      release({ diverged: false, lane: "tests" }),
      release({ diverged: false }),
      release({
        diverged: false,
        lane: "phone",
        phoneAt: 1,
        phoneBuild:
          'echo PHONE_COMPILE_SET; echo "PHONE_NO_MAC made-up"; exit 75',
      }),
    ]);
    expect(loadsIn(quiet.calls)).toBe(0);
    expect(loadsIn(tests.calls)).toBe(0);
    expect(relay.read("relay.released")).toBe(relay.head);
    expect(loadsIn(relay.calls)).toBe(1);
    expect(mailed.calls).toContain("mail key: fake-mail-key");
    expect(loadsIn(mailed.calls)).toBe(1);
  });
});
