import {
  afterEach,
  describe,
  expect,
  it,
  mock,
  setSystemTime,
  spyOn,
  test,
} from "bun:test";
import { appendFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";

import { clock as lifeClock, MIN } from "../core/clock";
import { logEvents, logFileOf } from "../core/log";
import {
  readSettings,
  SETTINGS,
  setSettings,
  writeSettings,
} from "../core/settings";
import { lap } from "../core/trace";
import { crashCard, TICK_STEP } from "../host/health/crash-card";
import { OWNER_REQUESTS } from "../memory/owner-requests/submitted-request-events";
import { LEDGER } from "../memory/store/memory-paths";
import { scriptedWatch } from "../test-data/file-trigger-test-watch";
import {
  intakeIfOn,
  runPhases,
  TICK_PHASES,
  tickIfOn,
  tickOnWrites,
} from "./agent-service-cycle";
import { register, tellAssignment } from "./assignments/assignment-writes";
import { openEntry } from "./main-session/thread-entries";
import { flush, on, setup } from "./test-support/test-agent-service";
import { wakeDue } from "./wakes/wake-due";

// Regression case: agent-service-ticks-on-his-answer. His answer started its turn only at the clock's next tick (p50 4 s).

const stops: (() => void)[] = [];

/** Runs phases on no agent service: the phases under test never read it. */
const runAlone = (phases: Parameters<typeof runPhases>[0]) => {
  const agentService = {
    get db(): never {
      throw new Error("no store in this test");
    },
    runtimes: {},
  };
  return runPhases(phases, agentService, {
    isPollDue: true,
    people: () => Promise.reject(new Error("no people in this test")),
  });
};

afterEach(() => {
  for (const stop of stops.splice(0)) {
    stop();
  }
  mock.restore();
});

/** The agent service's input events are scripted; real-watch delivery is covered in file-trigger.test.ts. */
async function started(clock = { at: 0 }) {
  const watch = scriptedWatch();
  const dir = mkdtempSync(join(tmpdir(), "agent-service-ticks-"));
  const ticks: boolean[] = [];
  let next = Promise.withResolvers<void>();
  stops.push(
    tickOnWrites(
      (isPollDue) => {
        ticks.push(isPollDue);
        next.resolve();
        return Promise.resolve();
      },
      { poll: MIN, settle: 0, tick: MIN },
      dir,
      () => clock.at
    )
  );
  await next.promise;
  const answer = async () => {
    next = Promise.withResolvers<void>();
    appendFileSync(join(dir, basename(OWNER_REQUESTS)), "{}\n");
    watch.hear(basename(OWNER_REQUESTS));
    await next.promise;
  };
  return { answer, ticks, watch };
}

test("agent-service-ticks-on-his-answer: his answer written to the request log ticks the agent service at once, not at the clock", async () => {
  const { answer, ticks } = await started();
  expect(ticks).toEqual([true]);
  await answer();
  expect(ticks).toEqual([true, false]);
});

test("a file that is none of its inputs ticks nothing", async () => {
  const { ticks, watch } = await started();
  const timer = spyOn(globalThis, "setTimeout");
  watch.hear("units.jsonl");
  expect(timer).not.toHaveBeenCalled();
  expect(ticks).toEqual([true]);
});

test("agent-service-ask-mid-tick: his spoken ask written while a long tick runs is taken in at once, not after that tick", async () => {
  const watch = scriptedWatch();
  const dir = mkdtempSync(join(tmpdir(), "agent-service-asks-"));
  let ticks = 0;
  const firstEnded = Promise.withResolvers<void>();
  const longTick = Promise.withResolvers<void>();
  const intake = Promise.withResolvers<void>();
  let intakes = 0;
  stops.push(
    tickOnWrites(
      () => {
        ticks += 1;
        if (ticks === 1) {
          firstEnded.resolve();
          return Promise.resolve();
        }
        return longTick.promise;
      },
      { poll: MIN, settle: 0, tick: MIN },
      dir,
      () => 0,
      () => {
        intakes += 1;
        intake.resolve();
        return Promise.resolve();
      }
    )
  );
  await firstEnded.promise;
  await Bun.sleep(1);
  // Idle: a ledger write is the tick's own, no lone intake.
  appendFileSync(join(dir, basename(LEDGER)), "{}\n");
  watch.hear(basename(LEDGER));
  await Bun.sleep(20);
  expect(ticks).toBe(2);
  expect(intakes).toBe(0);
  // That tick is long: the next ask goes in during it.
  appendFileSync(join(dir, basename(LEDGER)), "{}\n");
  watch.hear(basename(LEDGER));
  await intake.promise;
  expect(intakes).toBe(1);
  expect(ticks).toBe(2);
  longTick.resolve();
});

test("agent-service-poll-clock-after-input: the messages' poll is due by time since the last poll, whatever woke the tick", async () => {
  const clock = { at: 0 };
  const { answer, ticks } = await started(clock);
  await answer();
  clock.at = MIN;
  await answer();
  await answer();
  expect(ticks).toEqual([true, false, true, false]);
});

test("agent-service-tick-step-throws: a step that throws is logged once and the rest still run; a failing guard runs nothing after it", async () => {
  const errors = () =>
    logEvents<{ at: string; kind: string; step: string }>(
      logFileOf(lifeClock().toISOString()),
      "run.error"
    ).filter((e) => e.step === `${TICK_STEP}test_boom`);
  // A repeat in the same process appends to the same day's log: count only this run's lines.
  const before = errors().length;
  const store: { isBusy: boolean } = { isBusy: true };
  const ran: string[] = [];
  const steps = [
    {
      after: [],
      name: "test_boom",
      run: () => {
        if (store.isBusy) {
          throw new Error("the store is busy");
        }
      },
    },
    {
      after: [],
      name: "test_last",
      run: () => {
        ran.push("last");
      },
    },
  ];
  await runAlone(steps);
  await runAlone(steps);
  // Once per failure, not every 5 s; the crash card shows it.
  expect(ran).toEqual(["last", "last"]);
  expect(errors()).toHaveLength(before + 1);
  expect(crashCard(errors(), lifeClock().getTime()).tone).toBe("warn");
  store.isBusy = false;
  await runAlone(steps);
  expect(
    logEvents<{ step: string }>(
      logFileOf(lifeClock().toISOString()),
      "agent-service.step_recovered"
    ).map((e) => e.step)
  ).toContain(`${TICK_STEP}test_boom`);
  // His Stop (`applyAgentChanges`) failing wakes no agent he may have stopped: the tick ends there.
  const woken: string[] = [];
  await expect(
    runAlone([
      {
        after: [],
        isGuard: true,
        name: "test_agent_changes",
        run: () => {
          throw new Error("no store");
        },
      },
      {
        after: [],
        name: "test_wake_due",
        run: () => {
          woken.push("wake");
        },
      },
    ])
  ).rejects.toThrow("no store");
  expect(woken).toEqual([]);
});

test("agent-service-freezes-on-matter-reads: a step over a second is logged once by name, with how much of it froze the process", async () => {
  const spans = () =>
    logEvents<{ lateMs: number; ms: number; ok: boolean; op: string }>(
      logFileOf(lifeClock().toISOString()),
      "perf.span"
    )
      .filter((e) => e.op.startsWith(`${TICK_STEP}test_phase_`))
      .map(({ lateMs, ms, ok, op }) => ({ lateMs, ms, ok, op }));
  const before = spans().length;
  let at = 0;
  spyOn(performance, "now").mockImplementation(() => at);
  const phaseOf = (name: string, ms: number, error?: Error) => ({
    after: [],
    name,
    run: () => {
      at += ms;
      if (error) {
        throw error;
      }
    },
  });
  await runAlone([
    phaseOf("test_phase_frozen", 8800),
    phaseOf("test_phase_quick", 900),
    phaseOf("test_phase_failed", 1200, new Error("the store is busy")),
  ]);
  expect(spans().slice(before)).toEqual([
    { lateMs: 8700, ms: 8800, ok: true, op: `${TICK_STEP}test_phase_frozen` },
    { lateMs: 1100, ms: 1200, ok: false, op: `${TICK_STEP}test_phase_failed` },
  ]);
});

// Regression case: agent-service-freeze-names-its-read. `messages` froze the process up to 3.1 s and its line never said in which read.
test("agent-service-freeze-names-its-read: a slow step's line says which of its reads took the time, how many rows each gave, and what the process used", async () => {
  let at = 0;
  spyOn(performance, "now").mockImplementation(() => at);
  const read = (name: string, ms: number, count?: number) => {
    at += ms;
    lap(name, count);
  };
  await runAlone([
    {
      after: [],
      name: "test_laps",
      run: async () => {
        read("quick", 20, 3);
        read("people", 300);
        await Promise.resolve();
        read("matters", 1500, 12);
        read("matters", 500, 2);
      },
    },
  ]);
  // A read outside a phase is measured by nobody.
  read("matters", 9000, 1);
  const span = logEvents<Record<string, unknown>>(
    logFileOf(lifeClock().toISOString()),
    "perf.span"
  ).find((e) => e.op === `${TICK_STEP}test_laps`);
  expect(span).toMatchObject({
    ms: 2320,
    "ms.matters": 2000,
    "ms.people": 300,
    "n.matters": 14,
  });
  expect(span?.cpuMs).toBeNumber();
  expect(span?.pageFaults).toBeNumber();
  expect(span).not.toHaveProperty(["ms.quick"]);
  expect(span).not.toHaveProperty(["n.people"]);
});

test("agent-service-freeze-names-its-read: a system that can't say what the process used stops no step, and the line goes without it", async () => {
  let at = 0;
  spyOn(performance, "now").mockImplementation(() => at);
  spyOn(process, "resourceUsage").mockImplementation(() => {
    throw new Error("not supported");
  });
  await runAlone([
    {
      after: [],
      isGuard: true,
      name: "test_no_usage",
      run: () => {
        at += 2000;
      },
    },
  ]);
  const span = logEvents<Record<string, unknown>>(
    logFileOf(lifeClock().toISOString()),
    "perf.span"
  ).find((e) => e.op === `${TICK_STEP}test_no_usage`);
  expect(span).toMatchObject({ lateMs: 1900, ms: 2000, ok: true });
  expect(span).not.toHaveProperty("cpuMs");
});

test("agent-service-tick-step-fails-past-midnight: a step failing with the same error past UTC midnight logs once more, in the new day's log", async () => {
  const errorsOn = (day: string) =>
    logEvents<{ step: string }>(logFileOf(day), "run.error").filter(
      (e) => e.step === `${TICK_STEP}test_midnight`
    );
  const steps = [
    {
      after: [],
      name: "test_midnight",
      run: () => {
        throw new Error("still broken");
      },
    },
  ];
  const before = [errorsOn("2031-05-01").length, errorsOn("2031-05-02").length];
  try {
    setSystemTime(new Date("2031-05-01T23:59:00Z"));
    await runAlone(steps);
    await runAlone(steps);
    setSystemTime(new Date("2031-05-02T00:01:00Z"));
    await runAlone(steps);
    await runAlone(steps);
  } finally {
    setSystemTime();
  }
  // The crash card reads only today's log: a persistent failure stays on it.
  expect([
    errorsOn("2031-05-01").length,
    errorsOn("2031-05-02").length,
  ]).toStrictEqual(before.map((n) => n + 1));
});

/** Each phase whose table place breaks its `after`: a name no phase has, or one listed later. Empty when the order holds. */
const phaseOrderErrorsOf = (
  phases: readonly { after: readonly string[]; name: string }[]
): string[] => {
  const all = new Set(phases.map((p) => p.name));
  const seen = new Set<string>();
  return phases.flatMap(({ name, after }) => {
    seen.add(name);
    return after.flatMap((a) => {
      if (!all.has(a)) {
        return [`${name}: after unknown ${a}`];
      }
      return seen.has(a) ? [] : [`${name}: before ${a}`];
    });
  });
};

describe("the tick's phase table", () => {
  it("desk-tick-phase-order: runs each phase after those it names, and a phase listed before its dependency is caught", () => {
    expect(phaseOrderErrorsOf(TICK_PHASES)).toStrictEqual([]);
    expect(
      phaseOrderErrorsOf([
        { after: ["withdrawn"], name: "answers" },
        { after: [], name: "withdrawn" },
        { after: ["nowhere"], name: "gate" },
      ])
    ).toStrictEqual([
      "answers: before withdrawn",
      "gate: after unknown nowhere",
    ]);
  });
});

test("settings-switches-preserve-config: a paused agent service tick never reads or dispatches work", async () => {
  const before = readSettings();
  try {
    setSettings({ agentService: { ...before.agentService, off: true } });
    let reads = 0;
    await tickIfOn({
      get db(): never {
        reads += 1;
        throw new Error("paused agent service touched its store");
      },
      runtimes: {},
    });
    expect(reads).toBe(0);
  } finally {
    writeSettings(SETTINGS, before);
  }
});

test("intakeIfOn takes in a forwarded owner ask and steers it into a running worker turn without waiting for the next tick", async () => {
  const before = readSettings();
  try {
    setSettings({ agentService: { ...before.agentService, off: false } });
    const { agentService, dir, fake } = setup();
    const id = register(agentService, {
      brief: "Test brief: print labels",
      folder: dir,
      runtime: "fake",
    });
    await wakeDue(agentService);
    await flush();
    const own = on(agentService, id).id;
    const entry = openEntry(agentService.db, {
      words: "don't print the labels",
    });
    tellAssignment(agentService, own, "don't print the labels", {
      entry,
      ref: "tell-mid-tick-1",
    });
    await intakeIfOn(agentService);
    expect(fake.steered).toHaveLength(1);
    expect(fake.steered[0]?.text).toContain("don't print the labels");
  } finally {
    writeSettings(SETTINGS, before);
  }
});
