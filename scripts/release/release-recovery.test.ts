import { describe, expect, test as it } from "bun:test";
import { release } from "./release-main-fixture";

describe("release-recovery", () => {
  it.concurrent("release-rollback-on-failed-probe: a failed deploy restores its captured image/config and does not advance released", async () => {
    const result = await release({ diverged: false, deployFails: true });
    expect(result.read("relay.released")).not.toBe(result.head);
    expect(result.calls).toContain(
      "--rollback --image registry.fly.io/life-push:"
    );
    expect(result.read("relay.rollbacks")).toBe("1");
    expect(result.read("relay.failed")).toBe(result.head);
  });

  it.concurrent("release-rollback-on-failed-probe: a failed health probe or failed recovery never marks the candidate released", async () => {
    const result = await release({
      diverged: false,
      probeFails: true,
      recoveryFails: true,
    });
    expect(result.read("relay.released")).not.toBe(result.head);
    expect(result.calls).toContain("--rollback");
    expect(result.read("release.log")).toContain("recovery failed");
  });

  it.concurrent("release-repeated-rollback-alert-once: the second verified recovery replaces its ordinary failure mail", async () => {
    const result = await release({
      diverged: false,
      deployFails: true,
      priorRollbacks: 1,
    });
    expect(result.read("relay.rollbacks")).toBe("2");
    expect(result.read("relay.rollback-alert")).toBe(result.head);
    const mails = result.calls
      .split("\n")
      .filter((line) => line.startsWith("resend emails send"));
    expect(mails).toHaveLength(1);
    expect(mails[0]).toContain("Life updates rolled back twice: push relay");
  });

  it.concurrent("release-rollback-on-failed-probe: recovery verifies after a new image's health probe fails", async () => {
    const result = await release({ diverged: false, probeFails: true });
    expect(result.read("relay.rollbacks")).toBe("1");
    expect(result.read("relay.released")).not.toBe(result.head);
    expect(result.read("release.log")).toContain("restored and verified");
  });
});
