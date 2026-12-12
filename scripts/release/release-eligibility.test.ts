import { describe, expect, test as it } from "bun:test";
import { release } from "./release-main-fixture";

describe("release-eligibility", () => {
  it.concurrent("release-main-refuses-non-ff: a checkout that does not fast-forward to main releases nothing and exits 1", async () => {
    // regression case: release-main-refuses-non-ff
    const result = await release({ diverged: true });
    expect(result.code).toBe(1);
    expect(result.deployed).toBe(false);
    expect(result.read("ff.failed")).toBe(result.head);
    expect(result.read("release.log")).toContain(
      "does not fast-forward to main"
    );
  });

  it.concurrent("release-main: a touched target is released and its sha written", async () => {
    const result = await release({ diverged: false, priorRollbacks: 1 });
    expect(result.code).toBe(0);
    expect(result.deployed).toBe(true);
    expect(result.read("relay.released")).toBe(result.head);
    expect(result.read("relay.rollbacks")).toBe("");
    expect(result.calls).not.toContain("fake-fly-token");
  });

  it.concurrent("release-exact-sha-e2e-required: a failing headless check blocks every deploy", async () => {
    const result = await release({ diverged: false, checksFail: true });
    expect(result.deployed).toBe(false);
    expect(result.read("waiting")).toContain("release checks failed");
  });
});
