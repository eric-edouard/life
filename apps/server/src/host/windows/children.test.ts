import { describe, expect, it, test } from "bun:test";

import { clock } from "../../core/clock";
import { logEvents, logFileOf } from "../../core/log";
import {
  containmentLineOf,
  containOrEnd,
  openInBrowser,
  REFUSED_HELPER,
  runHelperOf,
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
      (p) => process.kill(p)
    );
  }, helperCommand);
  const lines: string[] = [];
  const result = await run([], undefined, (line) => lines.push(line));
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
  const result = await run([], undefined, (line) => lines.push(line));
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
});
