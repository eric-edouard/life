import { describe, expect, test as it } from "bun:test";

import { FIXTURE_NOW, release } from "./release-main-fixture";

const SHORT_SHA = 9;
const REPAIR_WINDOW_S = 21_600;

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

  // Regression case: release-log-keeps-the-error (19 Dec 2026): only the last 8 lines were kept, so a compile or keychain
  // error above a long tail never reached the log.
  it.concurrent("release-log-keeps-the-error: a failed release logs its first error lines and a longer tail", async () => {
    const result = await release({ diverged: false, deployFails: true });
    const log = result.read("release.log");
    expect(log).toContain("Error: made-up early cause");
    expect(log).toContain("\n11\n");
    expect(log).not.toContain("\n10\n");
  });

  // Regression case: release-mac-build-bad-logs-build-log (19 Dec 2026): build-and-swap.sh writes its build output to
  // build.log and prints only BUILD_BAD, so Mac compile/codesign failures never reached release.log.
  it.concurrent("release-mac-build-bad-logs-build-log: a Mac BUILD_BAD failure pulls build.log into release.log", async () => {
    const result = await release({ diverged: false, macBuildBad: true });
    const log = result.read("release.log");
    expect(log).toContain("Error: made-up mac compile failure");
    expect(result.read("mac.failed")).toBe(result.head);
    const mails = result.calls
      .split("\n")
      .filter((line) => line.startsWith("resend emails send"));
    expect(mails).toHaveLength(0);
  });

  it.concurrent("release-rollback-on-failed-probe: recovery verifies after a new image's health probe fails", async () => {
    const result = await release({ diverged: false, probeFails: true });
    expect(result.read("relay.rollbacks")).toBe("1");
    expect(result.read("relay.released")).not.toBe(result.head);
    expect(result.read("release.log")).toContain("restored and verified");
  });

  // Regression case: release-relay-probe-waits-for-wake (23 Dec 2026): the push relay's machine was asleep and leased by
  // the deploy, so one probe failed and a good image was rolled back before it ever started.
  it.concurrent("release-relay-probe-waits-for-wake: a relay still asleep after its deploy is probed again, not rolled back", async () => {
    const result = await release({ diverged: false, probesAsleep: 3 });
    expect(result.read("relay.released")).toBe(result.head);
    expect(result.read("relay.failed")).toBe("");
    expect(result.calls).not.toContain("--rollback");
  });
});

describe("release-blocked", () => {
  it.concurrent("release-failure-starts-one-repair: a failed release starts one repair builder with the failure", async () => {
    // regression case: release-failure-starts-one-repair
    const result = await release({
      diverged: false,
      deployFails: true,
      hasRepairAgent: true,
    });
    expect(result.calls).toContain(
      `repair-agent Unblock the push relay release at ${result.head.slice(0, SHORT_SHA)} | coordinate`
    );
    expect(result.calls).toContain("Fix it on main through a");
    expect(result.read("relay.repair-at")).not.toBe("");
    expect(result.read("release.log")).toContain(
      "relay repair builder started: thread-1"
    );
    const again = await release({
      diverged: false,
      deployFails: true,
      hasRepairAgent: true,
      repairAt: FIXTURE_NOW,
    });
    expect(again.read("relay.failed")).toBe(again.head);
    expect(again.calls).not.toContain("repair-agent");
  });

  it.concurrent("release-failure-starts-one-repair: a builder starts again once its 6 h are over", async () => {
    const later = await release({
      diverged: false,
      deployFails: true,
      hasRepairAgent: true,
      repairAt: FIXTURE_NOW - REPAIR_WINDOW_S,
    });
    expect(later.calls).toContain("repair-agent Unblock the push relay");
  });

  it.concurrent("release-recovery-failed-holds: a failed recovery holds every release of its lane until resume", async () => {
    // regression case: release-recovery-failed-holds
    const result = await release({
      diverged: false,
      deployFails: true,
      recoveryFails: true,
      hasWebToo: true,
    });
    expect(result.read("release.log")).toContain("web and after wait");
    expect(result.read("relay.recovery")).toContain("push relay: restoring");
    expect(result.calls).not.toContain("fly deploy apps/web-relay");
  });

  it.concurrent("release-hold-stops-everything: a held job releases nothing and says why", async () => {
    // regression case: release-hold-stops-everything
    const result = await release({ diverged: false, held: "main is broken" });
    expect(result.deployed).toBe(false);
    expect(result.read("relay.released")).not.toBe(result.head);
    expect(result.read("waiting")).toContain("held: main is broken");
  });
});
