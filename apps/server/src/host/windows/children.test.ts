import { describe, expect, it, test } from "bun:test";

import {
  containmentLineOf,
  containOrEnd,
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
