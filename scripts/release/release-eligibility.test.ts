import { describe, expect, test as it } from "bun:test";

import { FIXTURE_NOW, release } from "./release-main-fixture";

/** The tick's waits, in seconds: a quiet main, and the most any due work waits under a stream of landings. */
const QUIET_S = 600;
const STARVE_S = 900;
const MAC_HOLD_S = 900;
/** Just past the least time between two phone builds. */
const PAST_PHONE_SPACING_S = 901;
/** The fixture's build-and-swap stub ran (not merely named in the tick's pgrep). */
const SWAP_RAN = /^build-and-swap /mu;

describe("release-eligibility", () => {
  it.concurrent("release-main-refuses-non-ff: a checkout that is not on main or does not fast-forward to it releases nothing and exits 1", async () => {
    // regression case: release-main-refuses-non-ff
    const result = await release({ diverged: true });
    expect(result.code).toBe(1);
    expect(result.deployed).toBe(false);
    expect(result.read("ff.failed")).toBe(result.head);
    expect(result.read("release.log")).toContain(
      "is not on main or does not fast-forward to it"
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
    expect(result.calls).toContain("release-check");
  });

  it.concurrent("release-installs-deps-before-checks: release-main runs frozen bun install before release checks and blocks deploy if install fails", async () => {
    // regression case: release-installs-deps-before-checks
    const ok = await release({ diverged: false });
    expect(ok.code).toBe(0);
    const installAt = ok.calls.indexOf(
      "bun install --frozen-lockfile --ignore-scripts"
    );
    const checkAt = ok.calls.indexOf("scripts/e2e/nightly-qa.ts release-check");
    expect(installAt).toBeGreaterThan(-1);
    expect(checkAt).toBeGreaterThan(installAt);

    const failed = await release({ diverged: false, installFails: true });
    expect(failed.deployed).toBe(false);
    expect(failed.calls).not.toContain("release-check");
    expect(failed.read("waiting")).toContain("release checks failed");
  });
});

describe("release-mac-hold", () => {
  it.concurrent("release-mac-busy-retries: an open agent turn holds the Mac swap without marking it failed", async () => {
    // regression case: release-mac-busy-retries
    const result = await release({ diverged: false, macBusy: true });
    expect(result.calls).toMatch(SWAP_RAN);
    expect(result.read("mac.failed")).toBe("");
    expect(result.read("mac.released")).not.toBe(result.head);
    expect(Number(result.read("mac.busy-at"))).toBeGreaterThan(0);
    expect(result.read("release.log")).toContain(
      "mac waits for open agent turns"
    );
    expect(result.read("relay.released")).toBe(result.head);
  });

  it.concurrent("swap-cuts-the-night: a running night holds the Mac swap without marking it failed", async () => {
    const result = await release({ diverged: false, macEnds: "NIGHT_BUSY" });
    expect(result.read("mac.failed")).toBe("");
    expect(result.read("mac.released")).not.toBe(result.head);
    expect(Number(result.read("mac.busy-at"))).toBeGreaterThan(0);
    expect(result.read("release.log")).toContain("mac waits for the night");
  });

  it.concurrent("release-mac-busy-retries: a held Mac is not rebuilt for 15 min, then tried again", async () => {
    const now = FIXTURE_NOW;
    const held = await release({
      diverged: false,
      macBusy: true,
      macBusyAt: now,
    });
    expect(held.calls).not.toMatch(SWAP_RAN);
    expect(held.read("waiting")).toContain("mac waits for open agent turns");
    expect(held.read("relay.released")).toBe(held.head);
    const again = await release({
      diverged: false,
      macBusy: true,
      macBusyAt: now - MAC_HOLD_S,
    });
    expect(again.calls).toMatch(SWAP_RAN);
  });

  // Regression case: release-mac-parked (26 Dec 2026): a Mac parked for migration has its helpers stopped, so swapping
  // failed health + rollback recovery and held the computer lane.
  it.concurrent("release-mac-parked: a parked Mac waits without failing or blocking relays, and now mac refuses cleanly", async () => {
    const parked = await release({
      diverged: false,
      macEnds: "SWAP_OK",
      macParked: true,
    });
    expect(parked.calls).not.toMatch(SWAP_RAN);
    expect(parked.read("mac.failed")).toBe("");
    expect(parked.read("mac.recovery")).toBe("");
    expect(parked.read("mac.released")).not.toBe(parked.head);
    expect(parked.read("waiting")).toContain("parked for migration");
    expect(parked.read("relay.released")).toBe(parked.head);
    const asked = await parked.run("now", "mac");
    expect(asked.code).toBe(1);
    expect(asked.stdout).toContain("parked for migration");

    const midBuild = await release({
      diverged: false,
      macEnds: "SWAP_PARKED",
    });
    expect(midBuild.calls).toMatch(SWAP_RAN);
    expect(midBuild.read("mac.failed")).toBe("");
    expect(midBuild.read("mac.recovery")).toBe("");
    expect(midBuild.read("mac.released")).not.toBe(midBuild.head);
    expect(midBuild.read("release.log")).toContain("parked for migration");
    expect(midBuild.read("relay.released")).toBe(midBuild.head);
  });
});

describe("release-mac-queued", () => {
  // Regression case: release-mac-queued-is-no-failure (23 Dec 2026): Life.app's build waits behind the Mac's one heavy job.
  const waiting = "[heavy] waiting (lane=mac, slots=1, slot=check.lock)";

  it.concurrent("release-mac-queued-is-no-failure: time spent only in the heavy queue is a wait, tried again later", async () => {
    const result = await release({ diverged: false, macTimesOut: [waiting] });
    expect(result.read("mac.failed")).toBe("");
    expect(Number(result.read("mac.busy-at"))).toBeGreaterThan(0);
    expect(result.read("release.log")).toContain(
      "mac waits for the Mac's heavy job"
    );
    expect(result.read("relay.released")).toBe(result.head);
  });

  it.concurrent("release-mac-queued-is-no-failure: a build that started and then hung still fails", async () => {
    const result = await release({
      diverged: false,
      macTimesOut: [waiting, "[0.6s] resources"],
    });
    expect(result.read("mac.failed")).toBe(result.head);
    expect(result.read("mac.busy-at")).toBe("");
  });
});

describe("release-cadence", () => {
  it.concurrent("release-batches-quiet-main: a landing under 10 min old waits", async () => {
    const now = FIXTURE_NOW;
    const result = await release({
      diverged: false,
      seenAt: now - QUIET_S + 60,
    });
    expect(result.deployed).toBe(false);
    expect(result.read("waiting")).toContain("main moved under 10 min ago");
    expect(Number(result.read("due.since"))).toBeGreaterThanOrEqual(now);
  });

  it.concurrent("release-never-starves: work due just under 15 min still waits while main keeps moving", async () => {
    const now = FIXTURE_NOW;
    const justUnder = now - STARVE_S + 1;
    const held = await release({
      diverged: false,
      seenAt: now,
      dueSince: justUnder,
    });
    expect(held.deployed).toBe(false);
    expect(held.read("waiting")).toContain("main moved under 10 min ago");
    expect(Number(held.read("due.since"))).toBe(justUnder);
  });

  it.concurrent("release-never-starves: work due for 15 min is released while main keeps moving", async () => {
    // regression case: release-never-starves
    const now = FIXTURE_NOW;
    const result = await release({
      diverged: false,
      seenAt: now,
      dueSince: now - STARVE_S,
    });
    expect(result.deployed).toBe(true);
    expect(result.read("relay.released")).toBe(result.head);
    expect(result.read("due.since")).toBe("");
  });
});

describe("release-phone-spacing", () => {
  it.concurrent("release-phone-spacing-held-early: a phone build within 15 min is held before any check or build", async () => {
    const now = FIXTURE_NOW;
    const result = await release({
      diverged: false,
      lane: "phone",
      phoneAt: now,
    });
    expect(result.calls).not.toContain("install:phone");
    expect(result.read("phone.failed")).toBe("");
    expect(result.read("phone.released")).not.toBe(result.head);
    expect(result.read("phone.waiting")).toContain("phone waits 15 min");
  });

  it.concurrent("release-phone-spacing-released: a phone build from over 15 min ago no longer holds the next one", async () => {
    const result = await release({
      diverged: false,
      lane: "phone",
      phoneAt: FIXTURE_NOW - PAST_PHONE_SPACING_S,
    });
    expect(result.read("phone.failed")).toBe("");
    expect(result.read("phone.released")).toBe(result.head);
  });

  it.concurrent("release-phone-offline-waits: with this Mac offline in Tailscale the phone waits unbuilt and unfailed", async () => {
    // regression case: release-phone-offline-waits
    const phoneAt = FIXTURE_NOW - PAST_PHONE_SPACING_S;
    const [offline, online] = await Promise.all([
      release({
        diverged: false,
        lane: "phone",
        phoneAt,
        tailscaleOnline: false,
      }),
      release({
        diverged: false,
        lane: "phone",
        phoneAt,
        tailscaleOnline: true,
      }),
    ]);
    expect(offline.calls).not.toContain("install:phone");
    expect(offline.read("phone.failed")).toBe("");
    expect(offline.read("phone.released")).not.toBe(offline.head);
    expect(offline.read("phone.waiting")).toContain("offline in Tailscale");
    expect(online.read("phone.released")).toBe(online.head);
  });

  it.concurrent("release-phone-offline-waits: Tailscale lost during the build holds nothing once the previous download is back, and still holds without one", async () => {
    // regression case: release-phone-offline-waits
    const phoneAt = FIXTURE_NOW - PAST_PHONE_SPACING_S;
    const [restored, lost] = await Promise.all(
      (["previous restored", "no previous"] as const).map((phoneCutOff) =>
        release({
          diverged: false,
          lane: "phone",
          phoneAt,
          phoneCutOff,
          tailscaleOnline: true,
        })
      )
    );
    expect(restored?.calls).toContain("install:phone");
    expect(restored?.read("release.log")).toContain(
      "went offline in Tailscale"
    );
    expect(restored?.read("phone.failed")).toBe("");
    expect(restored?.read("phone.released")).not.toBe(restored?.head);
    expect(restored?.read("phone.recovery")).toBe("");
    expect(lost?.read("phone.failed")).toBe(lost?.head);
    expect(lost?.read("phone.recovery")).toContain("restoring");
  });

  it.concurrent("release-phone-skips-quiet: while main keeps moving the phone is built, and the computer lane keeps its 15 min clock", async () => {
    const dueSince = FIXTURE_NOW - QUIET_S;
    const result = await release({
      diverged: false,
      dueSince,
      lane: "phone",
      phoneAt: FIXTURE_NOW - PAST_PHONE_SPACING_S,
      seenAt: FIXTURE_NOW,
    });
    expect(result.read("phone.released")).toBe(result.head);
    expect(result.deployed).toBe(false);
    expect(Number(result.read("due.since"))).toBe(dueSince);
    await result.run("tick");
    expect(result.read("relay.released")).not.toBe(result.head);
    expect(result.read("waiting")).toContain("main moved under 10 min ago");
  });
});

describe("release-phone-build", () => {
  it.concurrent("release-phone-failed-spacing: a failed phone build holds the next one for 15 min too", async () => {
    // regression case: release-phone-failed-spacing
    const result = await release({
      diverged: false,
      lane: "phone",
      phoneAt: 1,
      phoneFails: true,
    });
    expect(result.read("phone.failed")).toBe(result.head);
    expect(result.read("phone.released")).not.toBe(result.head);
    expect(Number(result.read("phone.at"))).toBe(FIXTURE_NOW);
  });

  it.concurrent("release-phone-notes-dash-list: a what's-new list starting with a dash still builds the phone", async () => {
    // regression case: release-phone-notes-dash-list
    const result = await release({
      diverged: false,
      lane: "phone",
      phoneAt: 1,
      whatsNew: "- Faster replies",
    });
    expect(result.calls).toContain(
      "install:phone --delivery ota --compile-on github --notes=- Faster replies"
    );
    expect(result.read("phone.failed")).toBe("");
    expect(result.read("phone.released")).toBe(result.head);
  });

  it.concurrent("release-phone-keeps-username: the phone build sees the user's name, which XcodeGen needs", async () => {
    // regression case: release-phone-keeps-username
    const result = await release({
      diverged: false,
      lane: "phone",
      phoneAt: 1,
    });
    expect(result.read("phone.failed")).toBe("");
    expect(result.read("phone.released")).toBe(result.head);
  });

  it.concurrent("release-big-diff-releases: a landing too big for a pipe still releases what it touches", async () => {
    // regression case: release-big-diff-releases
    const result = await release({ diverged: false, bigDiff: true });
    expect(result.deployed).toBe(true);
    expect(result.read("relay.released")).toBe(result.head);
  });
});
