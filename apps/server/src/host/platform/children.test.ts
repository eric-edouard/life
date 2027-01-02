import { describe, expect, it, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { clock } from "../../core/clock";
import { logEvents, logFileOf } from "../../core/log";
import {
  containmentLineOf,
  containOrEnd,
  openInBrowser,
  REFUSED_HELPER,
  runHelperOf,
  stopChild,
} from "./children";
import type { Containment } from "./job-object";

// The Windows host's processes in the supervisor's job (`children.ts`): one the job refused is ended, never left to
// outlive the supervisor; setup's helper commands go in the job like the children. The job itself is a fake here.

test("a process the job refused is ended at once; one in the job, or with no job at all, is left running", () => {
  const ended: number[] = [];
  const end = (pid: number) => {
    ended.push(pid);
  };
  const answers: Containment[] = ["contained", "no job", "refused"];
  expect(answers.map((a, i) => containOrEnd(10 + i, () => a, end))).toEqual(
    answers
  );
  expect(ended).toEqual([12]);
});

test("a child's log says why it stopped, or that it may outlive a crash; one in the job says nothing", () => {
  const at = "2026-03-04T05:06:07.000Z";
  expect(containmentLineOf("contained", at)).toBeUndefined();
  expect(containmentLineOf("no job", at)).toContain("may outlive a crash");
  expect(containmentLineOf("refused", at)).toContain(
    "stopped, started again after the delay"
  );
});

/** A helper command that answers a line and waits: a sign-in still under way. */
const helperCommand = () => [
  process.execPath,
  "-e",
  'console.log("step one"); await Bun.sleep(20000)',
];

test("setup's helper commands go in the job; one the job refused is stopped before it does anything, said as setup's error", async () => {
  const asked: number[] = [];
  const run = runHelperOf((pid) => {
    asked.push(pid);
    return containOrEnd(
      pid,
      () => "refused",
      (p) => {
        process.kill(p);
      }
    );
  }, helperCommand);
  const lines: string[] = [];
  const result = await run([], undefined, (line) => {
    lines.push(line);
  });
  expect(asked.length).toBe(1);
  expect(result).toEqual({ code: 1, error: REFUSED_HELPER });
  expect(lines).toEqual([]);
});

test("a helper command in the job runs to its end, its lines handed on as they come", async () => {
  const asked: number[] = [];
  const run = runHelperOf(
    (pid) => {
      asked.push(pid);
      return "contained";
    },
    () => [process.execPath, "-e", 'console.log("linked")']
  );
  const lines: string[] = [];
  const result = await run([], undefined, (line) => {
    lines.push(line);
  });
  expect(asked.length).toBe(1);
  expect(result).toEqual({ code: 0 });
  expect(lines).toEqual(["linked"]);
});

describe("setup helper cancellation", (): void => {
  it("aborting a running setup helper terminates it cleanly", async (): Promise<void> => {
    const controller = new AbortController();
    const run = runHelperOf(() => "contained", helperCommand);
    const lines: string[] = [];
    const result = await run(
      [],
      undefined,
      (line) => {
        lines.push(line);
        if (line === "step one") {
          controller.abort();
        }
      },
      controller.signal
    );
    expect(lines).toStrictEqual(["step one"]);
    expect(result.error).toBe("Cancelled.");
    expect(result.code).not.toBe(0);
  });
});

describe("openInBrowser", () => {
  test("returns true on clean launch, false with scrubbed error on blocked launch, and falls back when PowerShell throws", async () => {
    const secretUrl = "http://127.0.0.1:41234/#very-secret-key";
    expect(await openInBrowser("file:///C:/bad.exe")).toBe(false);
    expect(await openInBrowser(secretUrl, () => Promise.resolve(0))).toBe(true);

    // Non-zero exit (e.g. blocked browser / MessageBox shown) does not invoke explorer fallback and never logs the key.
    let fallbackCalled = 0;
    expect(
      await openInBrowser(
        secretUrl,
        () => Promise.resolve(1),
        () => {
          fallbackCalled += 1;
          return Promise.resolve(0);
        }
      )
    ).toBe(false);
    expect(fallbackCalled).toBe(0);
    const lastBlocked = logEvents(
      logFileOf(clock().toISOString()),
      "run.error"
    ).findLast((e) => e.step === "windows.open-browser");
    expect(lastBlocked?.error).toContain("exit 1");
    expect(JSON.stringify(lastBlocked)).not.toContain("very-secret-key");

    // PowerShell unavailable (throws): falls back to explorer.exe, treating explorer's typical exit 1 as opened.
    const fallbackTargets: string[] = [];
    expect(
      await openInBrowser(
        secretUrl,
        () => Promise.reject(new Error(`spawn failed ${secretUrl}`)),
        (target) => {
          fallbackTargets.push(target);
          return Promise.resolve(1);
        }
      )
    ).toBe(true);
    expect(fallbackTargets).toEqual([secretUrl]);

    // Both PowerShell and explorer fail: returns false and keeps the URL out of logs.
    expect(
      await openInBrowser(
        secretUrl,
        () => Promise.reject(new Error(`spawn failed ${secretUrl}`)),
        () => Promise.reject(new Error(`explorer failed ${secretUrl}`))
      )
    ).toBe(false);
    const lastBoth = logEvents(
      logFileOf(clock().toISOString()),
      "run.error"
    ).findLast((e) => e.step === "windows.open-browser");
    expect(JSON.stringify(lastBoth)).not.toContain("very-secret-key");
  });

  test("open-page.ps1 never blocks on MessageBox and openInBrowser enforces a bounded timeout", async () => {
    const ps1 = readFileSync(join(import.meta.dir, "open-page.ps1"), "utf8");
    expect(ps1).not.toContain("MessageBox");
    expect(ps1).not.toContain("Windows.Forms");

    const url = "http://127.0.0.1:41234/#secret";
    const never = () =>
      new Promise<number>(() => {
        // Intentionally never settles to verify timeout enforcement.
      });
    expect(await openInBrowser(url, never, undefined, 40)).toBe(false);
    expect(
      await openInBrowser(
        url,
        () => Promise.reject(new Error("no ps")),
        never,
        40
      )
    ).toBe(false);
  });
});

describe("stopChild", () => {
  const refusal =
    "ERROR: The process with PID 5164 (child process of PID 1252) could not be terminated.";
  /** `taskkill`'s answers in order (the last one repeats), and when each pid still running goes. */
  const stop = (
    answers: { code: number | null; errors?: string }[],
    goneAt: Record<number, number> = {}
  ) => {
    let at = 0;
    let asked = 0;
    const run = () =>
      stopChild(
        { pid: 9164 },
        {
          isAlive: (pid) => at < (goneAt[pid] ?? 0),
          kill: (pid) => {
            expect(pid).toBe(9164);
            const answer = answers[Math.min(asked, answers.length - 1)];
            asked += 1;
            return { code: answer?.code ?? null, errors: answer?.errors ?? "" };
          },
          now: () => at,
          sleep: (ms) => {
            at += ms;
          },
        }
      );
    return { asked: () => asked, at: () => at, run };
  };

  it("takes a helper that was already ending as stopped once it is gone", () => {
    // regression case: windows-update-abandoned-by-ending-helper
    const ending = stop([{ code: 255, errors: refusal }, { code: 128 }], {
      5164: 700,
    });
    ending.run();
    expect(ending.at()).toBeGreaterThanOrEqual(700);
  });

  it("never waits for itself when the refusal is about its own direct child", () => {
    const direct = stop(
      [
        {
          code: 255,
          errors: `ERROR: The process with PID 9164 (child process of PID ${process.pid}) could not be terminated.`,
        },
        { code: 128 },
      ],
      { 9164: 200, [process.pid]: Number.POSITIVE_INFINITY }
    );
    direct.run();
    expect(direct.at()).toBe(200);
  });

  it("refuses a survivor named by an answer that says the tree was gone", () => {
    const survivor = stop([{ code: 128, errors: refusal }], {
      5164: Number.POSITIVE_INFINITY,
    });
    expect(survivor.run).toThrow("5164");
  });

  it("asks once when the tree ended or was gone already", () => {
    for (const code of [0, 128]) {
      const stopped = stop([{ code }]);
      stopped.run();
      expect(stopped.asked()).toBe(1);
    }
  });

  it("refuses when a helper outlives its parent, even once taskkill finds no tree", () => {
    const survivor = stop([{ code: 255, errors: refusal }, { code: 128 }], {
      5164: Number.POSITIVE_INFINITY,
    });
    expect(survivor.run).toThrow("5164");
    expect(survivor.at()).toBeLessThan(6000);
  });

  it("refuses when taskkill keeps failing without naming anyone", () => {
    expect(stop([{ code: null }]).run).toThrow("timeout");
    expect(stop([{ code: 1, errors: "Access is denied." }]).run).toThrow(
      "Access is denied."
    );
  });
});
