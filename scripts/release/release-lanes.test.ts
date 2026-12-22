import { describe, expect, test as it } from "bun:test";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import process from "node:process";

import { FIXTURE_NOW, release } from "./release-main-fixture";

const SPACING_S = 900;
const SWAPS = /^build-and-swap /gmu;
const PHONE_BUILD =
  "/made-up/bun /made-up/life/scripts/release/install-phone-ota.ts --compile-on github";

const swapsIn = (calls: string): number => calls.match(SWAPS)?.length ?? 0;

/** A lock held by a live process: this test. */
const holdLock = async (state: string, name: string): Promise<void> => {
  await mkdir(join(state, name));
  await writeFile(join(state, name, "pid"), `${process.pid}\n`);
};

describe("release-lanes", () => {
  it.concurrent("release-mac-beside-phone: the Mac is released while an iPhone build runs", async () => {
    // regression case: release-mac-beside-phone
    const result = await release({
      before: ({ state }) => holdLock(state, "phone.lock"),
      diverged: false,
      macEnds: "SWAP_OK",
      running: PHONE_BUILD,
    });
    expect(result.read("mac.released")).toBe(result.head);
    expect(result.read("relay.released")).toBe(result.head);
  });

  it.concurrent("release-lane-guards: a lane waits beside its own kind of build, never for a shell or test that names it", async () => {
    const tick = (running: string, lane?: "phone") =>
      release({
        diverged: false,
        lane,
        macEnds: "SWAP_OK",
        phoneAt: 1,
        running,
      });
    const [macBuild, phoneBuild, shell, tests] = await Promise.all([
      tick("zsh tools/build-and-swap.sh abc"),
      tick(PHONE_BUILD, "phone"),
      tick("/bin/zsh -c pgrep -f tools/build-and-swap.sh"),
      tick("bun test scripts/release/install-phone-ota.test.ts", "phone"),
    ]);
    expect(macBuild.read("waiting")).toContain("another computer release");
    expect(phoneBuild.read("phone.waiting")).toContain("another phone release");
    expect(shell.read("mac.released")).toBe(shell.head);
    expect(tests.read("phone.released")).toBe(tests.head);
  });

  it.concurrent("release-lanes-share-checkout: the phone waits while the computer lane holds the checkout, then frees it", async () => {
    const [held, free] = await Promise.all([
      release({
        before: ({ state }) => holdLock(state, "lock"),
        diverged: false,
        lane: "phone",
        phoneAt: 1,
      }),
      release({ diverged: false, lane: "phone", phoneAt: 1 }),
    ]);
    expect(held.calls).not.toContain("install:phone");
    expect(held.read("phone.waiting")).toContain("using the checkout");
    expect(held.read("lock/pid")).toBe(String(process.pid));
    expect(free.read("phone.released")).toBe(free.head);
    expect(free.read("lock/pid")).toBe("");
    expect(free.read("phone.lock/pid")).toBe("");
  });

  it.concurrent("release-phone-recovery-spares-mac: a failed iPhone recovery holds the phone lane alone", async () => {
    // regression case: release-phone-recovery-spares-mac
    const result = await release({
      diverged: false,
      lane: "phone",
      macEnds: "SWAP_OK",
      phoneAt: 1,
      phoneCutOff: "no previous",
      tailscaleOnline: true,
    });
    expect(result.read("phone.recovery")).toContain("restoring");
    await result.run("tick", "phone");
    expect(result.read("phone.waiting")).toContain("held: iPhone download");
    await result.run("tick");
    expect(result.read("mac.released")).toBe(result.head);
  });
});

