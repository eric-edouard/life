import { describe, expect, test as it } from "bun:test";

import { exec } from "@life/server/src/core/proc";

import { acquireSimulator, CleanupStack, expectedScreensFor } from "./capture";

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

  it("cleans up a simulator acquired right as a signal starts draining", async () => {
    const events: string[] = [];
    const cleanup = new CleanupStack();
    let finishCreate!: (udid: string) => void;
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
      removeDemoSimulator: (udid: string, ownsBoot: boolean) => {
        events.push(`remove:${udid}:ownsBoot=${ownsBoot}`);
        return Promise.resolve();
      },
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
    const drain = cleanup.runAll();
    finishCreate("SIM-RACE");
    await expect(acquiring).rejects.toThrow("Aborted before booting");
    await drain;
    // Wait a tick for the late cleanup microtask if it ran after drain finished.
    await Bun.sleep(20);
    expect(events).toStrictEqual([
      "remove:SIM-RACE:ownsBoot=false",
      "cleanClones:visual-race",
    ]);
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
      11
    );
    expect(
      expectedScreensFor({
        duoPoses: ["folded", "open-sideways", "open-upright"],
      })
    ).toHaveLength(36);
  });
});
