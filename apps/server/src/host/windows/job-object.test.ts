import type { Pointer } from "bun:ffi";
import { expect, test } from "bun:test";
import type { JobKernel } from "./job-object";
import {
  ASSIGN_ACCESS,
  EXTENDED_LIMIT_SIZE,
  jobOf,
  KILL_ON_JOB_CLOSE,
  killOnCloseLimitsOf,
  LIMIT_FLAGS_AT,
} from "./job-object";

// The supervisor's job object (`job-object.ts`): its children end with it however it ends. kernel32 is Windows'; here
// a fake records each call, so what the job is made with and what each child's handle goes through is checked anywhere.

const handle = (n: number) => n as Pointer;
const JOB = handle(100);

/** A kernel32 that records its calls; `refuse` names the one call that fails. */
function fakeKernel(refuse?: keyof JobKernel) {
  const calls: string[] = [];
  let made = 0;
  const kernel: JobKernel = {
    assign: (job, process) => {
      calls.push(`assign ${job} ${process}`);
      return refuse !== "assign";
    },
    close: (h) => {
      calls.push(`close ${h}`);
    },
    create: () => {
      made += 1;
      calls.push("create");
      return refuse === "create" ? null : JOB;
    },
    open: (pid) => {
      calls.push(`open ${pid}`);
      return refuse === "open" ? null : handle(pid + 1000);
    },
    setLimits: (job, info) => {
      const flags = new DataView(info.buffer).getUint32(LIMIT_FLAGS_AT, true);
      calls.push(`limits ${job} ${info.byteLength} ${flags}`);
      return refuse !== "setLimits";
    },
  };
  return { calls, kernel, made: () => made };
}

test("the job is made once, kill-on-close, and each child goes in it with its handle closed after", () => {
  const { calls, kernel, made } = fakeKernel();
  const job = jobOf(() => kernel);
  expect(job.add(7)).toBe("contained");
  expect(job.add(8)).toBe("contained");
  expect(made()).toBe(1);
  expect(calls).toEqual([
    "create",
    `limits 100 ${EXTENDED_LIMIT_SIZE} ${KILL_ON_JOB_CLOSE}`,
    "open 7",
    "assign 100 1007",
    "close 1007",
    "open 8",
    "assign 100 1008",
    "close 1008",
  ]);
  // The job's own handle is never closed: closing it would end every child.
  expect(calls).not.toContain("close 100");
});

test("the limits are JOBOBJECT_EXTENDED_LIMIT_INFORMATION with only kill-on-close set", () => {
  const info = killOnCloseLimitsOf();
  expect(info.byteLength).toBe(144);
  expect(KILL_ON_JOB_CLOSE).toBe(0x20_00);
  // LimitFlags, little-endian, after the two LARGE_INTEGER time limits; every other byte zero.
  expect([...info.subarray(16, 20)]).toEqual([0x00, 0x20, 0x00, 0x00]);
  expect(info.reduce((sum, b) => sum + b, 0)).toBe(0x20);
  // PROCESS_SET_QUOTA | PROCESS_TERMINATE: what AssignProcessToJobObject needs, nothing more.
  expect(ASSIGN_ACCESS).toBe(0x01_01);
});

test("a job whose limits were refused is closed and never used: no job, so children run as before", () => {
  const { calls, kernel } = fakeKernel("setLimits");
  const job = jobOf(() => kernel);
  expect(job.add(7)).toBe("no job");
  expect(job.add(8)).toBe("no job");
  expect(calls).toEqual([
    "create",
    `limits 100 ${EXTENDED_LIMIT_SIZE} ${KILL_ON_JOB_CLOSE}`,
    "close 100",
  ]);
});

test("no job is told apart from a child the job refused (gone, or its assignment refused), and no handle is left open", () => {
  const none = fakeKernel("create");
  expect(jobOf(() => none.kernel).add(7)).toBe("no job");
  expect(none.calls).toEqual(["create"]);

  const gone = fakeKernel("open");
  expect(jobOf(() => gone.kernel).add(7)).toBe("refused");
  expect(gone.calls.at(-1)).toBe("open 7");

  const refused = fakeKernel("assign");
  expect(jobOf(() => refused.kernel).add(7)).toBe("refused");
  expect(refused.calls.slice(-2)).toEqual(["assign 100 1007", "close 1007"]);
});

test("no kernel32 to call (off Windows, or FFI refused) is no job, tried once, without throwing", () => {
  let tries = 0;
  const job = jobOf(() => {
    tries += 1;
    throw new Error("kernel32.dll: not found");
  });
  expect(job.add(7)).toBe("no job");
  expect(job.add(8)).toBe("no job");
  expect(tries).toBe(1);
});