describe("release-now-mac", () => {
  it.concurrent("release-now-mac: an asked Mac update skips the rest for the Mac alone, and is dropped once released", async () => {
    const result = await release({
      diverged: false,
      dueSince: FIXTURE_NOW,
      macEnds: "SWAP_OK",
      seenAt: FIXTURE_NOW,
    });
    expect(result.read("mac.released")).not.toBe(result.head);
    const asked = await result.run("now", "mac");
    expect(asked.code).toBe(0);
    expect(result.read("mac.now")).toBe(result.head);
    expect(result.callsNow()).toContain("launchctl kickstart gui/");
    expect(result.callsNow()).not.toContain("kickstart -k");
    await result.run("tick");
    expect(result.read("mac.released")).toBe(result.head);
    expect(result.read("relay.released")).not.toBe(result.head);
    expect(Number(result.read("due.since"))).toBe(FIXTURE_NOW);
    await result.run("tick");
    expect(result.read("mac.now")).toBe("");
    expect((await result.run("now", "mac")).stdout).toContain("already has");
  });

  it.concurrent("release-now-mac: at most one asked swap every 15 min, and a busy turn keeps the request", async () => {
    const asked = (swapAt: number) =>
      release({
        before: async ({ head, state }) => {
          await writeFile(join(state, "mac.now"), `${head}\n`);
          await writeFile(join(state, "mac.swap-at"), `${swapAt}\n`);
        },
        diverged: false,
        dueSince: FIXTURE_NOW,
        macBusy: true,
        seenAt: FIXTURE_NOW,
      });
    const [soon, later] = await Promise.all([
      asked(FIXTURE_NOW - SPACING_S + 1),
      asked(FIXTURE_NOW - SPACING_S),
    ]);
    expect(swapsIn(soon.calls)).toBe(0);
    expect(swapsIn(later.calls)).toBe(1);
    for (const result of [soon, later]) {
      expect(result.read("mac.now")).toBe(result.head);
    }
  });

  it.concurrent("release-now-mac: held or failed at that commit, it asks nothing and says why", async () => {
    const result = await release({
      diverged: false,
      macEnds: "SWAP_ROLLBACK_OK previous 0.0.1",
    });
    const failed = await result.run("now", "mac");
    expect(failed.code).toBe(1);
    expect(failed.stdout).toContain("failed");
    await result.run("hold", "mac", "a made-up test");
    const held = await result.run("now", "mac");
    expect(held.code).toBe(1);
    expect(held.stdout).toContain("a made-up test");
    expect(result.read("mac.now")).toBe("");
  });
});

describe("release-mac-pause", () => {
  it.concurrent("release-mac-pause: a paused Mac leaves the relay releasing, survives a bare resume and a phone recovery's", async () => {
    // regression case: release-mac-pause
    const result = await release({
      before: ({ state }) => writeFile(join(state, "mac.hold"), "a test\n"),
      diverged: false,
      macEnds: "SWAP_OK",
    });
    expect(swapsIn(result.calls)).toBe(0);
    expect(result.read("relay.released")).toBe(result.head);
    expect(result.read("mac.released")).not.toBe(result.head);
    await result.run("resume", "phone", "recovery");
    expect((await result.run("resume")).stdout).toContain("mac stays held");
    await result.run("tick");
    expect(swapsIn(result.callsNow())).toBe(0);
  });

  it.concurrent("release-mac-resume: main comes back at a head it already released, once", async () => {
    // regression case: release-mac-resume
    const result = await release({
      before: async ({ head, state }) => {
        await writeFile(join(state, "mac.hold"), "a test\n");
        await writeFile(join(state, "mac.released"), `${head}\n`);
      },
      diverged: false,
      macEnds: "SWAP_OK",
      seenAt: FIXTURE_NOW,
    });
    await result.run("resume", "mac");
    await result.run("tick");
    await result.run("tick");
    expect(swapsIn(result.callsNow())).toBe(1);
  });

  it.concurrent("release-mac-resume: a swap that fails after a resume is not tried again at that head", async () => {
    const result = await release({
      before: ({ state }) => writeFile(join(state, "mac.hold"), "a test\n"),
      diverged: false,
      macEnds: "SWAP_ROLLBACK_OK previous 0.0.1",
    });
    await result.run("resume", "mac");
    await result.run("tick");
    await result.run("tick");
    expect(swapsIn(result.callsNow())).toBe(1);
    expect(result.read("mac.failed")).toBe(result.head);
  });

  it.concurrent("release-hold-stops-a-build: a build the hold stopped is a wait, with no failure, mail or repair", async () => {
    const result = await release({
      diverged: false,
      hasRepairAgent: true,
      macEnds: "SWAP_HELD",
    });
    expect(result.read("mac.failed")).toBe("");
    expect(result.calls).not.toContain("repair-agent");
    expect(result.calls).not.toContain("resend");
  });
});

describe("release-shared-checkout", () => {
  it.concurrent("release-checkout-locked-waits: another agent's git holding the checkout is a wait, not a failure", async () => {
    // regression case: release-checkout-locked-waits
    const result = await release({
      before: ({ state }) =>
        writeFile(join(state, "../repo/.git/index.lock"), ""),
      diverged: false,
      hasRepairAgent: true,
    });
    expect(result.code).toBe(0);
    expect(result.read("ff.failed")).toBe("");
    expect(result.read("waiting")).toContain("could not move");
    expect(result.calls).not.toContain("repair-agent");
  });
});

describe("release-install", () => {
  it.concurrent("release-install-lanes: both lanes get their agent, and a running lane is never stopped", async () => {
    const result = await release({ diverged: false });
    const installed = await result.run("install", "owner@example.invalid");
    expect(installed.code).toBe(0);
    expect(result.callsNow()).toContain("life-release-phone.plist");
    const agent = "../Library/LaunchAgents/com.ericedouard.life-release";
    expect(result.read(`${agent}.plist`)).toContain("<string>tick</string></");
    expect(result.read(`${agent}-phone.plist`)).toContain(
      "<string>tick</string><string>phone</string></"
    );
  });
});
