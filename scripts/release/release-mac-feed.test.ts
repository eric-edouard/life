import { describe, expect, it } from "bun:test";

import { release } from "./release-main-fixture";

const countOf = (calls: string, part: string): number =>
  calls.split(part).length - 1;

describe("release-main.sh offers promoted versions to the Mac", () => {
  it.concurrent("mac-feed-lane: a version that can't be offered starts one repair, a passing failure none", async () => {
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
    expect(
      countOf(broken.calls, "Unblock the Mac update feed release (v1.6.1) |")
    ).toBe(1);
    expect(offline.calls).not.toContain("Unblock the Mac update feed");
    expect(phone.calls).not.toContain("mac-feed.ts");
    await broken.run("tick");
    expect(countOf(broken.callsNow(), "Unblock the Mac update feed")).toBe(1);
    expect(held.calls).not.toContain("mac-feed.ts");
  });

  it.concurrent("mac-feed-late-tag: a version GitHub tagged after the push is known at the next tick", async () => {
    // regression case: mac-feed-late-tag
    const { read } = await release({
      diverged: false,
      macFeed:
        'echo "OFFERED $(git tag --points-at origin/production) kept $(git tag --points-at "origin/production^{tree}" | xargs)"',
    });
    // The tags of a release being cut on this Mac stay as they are.
    expect(read("release.log")).toContain(
      "mac offered v1.6.1 kept v1.5.0 v1.7.0"
    );
  });
});
