import { describe, expect, it, test } from "bun:test";
import type { ReleaseStep } from "./release-steps";
import {
  RELEASE_STEPS,
  runReleaseSteps,
  validateReleaseSteps,
} from "./release-steps";

const fixture = () => {
  let state: Record<string, { cursor: unknown; done: boolean }> = {};
  let held = false;
  let reads = 0;
  const visits: unknown[] = [];
  const heldChecks: boolean[] = [];
  const deps = {
    authorized: () => true,
    barrier: async <T>(run: () => Promise<T>) => {
      held = true;
      try {
        return await run();
      } finally {
        held = false;
      }
    },
    read: () => {
      reads += 1;
      return structuredClone(state);
    },
    write: (next: typeof state) => {
      heldChecks.push(held);
      state = structuredClone(next);
    },
  };
  const step: ReleaseStep = {
    budget: 2,
    id: "2026-12-cutover",
    mode: "after-start",
    retire: "2027-01-01",
    run: ({ cursor }) => {
      heldChecks.push(held);
      visits.push(cursor);
      const next = Number(cursor ?? 0) + 2;
      return Promise.resolve({ cursor: next, done: next >= 4, processed: 2 });
    },
  };
  return {
    deps,
    reads: () => reads,
    state: () => state,
    step,
    visits,
    heldChecks,
  };
};

describe("release authority", (): void => {
  test("host-release-worktree-refused: a pending step refuses a checkout before any history work or write", async (): Promise<void> => {
    const f = fixture();
    await expect(
      runReleaseSteps("after-start", [f.step], {
        ...f.deps,
        authorized: () => false,
      })
    ).rejects.toThrow("installed Life");
    expect(f.visits).toStrictEqual([]);
    expect(f.state()).toStrictEqual({});
  });

  it("release-done-cutover-never-blocks-checkout: a finished cutover step lets a checkout's CLI start", async (): Promise<void> => {
    const f = fixture();
    const step = { ...f.step, mode: "cutover" as const };
    await runReleaseSteps("cutover", [step], f.deps);
    await expect(
      runReleaseSteps("cutover", [step], {
        ...f.deps,
        authorized: () => false,
      })
    ).resolves.toBeUndefined();
  });

  it("release-expired-step-never-crashes-start: a past retire date fails the gate, never a start", async (): Promise<void> => {
    const f = fixture();
    const expired = {
      ...f.step,
      mode: "cutover" as const,
      retire: "2026-01-01",
    };
    await runReleaseSteps("cutover", [expired], f.deps);
    await runReleaseSteps("cutover", [expired], {
      ...f.deps,
      authorized: () => false,
    });
    expect(f.visits).toStrictEqual([undefined, 2]);
    expect(() =>
      validateReleaseSteps(RELEASE_STEPS, new Date().toISOString().slice(0, 10))
    ).not.toThrow();
  });

  test("host-release-cutover-barrier-required: a busy lock cannot let pending cutover work start ordinary helpers", async (): Promise<void> => {
    const f = fixture();
    await expect(
      runReleaseSteps("cutover", [{ ...f.step, mode: "cutover" }], {
        ...f.deps,
        barrier: async () => null,
      })
    ).rejects.toThrow("waiting for the memory lock");
    expect(f.reads()).toBe(1);
    expect(f.visits).toStrictEqual([]);
  });
});

describe("release continuation", (): void => {
  test("host-release-resumes-bounded-slice: restart resumes committed cursor and finished steps do no historical work", async (): Promise<void> => {
    const f = fixture();
    await runReleaseSteps("after-start", [f.step], f.deps);
    expect(f.visits).toStrictEqual([undefined]);
    await expect(
      runReleaseSteps(
        "after-start",
        [
          {
            ...f.step,
            run: () => {
              throw new Error("crash");
            },
          },
        ],
        f.deps
      )
    ).rejects.toThrow("crash");
    expect(f.state()[f.step.id]?.cursor).toBe(2);
    await runReleaseSteps("after-start", [f.step], f.deps);
    expect(f.visits).toStrictEqual([undefined, 2]);
    expect(f.heldChecks).not.toContain(false);
    for (let i = 0; i < 10; i += 1) {
      // biome-ignore lint/performance/noAwaitInLoops: emulate ten separate completed startups
      await runReleaseSteps("after-start", [f.step], f.deps);
    }
    expect(f.visits).toStrictEqual([undefined, 2]);
    expect(f.heldChecks).not.toContain(false);
  });

  test("host-release-completed-step-not-repeated: whole cutover stays under one barrier and slice budget is enforced", async (): Promise<void> => {
    const f = fixture();
    const step = { ...f.step, mode: "cutover" as const };
    await runReleaseSteps("cutover", [step], f.deps);
    await runReleaseSteps("cutover", [step], f.deps);
    expect(f.visits).toStrictEqual([undefined, 2]);
    expect(f.heldChecks).not.toContain(false);
    const bad = {
      ...step,
      id: "too-much",
      run: () => Promise.resolve({ cursor: 10, done: true, processed: 10 }),
    };
    await expect(runReleaseSteps("cutover", [bad], f.deps)).rejects.toThrow(
      "work contract"
    );
    expect(f.state()[bad.id]).toBeUndefined();
    expect(() =>
      validateReleaseSteps([{ ...step, retire: "2026-12-09" }], "2026-12-10")
    ).toThrow();
    expect(() => validateReleaseSteps([step, step], "2026-12-10")).toThrow();
  });
});
