import { describe, expect, it } from "bun:test";
import { readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { z } from "zod";

import { testWorkspace } from "../shared/test-workspace";
import {
  finishJob,
  liveSlotHolder,
  memoryShims,
  queuedJob,
  readUntil,
} from "./heavy-job-fixture";

type QueuedJob = ReturnType<typeof queuedJob>;

const EXEC_MODE = 0o755;
const FAIL_CODE = 7;
const HOLDER_TIMEOUT_MS = 20_000;
const SLOT_TEST_TIMEOUT_MS = 30_000;

const withTrackedJobs = async <T>(
  run: (statePath: string, track: (...jobs: QueuedJob[]) => void) => Promise<T>
): Promise<T> => {
  using state = testWorkspace();
  memoryShims(state.path);
  const jobs: QueuedJob[] = [];
  try {
    return await run(state.path, (...added: QueuedJob[]): void => {
      jobs.push(...added);
    });
  } finally {
    for (const job of jobs) {
      job.kill();
    }
    await Promise.all(
      jobs.map((job: QueuedJob): Promise<number> => job.exited)
    );
  }
};

const HistoryEntrySchema = z.object({ rc: z.number(), slot: z.string() });
const readHistory = async (
  statePath: string
): Promise<{ rc: number; slot: string }[]> =>
  (await readFile(join(statePath, "history.jsonl"), "utf8"))
    .trim()
    .split("\n")
    .map((line: string): { rc: number; slot: string } =>
      HistoryEntrySchema.parse(JSON.parse(line))
    );

const installLandRaceDateShim = async (
  statePath: string,
  landPid: number
): Promise<void> => {
  await writeFile(
    join(statePath, "bin/date"),
    `#!/bin/sh
if [ -d "$LIFE_TOOLS_STATE/check.lock" ] && [ ! -f "$LIFE_TOOLS_STATE/raced" ]; then
  : > "$LIFE_TOOLS_STATE/raced"
  mkdir -p "$LIFE_TOOLS_STATE/check.lock.land"
  printf '%s\\n' "${landPid}" > "$LIFE_TOOLS_STATE/check.lock.land/pid"
fi
exec /bin/date "$@"
`,
    { mode: EXEC_MODE }
  );
};

const drainSlot = async (
  land: QueuedJob,
  slotName: string,
  holder: QueuedJob
): Promise<void> => {
  await readUntil(land.stderr, `slot=${slotName},`);
  await finishJob(holder);
};

const startReady = async (
  statePath: string,
  track: (...jobs: QueuedJob[]) => void,
  lane = ""
): Promise<QueuedJob> => {
  const job = queuedJob(statePath, lane);
  track(job);
  await readUntil(job.stdout, "READY");
  return job;
};

const awaitReadyAndFinish = async (
  job: QueuedJob,
  code = 0
): Promise<number | null> => {
  await readUntil(job.stdout, "READY");
  await finishJob(job, code);
  return job.exitCode;
};

const runPriorityAndFailureScenario = async (
  statePath: string,
  track: (...jobs: QueuedJob[]) => void
): Promise<{ rc: number; slot: string }[]> => {
  const first = await startReady(statePath, track);
  const second = queuedJob(statePath);
  const urgent = queuedJob(
    statePath,
    "",
    Object.fromEntries([["HEAVY_PRIORITY", "1"]])
  );
  track(second, urgent);
  await Promise.all([
    readUntil(second.stderr, "slots=1, slot=check.lock, holder="),
    readUntil(urgent.stderr, "slots=1, slot=check.lock, holder="),
  ]);
  await finishJob(first, FAIL_CODE);
  await awaitReadyAndFinish(urgent);
  await awaitReadyAndFinish(second);
  return await readHistory(statePath);
};

const installQueueClockShim = async (statePath: string): Promise<void> => {
  await writeFile(
    join(statePath, "bin/date"),
    `#!/bin/sh
if [ "$1" = "+%s" ] && [ -f "$LIFE_TOOLS_STATE/fake-now" ]; then
  cat "$LIFE_TOOLS_STATE/fake-now"
  exit 0
fi
exec /bin/date "$@"
`,
    { mode: EXEC_MODE }
  );
};

// Regression case: heavy-one-job-across-lanes (23 Dec 2026): default, sim and mac each had a lock, so three ran at once.
const runOneHeavyJobScenario = async (
  statePath: string,
  track: (...jobs: QueuedJob[]) => void
): Promise<string[]> => {
  await installQueueClockShim(statePath);
  const baseSec = Math.floor(Date.now() / 1000);
  const setClock = (offset: number): Promise<void> =>
    writeFile(join(statePath, "fake-now"), `${baseSec + offset}\n`);
  // An older copy's simulator job holds only its own lane's lock.
  const older = await liveSlotHolder(statePath, "check.lock.sim");
  await setClock(0);
  const unknown = queuedJob(statePath, "made-up");
  track(older, unknown);
  await readUntil(unknown.stderr, "lane=default, slots=1, slot=check.lock.sim");
  await setClock(1);
  const sim = queuedJob(statePath, "sim");
  track(sim);
  await readUntil(sim.stderr, "lane=sim, slots=1, slot=check.lock.sim");
  // It joins the queue last and goes next.
  await setClock(2);
  const mac = queuedJob(statePath, "mac");
  track(mac);
  await readUntil(mac.stderr, "lane=mac, slots=1, slot=check.lock.sim");
  await finishJob(older);
  for (const job of [mac, unknown, sim]) {
    await awaitReadyAndFinish(job);
  }
  return (await readHistory(statePath)).map((row): string => row.slot);
};

const runLandDrainScenario = async (
  statePath: string,
  track: (...jobs: QueuedJob[]) => void
): Promise<number | null> => {
  const current = await startReady(statePath, track);
  const [legacy2, legacy3] = await Promise.all([
    liveSlotHolder(statePath, "check.lock.2"),
    liveSlotHolder(statePath, "check.lock.3"),
  ]);
  const land = queuedJob(statePath, "land");
  track(legacy2, legacy3, land);
  await drainSlot(land, "check.lock", current);
  await drainSlot(land, "check.lock.2", legacy2);
  await drainSlot(land, "check.lock.3", legacy3);
  await readUntil(land.stdout, "READY");
  const afterLand = queuedJob(statePath);
  track(afterLand);
  await readUntil(afterLand.stderr, "guard=mem/swap/release/land");
  await finishJob(land);
  return await awaitReadyAndFinish(afterLand);
};

const runLegacyRolloutScenario = async (
  statePath: string,
  track: (...jobs: QueuedJob[]) => void
): Promise<number | null> => {
  const legacy2 = await liveSlotHolder(statePath, "check.lock.2");
  const queued = queuedJob(statePath);
  track(legacy2, queued);
  await readUntil(queued.stderr, "slots=1, slot=check.lock.2, holder=");
  await finishJob(legacy2);
  return await awaitReadyAndFinish(queued);
};

const startRaceHolder = async (
  statePath: string,
  track: (...jobs: QueuedJob[]) => void
): Promise<QueuedJob> => {
  const landHolder = Bun.spawn(["sh", "-c", "echo READY; read -r finish"], {
    stderr: "pipe",
    stdin: "pipe",
    stdout: "pipe",
    timeout: HOLDER_TIMEOUT_MS,
  });
  track(landHolder);
  await readUntil(landHolder.stdout, "READY");
  await installLandRaceDateShim(statePath, landHolder.pid);
  return landHolder;
};

const runLandAdmissionRaceScenario = async (
  statePath: string,
  track: (...jobs: QueuedJob[]) => void
): Promise<{ hasLockDuringLand: boolean; queuedCode: number | null }> => {
  const landHolder = await startRaceHolder(statePath, track);
  const queued = queuedJob(statePath);
  track(queued);
  await readUntil(queued.stderr, "guard=mem/swap/release/land");
  const hasLockDuringLand = await Bun.file(
    join(statePath, "check.lock/pid")
  ).exists();
  await finishJob(landHolder);
  await rm(join(statePath, "check.lock.land"), {
    force: true,
    recursive: true,
  });
  return {
    hasLockDuringLand,
    queuedCode: await awaitReadyAndFinish(queued),
  };
};

const runDigitBoundaryPriorityScenario = async (
  statePath: string,
  track: (...jobs: QueuedJob[]) => void
): Promise<string[]> => {
  await installQueueClockShim(statePath);
  const holder = await startReady(statePath, track);
  await writeFile(join(statePath, "fake-now"), "9\n");
  const earlier = queuedJob(statePath, "", { HEAVY_PRIORITY: "1" });
  track(earlier);
  await readUntil(earlier.stderr, "slots=1, slot=check.lock, holder=");
  await writeFile(join(statePath, "fake-now"), "10\n");
  const later = queuedJob(statePath, "sim", { HEAVY_PRIORITY: "1" });
  track(later);
  await readUntil(later.stderr, "slots=1, slot=check.lock, holder=");
  await finishJob(holder);
  await awaitReadyAndFinish(earlier);
  await awaitReadyAndFinish(later);
  return (await readHistory(statePath)).map((row): string => row.slot);
};

describe("heavy lane slots", (): void => {
  it(
    "shared-test-capacity: default admits one job at a time, honors priority, and frees the slot on failure",
    async (): Promise<void> => {
      const history = await withTrackedJobs(runPriorityAndFailureScenario);
      expect(history).toStrictEqual([
        { rc: FAIL_CODE, slot: "check.lock" },
        { rc: 0, slot: "check.lock" },
        { rc: 0, slot: "check.lock" },
      ]);
    },
    SLOT_TEST_TIMEOUT_MS
  );

  it(
    "heavy-one-job-across-lanes: default, sim and mac take turns, also behind an older copy's lock",
    async (): Promise<void> => {
      expect(await withTrackedJobs(runOneHeavyJobScenario)).toStrictEqual([
        "check.lock.mac",
        "check.lock",
        "check.lock.sim",
      ]);
    },
    SLOT_TEST_TIMEOUT_MS
  );

  it(
    "heavy-default-three-slots: land drains active check.lock and legacy rollout slots before starting and holds queued default jobs",
    async (): Promise<void> => {
      expect(await withTrackedJobs(runLandDrainScenario)).toBe(0);
    },
    SLOT_TEST_TIMEOUT_MS
  );

  it(
    "default waits for a legacy numbered slot to drain during rollout even when check.lock is free",
    async (): Promise<void> => {
      expect(await withTrackedJobs(runLegacyRolloutScenario)).toBe(0);
    },
    SLOT_TEST_TIMEOUT_MS
  );

  it(
    "default backs off and releases check.lock if land appears during admission",
    async (): Promise<void> => {
      expect(await withTrackedJobs(runLandAdmissionRaceScenario)).toStrictEqual(
        {
          hasLockDuringLand: false,
          queuedCode: 0,
        }
      );
    },
    SLOT_TEST_TIMEOUT_MS
  );

  it(
    "priority queue sorts dot-separated fields numerically across digit boundaries",
    async (): Promise<void> => {
      expect(
        await withTrackedJobs(runDigitBoundaryPriorityScenario)
      ).toStrictEqual(["check.lock", "check.lock", "check.lock.sim"]);
    },
    SLOT_TEST_TIMEOUT_MS
  );

  it(
    "eval lane allows 3 concurrent slots and never blocks default",
    async (): Promise<void> => {
      const slots = await withTrackedJobs(
        async (statePath, track): Promise<string[]> => {
          const first = queuedJob(statePath, "eval");
          const second = queuedJob(statePath, "eval");
          const third = queuedJob(statePath, "eval");
          const evalJobs = [first, second, third];
          track(...evalJobs);
          await Promise.all(
            evalJobs.map((job): Promise<void> => readUntil(job.stdout, "READY"))
          );

          const fourthEval = queuedJob(statePath, "eval");
          track(fourthEval);
          await readUntil(
            fourthEval.stderr,
            "[heavy] waiting (lane=eval, holder=sh -c"
          );

          // default must start immediately while all 3 eval slots are occupied.
          const defaultJob = await startReady(statePath, track);
          await finishJob(defaultJob);

          await finishJob(first);
          await awaitReadyAndFinish(fourthEval);
          await Promise.all([finishJob(second), finishJob(third)]);
          return (await readHistory(statePath)).map((row): string => row.slot);
        }
      );
      expect(slots).toContain("check.lock");
      expect(slots).toContain("check.lock.eval");
      expect(slots).toContain("check.lock.eval.2");
      expect(slots).toContain("check.lock.eval.3");
    },
    SLOT_TEST_TIMEOUT_MS
  );
});
