import { describe, expect, test as it } from "bun:test";

import { acquireSimulator, CleanupStack } from "./capture";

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
});
