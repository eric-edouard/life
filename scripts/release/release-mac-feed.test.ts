import { describe, expect, it } from "bun:test";

import { release } from "./release-main-fixture";

const countOf = (calls: string, part: string): number =>
  calls.split(part).length - 1;

describe("release-main.sh offers promoted versions to the Mac", () => {
  it.concurrent("mac-feed-lane: a version that can't be offered starts one repair, and is not tried again", async () => {
    // regression case: mac-feed-lane
    const [offered, broken, offline, phone, held] = await Promise.all([
      release({ diverged: false, macFeed: "echo OFFERED 1.6.1" }),
      release({
        diverged: false,
        hasRepairAgent: true,
        macFeed: "echo made-up refusal; exit 3",
      }),
      release({
        diverged: false,
        hasRepairAgent: true,
        macFeed: "echo offline; exit 1",
      }),
      release({ diverged: false, lane: "phone" }),
      release({ diverged: false, held: "made-up reason" }),
    ]);
    expect(offered.read("release.log")).toContain("mac offered 1.6.1");
    expect(broken.read("release.log")).toContain("mac update feed FAILED");
    expect(countOf(broken.calls, "Unblock the Mac update feed")).toBe(1);
    expect(broken.read("feed.failed")).not.toBe("");
    expect(offline.read("feed.failed")).toBe("");
    expect(offline.calls).not.toContain("Unblock the Mac update feed");
    expect(phone.calls).not.toContain("mac-feed.ts");
    // The next tick leaves the refused version alone.
    await broken.run("tick");
    expect(countOf(broken.callsNow(), "mac-feed.ts")).toBe(1);
    expect(held.calls).not.toContain("mac-feed.ts");
  });
});
