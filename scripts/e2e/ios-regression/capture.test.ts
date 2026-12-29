import { describe, expect, test as it } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { exec } from "@life/server/src/core/proc";

import { testWorkspace } from "../../shared/test-workspace";
import {
  acquireSimulator,
  CleanupStack,
  expectedScreensFor,
  OWNERSHIP_MARKER,
  prepareOwnedOutputDir,
} from "./capture";

describe("capture failure-path cleanup", () => {
  it("runs cleanup handlers in LIFO order once even when one throws", async () => {
    const order: string[] = [];
    const stack = new CleanupStack();
    stack.add("first", () => {
      order.push("first");
    });
    stack.add("broken", () => {
      order.push("broken");
      throw new Error("boom");
    });
    stack.add("last", () => {
      order.push("last");
    });

    const errors = await stack.runAll();
    expect(order).toStrictEqual(["last", "broken", "first"]);
    expect(errors).toStrictEqual(["broken: boom"]);
    // Calling runAll a second time is idempotent.
    expect(await stack.runAll()).toStrictEqual(["broken: boom"]);
    expect(order).toStrictEqual(["last", "broken", "first"]);
  });

  it("runs late cleanups immediately when an in-flight acquisition settles after drain begins", async () => {
    const events: string[] = [];
    const stack = new CleanupStack();
    let releaseFirst!: () => void;
    stack.add(
      "slow-first",
      () =>
        new Promise<void>((resolve) => {
          events.push("drain-start");
          releaseFirst = () => {
            events.push("drain-end");
            resolve();
          };
        })
    );

    const draining = stack.runAll();
    // Simulate an in-flight simulator/worktree acquisition finishing after SIGINT triggered runAll().
    stack.add("late-sim", () => {
      events.push("late-sim-cleaned");
    });
    releaseFirst();

    const errors = await draining;
    expect(errors).toStrictEqual([]);
    expect(events).toContain("late-sim-cleaned");
  });

  it("aborts in-flight subprocesses via CleanupStack.signal when runAll is called", async () => {
    const stack = new CleanupStack();
    const start = performance.now();
    const child = exec(["sleep", "30"], {
      signal: stack.signal,
      timeout: 30_000,
    });
    await Bun.sleep(50);
    await stack.runAll();
    const res = await child;
    expect(res.code).not.toBe(0);
    expect(performance.now() - start).toBeLessThan(5000);
  });

  it("waits for delayed in-flight simulator acquisition and its removal cleanup plus lock release before runAll resolves", async () => {
    const events: string[] = [];
    const cleanup = new CleanupStack();
    let lockReleased = false;
    cleanup.add("sim-lane-lock", () => {
      lockReleased = true;
      events.push("lock-released");
    });

    let finishCreate!: (udid: string) => void;
    let finishRemove!: () => void;
    const deps = {
      bootAsync: () => {
        events.push("boot-should-not-run");
        return Promise.resolve("");
      },
      bootStatus: () => Promise.resolve(""),
      checkSimulatorCapacity: () => Promise.resolve(),
      cleanTestingClones: (name: string) => {
        events.push(`cleanClones:${name}`);
        return Promise.resolve();
      },
      clearStatusBar: () => Promise.resolve(),
      createSimulator: () =>
        new Promise<string>((resolve) => {
          finishCreate = resolve;
        }),
      grantAllPrivacy: () => Promise.resolve(),
      overrideStatusBar: () => Promise.resolve(""),
      removeDemoSimulator: (udid: string, ownsBoot: boolean) =>
        new Promise<void>((resolve) => {
          events.push(`remove-start:${udid}:ownsBoot=${ownsBoot}`);
          finishRemove = () => {
            events.push(`remove-done:${udid}`);
            resolve();
          };
        }),
      setAppearance: () => Promise.resolve(),
      showSoftwareKeyboard: () => Promise.resolve(""),
    };

    const acquiring = acquireSimulator(
      "visual-race",
      "iPhone-18-Pro",
      cleanup,
      deps
    );
    await Bun.sleep(10);

    let drainResolved = false;
    const drain = cleanup.runAll().then((errs) => {
      drainResolved = true;
      return errs;
    });
    await Bun.sleep(20);
    // runAll() MUST still be waiting for the in-flight createSimulator to settle.
    expect(drainResolved).toBe(false);

    finishCreate("SIM-RACE");
    await expect(acquiring).rejects.toThrow("Aborted before booting");
    await Bun.sleep(20);
    // runAll() MUST still be waiting for removeDemoSimulator to finish.
    expect(drainResolved).toBe(false);
    expect(events).toContain("remove-start:SIM-RACE:ownsBoot=false");

    finishRemove();
    const errors = await drain;
    expect(drainResolved).toBe(true);
    expect(errors).toStrictEqual([]);
    expect(lockReleased).toBe(true);
    expect(events).toStrictEqual([
      "remove-start:SIM-RACE:ownsBoot=false",
      "lock-released",
      "remove-done:SIM-RACE",
      "cleanClones:visual-race",
    ]);
  });

  it("refuses to delete unrelated files under a non-empty --out without ownership marker, and clears owned runs", () => {
    using dir = testWorkspace();
    const unrelatedOut = join(dir.path, "user-folder");
    mkdirSync(join(unrelatedOut, "shots/base"), { recursive: true });
    const keepFile = join(unrelatedOut, "shots/base/important.txt");
    writeFileSync(keepFile, "do not delete");

    expect(() => prepareOwnedOutputDir(unrelatedOut)).toThrow(OWNERSHIP_MARKER);
    expect(existsSync(keepFile)).toBe(true);
    expect(readFileSync(keepFile, "utf8")).toBe("do not delete");

    // A fresh or previously owned directory succeeds and clears stale shots on reuse.
    const ownedOut = join(dir.path, "owned-run");
    const first = prepareOwnedOutputDir(ownedOut);
    writeFileSync(join(first.baseShots, "stale.png"), "old");
    const second = prepareOwnedOutputDir(ownedOut);
    expect(existsSync(join(second.baseShots, "stale.png"))).toBe(false);
    expect(existsSync(join(ownedOut, OWNERSHIP_MARKER))).toBe(true);
  });

  it("deletes a newly created simulator without shutting down if boot fails", async () => {
    const events: string[] = [];
    const cleanup = new CleanupStack();
    const deps = {
      bootAsync: () => Promise.reject(new Error("boot failed")),
      bootStatus: () => Promise.resolve(""),
      checkSimulatorCapacity: () => Promise.resolve(),
      cleanTestingClones: (name: string) => {
        events.push(`cleanClones:${name}`);
        return Promise.resolve();
      },
      clearStatusBar: () => {
        events.push("clearStatusBar");
        return Promise.resolve({ code: 0, stderr: "", stdout: "" });
      },
      createSimulator: () => Promise.resolve("SIM-1"),
      grantAllPrivacy: () =>
        Promise.resolve({ code: 0, stderr: "", stdout: "" }),
      overrideStatusBar: () => Promise.resolve(""),
      removeDemoSimulator: (udid: string, ownsBoot: boolean) => {
        events.push(`remove:${udid}:ownsBoot=${ownsBoot}`);
        return Promise.resolve();
      },
      setAppearance: () => Promise.resolve({ code: 0, stderr: "", stdout: "" }),
      showSoftwareKeyboard: () => Promise.resolve(""),
    };

    await expect(
      acquireSimulator("visual-phone-test", "iPhone-18-Pro", cleanup, deps)
    ).rejects.toThrow("boot failed");
    await cleanup.runAll();
    expect(events).toStrictEqual([
      "remove:SIM-1:ownsBoot=false",
      "cleanClones:visual-phone-test",
    ]);
  });

  it("clears status bar, shuts down and deletes simulator if post-boot setup fails", async () => {
    const events: string[] = [];
    const cleanup = new CleanupStack();
    const deps = {
      bootAsync: () => Promise.resolve(""),
      bootStatus: () => Promise.resolve(""),
      checkSimulatorCapacity: () => Promise.resolve(),
      cleanTestingClones: (name: string) => {
        events.push(`cleanClones:${name}`);
        return Promise.resolve();
      },
      clearStatusBar: (udid: string) => {
        events.push(`clearStatusBar:${udid}`);
        return Promise.resolve({ code: 0, stderr: "", stdout: "" });
      },
      createSimulator: () => Promise.resolve("SIM-2"),
      grantAllPrivacy: () =>
        Promise.resolve({ code: 0, stderr: "", stdout: "" }),
      overrideStatusBar: () => Promise.reject(new Error("status_bar failed")),
      removeDemoSimulator: (udid: string, ownsBoot: boolean) => {
        events.push(`remove:${udid}:ownsBoot=${ownsBoot}`);
        return Promise.resolve();
      },
      setAppearance: () => Promise.resolve({ code: 0, stderr: "", stdout: "" }),
      showSoftwareKeyboard: () => Promise.resolve(""),
    };

    await expect(
      acquireSimulator("visual-phone-test", "iPhone-18-Pro", cleanup, deps)
    ).rejects.toThrow("status_bar failed");
    await cleanup.runAll();
    expect(events).toStrictEqual([
      "clearStatusBar:SIM-2",
      "remove:SIM-2:ownsBoot=true",
      "cleanClones:visual-phone-test",
    ]);
  });

  it("computes exact expected screen lists for catalog, flows and Duo poses", () => {
    expect(expectedScreensFor({ duoPoses: [], only: "catalog" })).toHaveLength(
      16
    );
    expect(expectedScreensFor({ duoPoses: [], only: "flows" })).toHaveLength(
      57
    );
    expect(
      expectedScreensFor({
        duoPoses: ["folded", "open-sideways", "open-upright"],
      })
    ).toHaveLength(100);
  });
});
