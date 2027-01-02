import { describe, expect, it, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { clock } from "../../core/clock";
import { releasePath, takeOwned } from "../../core/lock";
import { logEvents, logFileOf } from "../../core/log";
import { IMPORT_LOCK, IMPORTS_DIR } from "../integrations/unfinished-imports";
import { RECORDINGS_OCCUPIED } from "../processes/voice-recordings-export";
import { LIVE_VOICE_LOCK } from "../status/live-voice-running";
import { recordingsJobOf } from "./recordings";
import {
  activateExistingSupervisor,
  lifeUrlOf,
  openLifeWindow,
  quitOf,
  readStartupSetupState,
  shouldRunStoragePassAtStart,
  startupPageOf,
  startupSetupOpenerOf,
  withEncryptingRow,
} from "./supervise";
import type { SupervisorAnswer, SupervisorMachine } from "./supervisor-loop";
import {
  CRASH_LOOP_THRESHOLD,
  HEALTHY_RUN_MS,
  QUIT_WAITS_FOR_NIGHTLY_MS,
  supervisorOf,
} from "./supervisor-loop";

/** A child a test starts: it stops only when the test says so. */
function fakeChild(pid: number) {
  let end: (code: number) => void = () => undefined;
  const exited = new Promise<unknown>((done) => {
    end = done;
  });
  return { ended: (code = 0) => end(code), exited, pid };
}

/** A machine with a fake clock: `wait` moves it on and resolves at once, so a restart lands on the next turn. */
function fakeMachine(answer: SupervisorAnswer) {
  const fakeClock = { ms: 0 };
  const waited: number[] = [];
  const started: string[][] = [];
  const stopped: number[] = [];
  /** How many children were stopped at each time the screen was let go of. */
  const letGo: number[] = [];
  const children: ReturnType<typeof fakeChild>[] = [];
  const machine: SupervisorMachine = {
    app: () => Promise.resolve(answer),
    letGoOfScreen: () => {
      letGo.push(stopped.length);
    },
    menu: () =>
      Promise.resolve({
        broken: false,
        rows: [],
        showExportRecordings: false,
        showTeachVoice: false,
      }),
    now: () => fakeClock.ms,
    start: (_name, args) => {
      const child = fakeChild(children.length + 1);
      started.push(args);
      children.push(child);
      return child;
    },
    stop: (child) => {
      stopped.push(child.pid);
    },
    wait: (ms) => {
      waited.push(ms);
      fakeClock.ms += ms;
      return Promise.resolve();
    },
  };
  return {
    children,
    clock: fakeClock,
    letGo,
    machine,
    started,
    stopped,
    waited,
  };
}

/** The answer `life app` gives, with the parts a test changes. */
const answerOf = (o: Partial<SupervisorAnswer> = {}): SupervisorAnswer => ({
  nightlyEveryMinutes: 30,
  phonePaired: true,
  restartAfterSeconds: 5,
  started: true,
  supervised: [["archive"], ["watch"]],
  ...o,
});

/** Turns the promise chain a restart runs on, so its next start has happened. */
const later = () => Bun.sleep(0);

/** The nightlies a machine started. */
const nightlies = (started: string[][]) =>
  started.filter((args) => args.join(" ") === "memory nightly");

test("nothing runs before setup is done: the setup page and the tray are all there is", async () => {
  const { machine, started } = fakeMachine(answerOf({ started: false }));
  const supervisor = supervisorOf(machine);
  await supervisor.reconcile();
  await supervisor.minute();
  expect(started).toEqual([]);
  expect(await supervisor.menu()).toEqual({
    broken: false,
    rows: [],
    showExportRecordings: false,
    showTeachVoice: false,
  });
});

test("the archive and the watcher run, and what the answer names is started once", async () => {
  const { machine, started } = fakeMachine(answerOf());
  const supervisor = supervisorOf(machine);
  await supervisor.reconcile();
  await supervisor.reconcile();
  expect(started).toEqual([["archive"], ["watch"]]);
});

test("the screen is let go of at the start, and after each stop of the child that shows it", async () => {
  const answer = answerOf({ supervised: [["watch"], ["gateway"]] });
  const { letGo, machine, started } = fakeMachine(answer);
  const supervisor = supervisorOf(machine);
  expect(letGo).toEqual([0]);
  await supervisor.reconcile();
  // The watcher goes: nothing of the screen's.
  answer.supervised = [["gateway"]];
  await supervisor.reconcile();
  expect(letGo).toEqual([0]);
  answer.supervised = [];
  await supervisor.reconcile();
  expect(letGo).toEqual([0, 2]);
  answer.supervised = [["gateway"]];
  await supervisor.reconcile();
  expect(started.length).toBe(3);
  await supervisor.stop();
  expect(letGo).toEqual([0, 2, 3]);
});

test("the screen is let go of even when Windows would not confirm the stop", async () => {
  const { letGo, machine } = fakeMachine(
    answerOf({ supervised: [["gateway"]] })
  );
  const supervisor = supervisorOf({
    ...machine,
    stop: () => {
      throw new Error("taskkill failed");
    },
  });
  await supervisor.reconcile();
  await expect(supervisor.stop()).rejects.toThrow("taskkill failed");
  expect(letGo).toEqual([0, 0]);
});

test("a child that stopped starts again after the delay, while it is still wanted", async () => {
  const { children, machine, started } = fakeMachine(answerOf());
  const supervisor = supervisorOf(machine);
  await supervisor.reconcile();
  expect(started).toEqual([["archive"], ["watch"]]);
  children[0]?.ended();
  await later();
  expect(started).toEqual([["archive"], ["watch"], ["archive"]]);
});

test("a child crashing again and again waits twice as long each time, up to 5 minutes, as the Mac's", async () => {
  const { children, machine, started, waited } = fakeMachine(
    answerOf({ supervised: [["gateway"]] })
  );
  const supervisor = supervisorOf(machine);
  await supervisor.reconcile();
  for (let i = 0; i < 8; i += 1) {
    children.at(-1)?.ended();
    await later();
  }
  expect(started.length).toBe(9);
  expect(waited).toEqual([
    5000, 10_000, 20_000, 40_000, 80_000, 160_000, 300_000, 300_000,
  ]);
});

/** A machine whose waits last until the test ends them. */
function waitingMachine(answer: SupervisorAnswer) {
  const fake = fakeMachine(answer);
  const waits: (() => void)[] = [];
  let told = 0;
  fake.machine.wait = () =>
    new Promise((done) => {
      waits.push(done);
    });
  fake.machine.onFailures = () => {
    told += 1;
  };
  return { ...fake, told: () => told, waits };
}

test("Try again and a task that holds the gateway stopped let go of the screen after the stop, for that child alone", async () => {
  const { letGo, machine, stopped } = fakeMachine(
    answerOf({ supervised: [["gateway"], ["watch"]] })
  );
  const supervisor = supervisorOf(machine);
  await supervisor.reconcile();
  letGo.length = 0;
  await supervisor.retry("watch");
  expect(letGo).toEqual([]);
  await supervisor.retry("gateway");
  expect(stopped).toHaveLength(2);
  expect(letGo).toEqual([2]);
  await supervisor.whileStopped("gateway", () => Promise.resolve());
  expect(letGo).toEqual([2, 3]);
});

test("a stopped helper is a failure until it starts again, and Try again starts it at once, once", async () => {
  const { children, machine, started, told, waits } = waitingMachine(
    answerOf({ supervised: [["gateway"], ["watch"]] })
  );
  const supervisor = supervisorOf(machine);
  await supervisor.reconcile();
  expect(supervisor.failures()).toEqual([]);
  children[0]?.ended(1);
  await later();
  expect(told()).toBe(1);
  expect(supervisor.failures()).toEqual([
    { canRetry: true, id: "gateway", reason: "Life stopped unexpectedly." },
  ]);
  await supervisor.retry("gateway");
  expect(supervisor.failures()).toEqual([]);
  expect(started).toEqual([["gateway"], ["watch"], ["gateway"]]);
  // It stops again: the first delay, ending late, must not start it ahead of the new one.
  children[2]?.ended(1);
  await later();
  waits[0]?.();
  await later();
  expect(started).toHaveLength(3);
  waits[1]?.();
  await later();
  expect(started).toHaveLength(4);
});

test("Try again on a running part starts it again, and only one Life keeps", async () => {
  const { machine, started, stopped } = fakeMachine(
    answerOf({ supervised: [["archive"]] })
  );
  const supervisor = supervisorOf(machine);
  await supervisor.reconcile();
  expect(await supervisor.retry("archive")).toBe(true);
  expect(stopped).toHaveLength(1);
  expect(started).toEqual([["archive"], ["archive"]]);
  expect(await supervisor.retry("chat-sync")).toBe(false);
  expect(started).toHaveLength(2);
});

test("Try again during a delay clears the failure at once, before anything is read again", async () => {
  const { children, machine, told } = waitingMachine(
    answerOf({ supervised: [["gateway"]] })
  );
  const supervisor = supervisorOf(machine);
  await supervisor.reconcile();
  children[0]?.ended(1);
  await later();
  expect(supervisor.failures()).toHaveLength(1);
  const before = told();
  const read = Promise.withResolvers<SupervisorAnswer>();
  const { app } = machine;
  machine.app = () => read.promise;
  const trying = supervisor.retry("gateway");
  expect(supervisor.failures()).toEqual([]);
  expect(told()).toBe(before + 1);
  read.resolve(await app());
  expect(await trying).toBe(true);
});

test("a helper that keeps stopping says so until a run of 30 s", async () => {
  const {
    children,
    clock: fakeClock,
    machine,
  } = fakeMachine(answerOf({ supervised: [["gateway"]] }));
  const supervisor = supervisorOf(machine);
  await supervisor.reconcile();
  for (let i = 0; i < CRASH_LOOP_THRESHOLD; i += 1) {
    children.at(-1)?.ended(1);
    await later();
  }
  expect(supervisor.failures().map((f) => f.reason)).toEqual([
    "Life keeps stopping. It will try again shortly.",
  ]);
  fakeClock.ms += HEALTHY_RUN_MS;
  expect(supervisor.failures()).toEqual([]);
});

test("a nightly that failed is a failure, and Try again runs it again", async () => {
  const { children, machine, started } = fakeMachine(answerOf());
  const supervisor = supervisorOf(machine);
  await supervisor.reconcile();
  supervisor.nightly();
  children.at(-1)?.ended(1);
  await later();
  expect(supervisor.failures().map((f) => f.id)).toEqual(["nightly"]);
  await supervisor.retry("nightly");
  expect(nightlies(started)).toHaveLength(2);
  expect(supervisor.failures()).toEqual([]);
  children.at(-1)?.ended(0);
  await later();
  expect(supervisor.failures()).toEqual([]);
});

test("Life's unreadable state is a failure until a read succeeds, and starting is told apart from reading", async () => {
  const { machine } = fakeMachine(answerOf());
  const read = machine.app;
  let told = 0;
  machine.onFailures = () => {
    told += 1;
  };
  machine.admit = () => Promise.reject(new Error("made up"));
  const supervisor = supervisorOf(machine);
  await supervisor.reconcile().catch(() => undefined);
  expect(supervisor.failures().map((f) => f.reason)).toEqual([
    "Life couldn’t start.",
  ]);
  machine.admit = () => Promise.resolve();
  // Thrown before any promise, as reading unreadable settings does.
  machine.app = () => {
    throw new Error("made up");
  };
  await supervisor.retry("app").catch(() => undefined);
  expect(supervisor.failures().map((f) => f.reason)).toEqual([
    "Life couldn’t read its status.",
  ]);
  machine.app = read;
  await supervisor.retry("app");
  expect(supervisor.failures()).toEqual([]);
  expect(told).toBe(3);
});

test("a voice import keeps the voice server stopped through a reconcile, then starts it again, failed or not", async () => {
  const { children, machine, started, stopped } = waitingMachine(
    answerOf({ supervised: [["watch"], ["voice", "run", "server"]] })
  );
  const supervisor = supervisorOf(machine);
  await supervisor.reconcile();
  const servers = () =>
    started.filter((args) => args.join(" ") === "voice run server").length;
  let hasRun = false;
  const importing = supervisor.whileStopped("voice run server", async () => {
    hasRun = true;
    await supervisor.reconcile();
    expect(servers()).toBe(1);
    throw new Error("made up");
  });
  await later();
  // The archive is still held until the server is really gone.
  expect(stopped).toEqual([2]);
  expect(hasRun).toBe(false);
  children[1]?.ended();
  await expect(importing).rejects.toThrow("made up");
  await later();
  expect(servers()).toBe(2);
  expect(supervisor.failures()).toEqual([]);
});

/** Life with its voice server running and one import he picked, the server gone and the import under way. */
async function importUnderWay() {
  const answer = answerOf({ supervised: [["voice", "run", "server"]] });
  const fake = waitingMachine(answer);
  const supervisor = supervisorOf(fake.machine);
  await supervisor.reconcile();
  const outcome = Promise.withResolvers<{ code: number; error?: string }>();
  const job = recordingsJobOf({
    onChange: () => undefined,
    onError: () => undefined,
    run: () => outcome.promise,
    whileServerStopped: (task) =>
      supervisor.whileStopped("voice run server", task),
  });
  const done = job.start({
    action: "import",
    path: String.raw`D:\Sample folder`,
  });
  fake.children[0]?.ended();
  await later();
  expect(fake.stopped).toEqual([1]);
  expect(fake.started).toHaveLength(1);
  return { ...fake, answer, done, job, outcome, supervisor };
}

test("Try again on the voice server does nothing while an import keeps it stopped", async () => {
  const { done, outcome, started, supervisor } = await importUnderWay();
  expect(await supervisor.retry("voice run server")).toBe(false);
  expect(started).toHaveLength(1);
  outcome.resolve({ code: 0 });
  await done;
  await later();
  expect(started).toHaveLength(2);
});

test.each([
  ["failed", { code: 1, error: "made up" }],
  ["was cancelled", { code: 1, error: "Cancelled." }],
  ["had its process killed", { code: 137 }],
  ["succeeded", { code: 0 }],
])(
  "the voice server starts again after an import that %s",
  async (_how, result) => {
    const { done, outcome, started, supervisor } = await importUnderWay();
    outcome.resolve(result);
    await done;
    await later();
    expect(started).toEqual([
      ["voice", "run", "server"],
      ["voice", "run", "server"],
    ]);
    expect(Object.keys(supervisor.helperPids())).toEqual(["voice run server"]);
  }
);

test("the voice server starts again after an import that never started", async () => {
  const { done, outcome, started } = await importUnderWay();
  outcome.reject(new Error("made up"));
  await done;
  await later();
  expect(started).toHaveLength(2);
});

test("after an import, a state that can't be read delays the voice server to the next minute, never longer", async () => {
  const { done, machine, outcome, started, supervisor } =
    await importUnderWay();
  const read = machine.app;
  machine.app = () => {
    throw new Error("made up");
  };
  outcome.resolve({ code: 1 });
  await done;
  await later();
  expect(started).toHaveLength(1);
  machine.app = read;
  await supervisor.minute();
  expect(started).toHaveLength(2);
});

test("after an import, a voice server that stops at once (the archive still held) is tried again", async () => {
  const { children, done, outcome, started, waits } = await importUnderWay();
  outcome.resolve({ code: 137 });
  await done;
  await later();
  children[1]?.ended(1);
  await later();
  waits.at(-1)?.();
  await later();
  expect(started).toHaveLength(3);
});

test("Life quit or killed halfway through an import: nothing starts while it quits, and the next Life starts the voice server", async () => {
  const { answer, done, outcome, started, supervisor } = await importUnderWay();
  await supervisor.stop();
  outcome.resolve({ code: 1 });
  await done;
  await later();
  await supervisor.reconcile();
  expect(started).toHaveLength(1);
  // A killed Life ran none of that. Either way what kept the server stopped was in memory only.
  const next = fakeMachine(answer);
  await supervisorOf(next.machine).reconcile();
  expect(next.started).toEqual([["voice", "run", "server"]]);
});

test("recordings run one at a time; a failure says which, without his folder, until dismissed or done again", async () => {
  const runs: string[][] = [];
  const errors: string[] = [];
  let code = 1;
  let serverStops = 0;
  const job = recordingsJobOf({
    onChange: () => undefined,
    onError: (error) => {
      errors.push(String(error));
    },
    run: async (args) => {
      runs.push(args);
      await later();
      return { code };
    },
    whileServerStopped: (task) => {
      serverStops += 1;
      return task();
    },
  });
  const path = String.raw`D:\Sample folder`;
  const first = job.start({ action: "export", path });
  expect(job.isRunning()).toBe(true);
  await job.start({ action: "import", path });
  await first;
  expect(runs).toEqual([["voice", "export", path]]);
  expect(serverStops).toBe(0);
  expect(job.isRunning()).toBe(false);
  expect(errors.join("\n")).not.toContain("Sample folder");
  expect(job.failures()).toEqual([
    {
      canDismiss: true,
      id: "voiceExport",
      reason: "Life couldn’t export these recordings.",
    },
  ]);
  job.dismiss("voiceImport");
  expect(job.failures()).toHaveLength(1);
  job.dismiss("voiceExport");
  expect(job.failures()).toEqual([]);
  await job.start({ action: "import", path });
  expect(serverStops).toBe(1);
  expect(job.failures().map((f) => f.id)).toEqual(["voiceImport"]);
  // Its place already holds something: what to do, and no "Try again", which can't work.
  code = RECORDINGS_OCCUPIED;
  await job.start({ action: "import", path });
  await job.start({ action: "export", path });
  expect(job.failures()).toEqual([
    {
      canDismiss: true,
      id: "voiceExport",
      reason: "Choose an empty folder.",
    },
    {
      canDismiss: true,
      id: "voiceImport",
      reason: "This computer already has recordings.",
    },
  ]);
  code = 0;
  await job.start({ action: "export", path });
  await job.start({ action: "import", path });
  expect(job.failures()).toEqual([]);
});

test("a run of 30 s was healthy: the next crash waits the answer's delay again", async () => {
  const {
    children,
    clock: fakeClock,
    machine,
    waited,
  } = fakeMachine(answerOf({ supervised: [["gateway"]] }));
  const supervisor = supervisorOf(machine);
  await supervisor.reconcile();
  children.at(-1)?.ended();
  await later();
  children.at(-1)?.ended();
  await later();
  fakeClock.ms += HEALTHY_RUN_MS;
  children.at(-1)?.ended();
  await later();
  expect(waited).toEqual([5000, 10_000, 5000]);
});

test("a reconcile while a crashed child waits out its delay starts nothing early", async () => {
  const { children, machine, started } = fakeMachine(
    answerOf({ supervised: [["gateway"]] })
  );
  let delayOver: () => void = () => undefined;
  machine.wait = () =>
    new Promise((done) => {
      delayOver = done;
    });
  const supervisor = supervisorOf(machine);
  await supervisor.reconcile();
  children[0]?.ended();
  await later();
  await supervisor.minute();
  expect(started).toEqual([["gateway"]]);
  delayOver();
  await later();
  expect(started).toEqual([["gateway"], ["gateway"]]);
});

test("the set follows the answer: a command no longer named is stopped, a new one started", async () => {
  const answer = answerOf();
  const { machine, started, stopped } = fakeMachine(answer);
  const supervisor = supervisorOf(machine);
  await supervisor.reconcile();
  // The agent service turned on and voice's server added: the answer is read again every minute.
  answer.supervised = [
    ["archive"],
    ["watch"],
    ["agent-service"],
    ["voice", "run", "server"],
  ];
  await supervisor.reconcile();
  expect(started).toEqual([
    ["archive"],
    ["watch"],
    ["agent-service"],
    ["voice", "run", "server"],
  ]);
  expect(stopped).toEqual([]);
  answer.supervised = [["archive"]];
  await supervisor.reconcile();
  // The watcher, the agent service and voice's server stop; the archive keeps the child it had.
  expect(stopped).toEqual([2, 3, 4]);
  expect(started.length).toBe(4);
});

test("the nightly runs on its interval, a second one never beside one still running", async () => {
  const { children, machine, started } = fakeMachine(
    answerOf({ nightlyEveryMinutes: 2 })
  );
  const supervisor = supervisorOf(machine);
  await supervisor.minute();
  // One minute gone of two: no nightly yet.
  expect(nightlies(started)).toEqual([]);
  await supervisor.minute();
  expect(nightlies(started)).toEqual([["memory", "nightly"]]);
  // Due again while it still runs: nothing starts.
  await supervisor.minute();
  await supervisor.minute();
  expect(nightlies(started).length).toBe(1);
  children.at(-1)?.ended();
  await later();
  await supervisor.minute();
  await supervisor.minute();
  expect(nightlies(started).length).toBe(2);
});

test("quitting stops every child, and nothing starts again", async () => {
  const { children, machine, started, stopped } = fakeMachine(answerOf());
  const supervisor = supervisorOf(machine);
  await supervisor.minute();
  expect(started.length).toBe(2);
  await supervisor.stop();
  expect(stopped.toSorted((a, b) => a - b)).toEqual([1, 2]);
  children[0]?.ended();
  await later();
  await supervisor.minute();
  supervisor.nightly();
  expect(started.length).toBe(2);
});

test("quitting during a nightly stops the rest at once and lets the nightly end on its own", async () => {
  const { children, machine, started, stopped } = fakeMachine(
    answerOf({ nightlyEveryMinutes: 1 })
  );
  const waited: number[] = [];
  // A clock that never comes: only the nightly's own end lets Quit finish.
  machine.wait = (ms) => {
    waited.push(ms);
    return new Promise(() => {
      // Intentionally unsettled.
    });
  };
  const supervisor = supervisorOf(machine);
  await supervisor.minute();
  expect(nightlies(started).length).toBe(1);
  let hasQuit = false;
  const quitting = supervisor.stop().then(() => {
    hasQuit = true;
  });
  // The archive and the watcher at once; the nightly (pid 3) never.
  expect(stopped.toSorted((a, b) => a - b)).toEqual([1, 2]);
  expect(waited).toEqual([QUIT_WAITS_FOR_NIGHTLY_MS]);
  await later();
  expect(hasQuit).toBe(false);
  children[2]?.ended();
  await quitting;
  expect(stopped.toSorted((a, b) => a - b)).toEqual([1, 2]);
});

test("a nightly still running past Quit's wait is stopped, and Quit ends", async () => {
  const { machine, started, stopped } = fakeMachine(
    answerOf({ nightlyEveryMinutes: 1 })
  );
  const supervisor = supervisorOf(machine);
  await supervisor.minute();
  expect(nightlies(started).length).toBe(1);
  // The fake clock's wait passes at once: the nightly never ended, so it is stopped.
  await supervisor.stop();
  expect(stopped.toSorted((a, b) => a - b)).toEqual([1, 2, 3]);
  expect(supervisor.isNightlyRunning()).toBe(false);
});

test("a read of the answer under way when Quit began starts nothing", async () => {
  const answer = answerOf();
  const { machine, started } = fakeMachine(answer);
  let answerNow: (a: SupervisorAnswer) => void = () => undefined;
  machine.app = () =>
    new Promise((done) => {
      answerNow = done;
    });
  const supervisor = supervisorOf(machine);
  const reading = supervisor.reconcile();
  await later();
  await supervisor.stop();
  answerNow(answer);
  await reading;
  expect(started).toEqual([]);
  expect(supervisor.latestAnswer().started).toBe(false);
});

test("the latest answer is the one the last minute read: what the tray and an update go by", async () => {
  const answer = answerOf({ started: false });
  const { machine } = fakeMachine(answer);
  const supervisor = supervisorOf(machine);
  // Before the first read: setup's own start, no children.
  expect(supervisor.latestAnswer().started).toBe(false);
  answer.started = true;
  await supervisor.minute();
  expect(supervisor.latestAnswer().started).toBe(true);
});

/** A page that answers, on a port of the system's choosing: a running supervisor's setup page. */
const livePage = () =>
  Bun.serve({
    fetch: () => new Response("setup"),
    hostname: "127.0.0.1",
    port: 0,
  });

test("a second start decides by the page: a live one means a supervisor runs, a dead port or no file means not", async () => {
  const dir = mkdtempSync(join(tmpdir(), "life-supervisor-"));
  const file = join(dir, "setup.url");
  const page = livePage();
  const gone = livePage();
  const { port } = gone;
  await gone.stop(true);
  try {
    // No file: the first supervisor, whatever a pid file of an older session said.
    expect(
      await activateExistingSupervisor({
        file,
        open: () => Promise.resolve(true),
      })
    ).toBe("takeover");
    // The running supervisor's page, its key in the fragment as `serveSetup` writes it.
    writeFileSync(file, `http://127.0.0.1:${page.port}/#key`);
    expect(
      await activateExistingSupervisor({
        file,
        open: () => Promise.resolve(true),
      })
    ).toBe("activated");
    // A port nothing answers on: its file is taken over.
    writeFileSync(file, `http://127.0.0.1:${port}/#key`);
    expect(
      await activateExistingSupervisor({
        file,
        open: () => Promise.resolve(true),
      })
    ).toBe("takeover");
  } finally {
    await page.stop(true);
    rmSync(dir, { force: true, recursive: true });
  }
});

test("the page is asked without the key, and a refused or slow one means this start takes over", async () => {
  const dir = mkdtempSync(join(tmpdir(), "life-supervisor-"));
  const file = join(dir, "setup.url");
  writeFileSync(file, "http://127.0.0.1:1/#secret");
  try {
    const asked: string[] = [];
    const answered = await activateExistingSupervisor({
      file,
      open: () => Promise.resolve(true),
      reachPage: (url) => {
        asked.push(url);
        return Promise.resolve();
      },
    });
    expect([answered, asked]).toEqual(["activated", ["http://127.0.0.1:1/"]]);
    const refused = await activateExistingSupervisor({
      file,
      open: () => Promise.resolve(true),
      reachPage: () => Promise.reject(new Error("refused")),
    });
    expect(refused).toBe("takeover");
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
});

test("changing voice server launch fingerprint restarts only the voice child without flapping on transient undefined", async () => {
  const answer = answerOf({
    supervised: [["archive"], ["watch"], ["voice", "run", "server"]],
  });
  let voiceFp: string | undefined = "fp-initial";
  const { children, machine, started, stopped } = fakeMachine(answer);
  machine.fingerprints = () =>
    Promise.resolve(
      voiceFp !== undefined ? { "voice run server": voiceFp } : {}
    );
  const supervisor = supervisorOf(machine);

  await supervisor.reconcile();
  expect(started).toEqual([["archive"], ["watch"], ["voice", "run", "server"]]);
  expect(stopped).toEqual([]);

  // Same fingerprint: no restart.
  await supervisor.reconcile();
  expect(stopped).toEqual([]);
  expect(started.length).toBe(3);

  // Transient undefined fingerprint: keep running child alive (never flap).
  voiceFp = undefined;
  await supervisor.reconcile();
  expect(stopped).toEqual([]);
  expect(started.length).toBe(3);

  // Backup config edited -> new fingerprint -> stop old voice child (pid 3) and start a fresh one immediately.
  voiceFp = "fp-with-backup";
  await supervisor.reconcile();
  expect(stopped).toEqual([3]);
  expect(started).toEqual([
    ["archive"],
    ["watch"],
    ["voice", "run", "server"],
    ["voice", "run", "server"],
  ]);

  // When the stopped old voice child finishes exiting, it must not spawn a duplicate restart.
  children[2]?.ended();
  await later();
  expect(started.length).toBe(4);
});

test("a restart of the bridges starts their runner once, as the one asked for, even while the last one waits to come back", async () => {
  const { children, machine, started, stopped, waits } = waitingMachine(
    answerOf({ supervised: [["archive"], ["bridge", "run"]] })
  );
  let stamp = "never";
  const startedAs: (string | undefined)[] = [];
  const { start } = machine;
  machine.start = (name, args, fingerprint) => {
    if (name === "bridge run") {
      startedAs.push(fingerprint);
    }
    return start(name, args);
  };
  machine.fingerprints = () => Promise.resolve({ "bridge run": stamp });
  const supervisor = supervisorOf(machine);
  await supervisor.reconcile();
  stamp = "added-line";
  await supervisor.reconcile();
  await supervisor.reconcile();
  expect(stopped).toEqual([2]);
  expect(startedAs).toEqual(["never", "added-line"]);

  // It crashed, and another network is added before it is back: it starts at once, as the newest restart.
  children[2]?.ended(1);
  await later();
  await supervisor.reconcile();
  expect(startedAs).toHaveLength(2);
  stamp = "added-signal";
  await supervisor.reconcile();
  expect(startedAs).toEqual(["never", "added-line", "added-signal"]);
  expect(supervisor.failures()).toEqual([]);
  // The old delay, ending late, starts no second one.
  waits.at(-1)?.();
  await later();
  await supervisor.reconcile();
  expect(startedAs).toEqual(["never", "added-line", "added-signal"]);
  expect(started).toHaveLength(4);
});

test("Quit keeps the supervisor's page until its nightly ended: a start meanwhile finds it running, never starts a second", async () => {
  const { children, machine } = fakeMachine(
    answerOf({ nightlyEveryMinutes: 1 })
  );
  // A clock that never comes: Quit waits on the nightly's own end.
  machine.wait = () =>
    new Promise(() => {
      // Intentionally unsettled.
    });
  const supervisor = supervisorOf(machine);
  await supervisor.minute();
  const dir = mkdtempSync(join(tmpdir(), "life-supervisor-"));
  const file = join(dir, "setup.url");
  const page = livePage();
  writeFileSync(file, `http://127.0.0.1:${page.port}/#key`);
  const steps: string[] = [];
  const exited = Promise.withResolvers<void>();
  const quit = quitOf({
    exit: () => {
      steps.push("exit");
      exited.resolve();
    },
    hideTray: () => {
      steps.push("tray");
    },
    release: () => {
      steps.push("release");
      void page.stop(true);
      rmSync(file, { force: true });
    },
    stopChildren: () => supervisor.stop(),
  });
  try {
    quit();
    quit();
    await later();
    // The tray is gone and the nightly still runs: the page is still this supervisor's.
    expect(steps).toEqual(["tray"]);
    expect(
      await activateExistingSupervisor({
        file,
        open: () => Promise.resolve(true),
      })
    ).toBe("activated");
    children[2]?.ended();
    await exited.promise;
    expect(steps).toEqual(["tray", "release", "exit"]);
    expect(
      await activateExistingSupervisor({
        file,
        open: () => Promise.resolve(true),
      })
    ).toBe("takeover");
  } finally {
    await page.stop(true);
    rmSync(dir, { force: true, recursive: true });
  }
});

test("an update's hand-off runs after every child stopped, while the page stays held until immediately before exit", async () => {
  // regression case: velopack-waits-for-supervisor
  const steps: string[] = [];
  const exited = Promise.withResolvers<void>();
  const quit = quitOf({
    exit: () => {
      steps.push("exit");
      exited.resolve();
    },
    hideTray: () => {
      steps.push("tray");
    },
    release: () => {
      steps.push("release");
    },
    stopChildren: () => {
      steps.push("children");
      return Promise.resolve();
    },
  });
  quit(async () => {
    steps.push("handoff");
    await later();
    steps.push("handoff done");
  });
  // A second ask, the tray's Quit during the hand-off: nothing runs twice.
  quit();
  await exited.promise;
  expect(steps).toEqual([
    "tray",
    "children",
    "handoff",
    "handoff done",
    "release",
    "exit",
  ]);
});

test("a hand-off that failed still lets the supervisor exit, Life started again unchanged", async () => {
  const steps: string[] = [];
  const exited = Promise.withResolvers<void>();
  quitOf({
    exit: () => {
      steps.push("exit");
      exited.resolve();
    },
    hideTray: () => {
      steps.push("tray");
    },
    release: () => {
      steps.push("release");
    },
    stopChildren: () => Promise.resolve(),
  })(
    () => Promise.reject(new Error("Update.exe missing")),
    () => {
      steps.push("restart");
    }
  );
  await exited.promise;
  expect(steps).toEqual(["tray", "release", "restart", "exit"]);
});

test("a child whose stop failed during reconcile stays tracked, so update shutdown still blocks on it", async () => {
  const answer = answerOf({ supervised: [["archive"], ["watch"]] });
  const { machine, stopped } = fakeMachine(answer);
  machine.stop = (child) => {
    stopped.push(child.pid);
    if (child.pid === 2) {
      throw new Error("taskkill pid 2 failed");
    }
  };
  const supervisor = supervisorOf(machine);
  await supervisor.reconcile();
  answer.supervised = [["archive"]];
  await expect(supervisor.reconcile()).rejects.toThrow("taskkill pid 2 failed");
  const steps: string[] = [];
  const exited = Promise.withResolvers<void>();
  quitOf({
    exit: () => {
      steps.push("exit");
      exited.resolve();
    },
    hideTray: () => {
      steps.push("tray");
    },
    release: () => {
      steps.push("release");
    },
    stopChildren: () => supervisor.stop(),
  })(() => {
    steps.push("handoff");
    return Promise.resolve();
  });
  await exited.promise;
  expect(stopped.filter((pid) => pid === 2).length).toBe(2);
  expect(steps).toEqual(["tray", "release", "exit"]);
});

test("stop attempts every child and awaits nightly even when one child's stop throws, keeping the failed child tracked", async () => {
  const answer = answerOf({
    supervised: [["archive"], ["watch"], ["gateway"]],
  });
  const { children, machine, stopped } = fakeMachine(answer);
  const pendingWait = Promise.withResolvers<void>();
  machine.wait = () => pendingWait.promise;
  let failPid1 = true;
  machine.stop = (child) => {
    stopped.push(child.pid);
    if (child.pid === 1 && failPid1) {
      throw new Error("taskkill pid 1 failed");
    }
  };
  const supervisor = supervisorOf(machine);
  await supervisor.reconcile();
  supervisor.nightly();
  expect(supervisor.isNightlyRunning()).toBe(true);

  let settled = false;
  const stopping = supervisor.stop();
  const observed = stopping
    .then(() => {
      settled = true;
    })
    .catch(() => {
      settled = true;
    });
  await later();
  // Other children were still stopped, and stop() is still waiting on nightly.
  expect(stopped).toEqual([1, 2, 3]);
  expect(settled).toBe(false);

  // Nightly finishes cleanly; stop() then rejects with the first stop error.
  children[3]?.ended();
  await observed;
  await expect(stopping).rejects.toThrow("taskkill pid 1 failed");
  expect(supervisor.isNightlyRunning()).toBe(false);

  // Failed child stayed tracked while the other children were dropped.
  stopped.length = 0;
  failPid1 = false;
  await supervisor.stop();
  expect(stopped).toEqual([1]);
});

test("reconcile attempts every needed stop before throwing, keeping only failed children tracked", async () => {
  const answer = answerOf({
    supervised: [["archive"], ["watch"], ["gateway"]],
  });
  const { machine, stopped } = fakeMachine(answer);
  let failPid1 = true;
  machine.stop = (child) => {
    stopped.push(child.pid);
    if (child.pid === 1 && failPid1) {
      throw new Error("taskkill pid 1 failed");
    }
  };
  const supervisor = supervisorOf(machine);
  await supervisor.reconcile();

  answer.supervised = [];
  await expect(supervisor.reconcile()).rejects.toThrow("taskkill pid 1 failed");
  expect(stopped).toEqual([1, 2, 3]);

  // Only the failed child remains tracked when stop() runs next.
  stopped.length = 0;
  failPid1 = false;
  await supervisor.stop();
  expect(stopped).toEqual([1]);
});

test("reconcile restarts stopped children even when another child refuses to stop", async () => {
  const answer = answerOf({
    supervised: [["gateway"], ["voice"]],
  });
  const { machine, started, stopped } = fakeMachine(answer);
  let failPid1 = true;
  machine.stop = (child) => {
    stopped.push(child.pid);
    if (child.pid === 1 && failPid1) {
      throw new Error("taskkill pid 1 failed");
    }
  };
  let generation = "v1";
  machine.fingerprints = () =>
    Promise.resolve({ gateway: generation, voice: generation });
  const supervisor = supervisorOf(machine);
  await supervisor.reconcile();
  expect(started).toEqual([["gateway"], ["voice"]]);

  // Both fingerprints change; gateway refuses to stop, voice stops and must restart.
  generation = "v2";
  await expect(supervisor.reconcile()).rejects.toThrow("taskkill pid 1 failed");
  expect(stopped).toEqual([1, 2]);
  expect(started).toEqual([["gateway"], ["voice"], ["voice"]]);

  // Subsequent reconcile still sees gateway tracked and does not double-start voice.
  stopped.length = 0;
  await expect(supervisor.reconcile()).rejects.toThrow("taskkill pid 1 failed");
  expect(stopped).toEqual([1]);
  expect(started).toEqual([["gateway"], ["voice"], ["voice"]]);

  // Once gateway can stop, stop() cleans up both tracked children.
  stopped.length = 0;
  failPid1 = false;
  await supervisor.stop();
  expect(stopped).toEqual([1, 3]);
});

test("an update whose children wouldn't stop is not handed off: Life starts again unchanged", async () => {
  const steps: string[] = [];
  const exited = Promise.withResolvers<void>();
  quitOf({
    exit: () => {
      steps.push("exit");
      exited.resolve();
    },
    hideTray: () => {
      steps.push("tray");
    },
    release: () => {
      steps.push("release");
    },
    stopChildren: () => Promise.reject(new Error("taskkill failed")),
  })(
    () => {
      steps.push("handoff");
      return Promise.resolve();
    },
    () => {
      steps.push("restart");
    }
  );
  await exited.promise;
  expect(steps).toEqual(["tray", "release", "restart", "exit"]);
});

test("Quit releases the page and exits even when stopping the children failed", async () => {
  // regression case: supervisor-failure-visible
  const steps: string[] = [];
  const exited = Promise.withResolvers<void>();
  quitOf({
    exit: () => {
      steps.push("exit");
      exited.resolve();
    },
    hideTray: () => {
      steps.push("tray");
    },
    release: () => {
      steps.push("release");
    },
    stopChildren: () => Promise.reject(new Error("taskkill missing")),
  })();
  await exited.promise;
  expect(steps).toEqual(["tray", "release", "exit"]);
  expect(
    logEvents(logFileOf(clock().toISOString()), "run.error").findLast(
      (event) => event.step === "supervisor"
    )
  ).toMatchObject({
    error: "taskkill missing",
    step: "supervisor",
  });
});

test("settings-open-at-login-live: every changed known login value is applied once", async () => {
  const answer = answerOf({ openAtLogin: true });
  const { machine } = fakeMachine(answer);
  const applied: boolean[] = [];
  machine.applyOpenAtLogin = (on) => {
    applied.push(on);
  };
  const supervisor = supervisorOf(machine);
  await supervisor.reconcile();
  await supervisor.reconcile();
  answer.openAtLogin = false;
  await supervisor.reconcile();
  answer.openAtLogin = true;
  await supervisor.reconcile();
  expect(applied).toEqual([true, false, true]);
  await supervisor.stop();
});

test("settings-open-at-login-retries-on-failure: a failed Run key write retries on the next reconcile", async () => {
  const answer = answerOf({ openAtLogin: true });
  const { machine } = fakeMachine(answer);
  let attempts = 0;
  machine.applyOpenAtLogin = () => {
    attempts += 1;
    return attempts >= 2;
  };
  const supervisor = supervisorOf(machine);
  await supervisor.reconcile();
  await supervisor.reconcile();
  await supervisor.reconcile();
  expect(attempts).toBe(2);
  await supervisor.stop();
});

describe("hygiene regressions", () => {
  it("supervisor-failure-visible: reconciliation propagates failure and the next read recovers", async () => {
    const { machine } = fakeMachine(answerOf({}));
    const read = machine.app;
    machine.app = () => Promise.reject(new Error("setup unavailable"));
    const supervisor = supervisorOf(machine);
    await expect(supervisor.reconcile()).rejects.toThrow("setup unavailable");
    machine.app = read;
    await expect(supervisor.reconcile()).resolves.toMatchObject({
      started: true,
    });
  });
});

describe("D2 instant Windows startup setup open and recovery", () => {
  test("startupPageOf maps minimal local startup state and durable cursor to automatic resume or none", () => {
    // A key still to save comes before pairing and opens without an explicit step param.
    expect(
      startupPageOf({
        isBackupKeyUnsaved: true,
        needsSpeechRecheck: true,
        phonePaired: false,
        started: true,
      })
    ).toEqual({ open: true, step: undefined });
    // Even after pairing or cursor="done", unsaved key recovery retains precedence.
    expect(
      startupPageOf({
        isBackupKeyUnsaved: true,
        needsSpeechRecheck: false,
        phonePaired: true,
        setupCursor: "done",
        started: true,
      })
    ).toEqual({ open: true, step: undefined });
    expect(
      startupPageOf({
        isBackupKeyUnsaved: false,
        needsSpeechRecheck: false,
        phonePaired: false,
        setupCursor: "sources",
        started: false,
      })
    ).toEqual({ open: true, step: undefined });
    expect(
      startupPageOf({
        isBackupKeyUnsaved: false,
        needsSpeechRecheck: false,
        phonePaired: false,
        setupCursor: null,
        started: true,
      })
    ).toEqual({ open: true, step: undefined });
    expect(
      startupPageOf({
        isBackupKeyUnsaved: false,
        needsSpeechRecheck: false,
        phonePaired: false,
        setupCursor: "sources",
        started: true,
      })
    ).toEqual({ open: true, step: undefined });
    // "done" (e.g. Pair later) does not reopen setup automatically.
    expect(
      startupPageOf({
        isBackupKeyUnsaved: false,
        needsSpeechRecheck: false,
        phonePaired: false,
        setupCursor: "done",
        started: true,
      })
    ).toEqual({ open: false });
    expect(
      startupPageOf({
        isBackupKeyUnsaved: false,
        needsSpeechRecheck: true,
        phonePaired: true,
        started: true,
      })
    ).toEqual({ open: true, step: "langs" });
    expect(
      startupPageOf({
        isBackupKeyUnsaved: false,
        needsSpeechRecheck: false,
        phonePaired: true,
        setupCursor: "sources",
        started: true,
      })
    ).toEqual({ open: false });
  });

  test("opens immediately on startup and never duplicates when reconcile finishes later", async () => {
    const opened: (string | undefined)[] = [];
    let notified = 0;
    const opener = startupSetupOpenerOf({
      onOpened: () => {
        notified += 1;
      },
      open: (step) => {
        opened.push(step);
        return Promise.resolve(true);
      },
      readState: () => ({
        isBackupKeyUnsaved: false,
        needsSpeechRecheck: false,
        phonePaired: false,
        started: false,
      }),
    });

    expect(await opener.attemptInitial()).toBe("opened");
    expect(
      await opener.onReconcile({ phonePaired: false, started: false })
    ).toBe("already_handled");
    expect(opened).toEqual([undefined]);
    expect(notified).toBe(1);
    expect(opener.status()).toBe("settled");
  });

  test("recovers once on reconcile after a first-read failure without duplicating on later minutes", async () => {
    const opened: (string | undefined)[] = [];
    const errors: unknown[] = [];
    const opener = startupSetupOpenerOf({
      onError: (err) => {
        errors.push(err);
      },
      open: (step) => {
        opened.push(step);
        return Promise.resolve(true);
      },
      readState: () => {
        throw new Error("settings locked");
      },
    });

    expect(await opener.attemptInitial()).toBe("read_error");
    expect(errors).toHaveLength(1);
    expect(opened).toEqual([]);
    expect(opener.status()).toBe("pending");

    expect(
      await opener.onReconcile({ phonePaired: false, started: true })
    ).toBe("opened");
    expect(
      await opener.onReconcile({ phonePaired: false, started: true })
    ).toBe("already_handled");
    expect(opened).toEqual([undefined]);
  });

  test("slow initial read racing with reconcile or manual tray click never opens a duplicate tab", async () => {
    const slow = Promise.withResolvers<{
      isBackupKeyUnsaved: boolean;
      needsSpeechRecheck: boolean;
      phonePaired: boolean;
      started: boolean;
    }>();
    const opened: (string | undefined)[] = [];
    const opener = startupSetupOpenerOf({
      open: (step) => {
        opened.push(step);
        return Promise.resolve(true);
      },
      readState: () => slow.promise,
    });

    const initial = opener.attemptInitial();
    expect(
      await opener.onReconcile({ phonePaired: false, started: false })
    ).toBe("opened");
    slow.resolve({
      isBackupKeyUnsaved: false,
      needsSpeechRecheck: false,
      phonePaired: false,
      started: false,
    });
    expect(await initial).toBe("already_handled");
    expect(opened).toEqual([undefined]);

    // Manual tray click while a slow initial read is pending suppresses automatic open.
    const slow2 = Promise.withResolvers<{
      isBackupKeyUnsaved: boolean;
      needsSpeechRecheck: boolean;
      phonePaired: boolean;
      started: boolean;
    }>();
    const opened2: (string | undefined)[] = [];
    const opener2 = startupSetupOpenerOf({
      open: (step) => {
        opened2.push(step);
        return Promise.resolve(true);
      },
      readState: () => slow2.promise,
    });
    const initial2 = opener2.attemptInitial();
    opener2.markOpenedManually();
    slow2.resolve({
      isBackupKeyUnsaved: false,
      needsSpeechRecheck: false,
      phonePaired: false,
      started: false,
    });
    expect(await initial2).toBe("already_handled");
    expect(opened2).toEqual([]);
  });

  test("blocked browser launch reports error once and does not spam retries on subsequent reconciles", async () => {
    const errors: unknown[] = [];
    let attempts = 0;
    const opener = startupSetupOpenerOf({
      onError: (err) => {
        errors.push(err);
      },
      open: () => {
        attempts += 1;
        return Promise.resolve(false);
      },
      readState: () => ({
        isBackupKeyUnsaved: false,
        needsSpeechRecheck: false,
        phonePaired: false,
        started: false,
      }),
    });

    expect(await opener.attemptInitial()).toBe("failed");
    expect(
      await opener.onReconcile({ phonePaired: false, started: false })
    ).toBe("already_handled");
    expect(attempts).toBe(1);
    expect(errors).toHaveLength(1);
    expect(opener.status()).toBe("failed");
  });

  test.each([false, true])(
    "already configured host opens no setup page on startup or reconcile (speech to check again: %p)",
    async (needsSpeechRecheck) => {
      let attempts = 0;
      const opener = startupSetupOpenerOf({
        open: () => {
          attempts += 1;
          return Promise.resolve(true);
        },
        readState: () => ({
          isBackupKeyUnsaved: false,
          needsSpeechRecheck,
          phonePaired: true,
          started: true,
        }),
      });

      expect(await opener.attemptInitial()).toBe("skipped");
      expect(
        await opener.onReconcile({ phonePaired: true, started: true })
      ).toBe("already_handled");
      expect(attempts).toBe(0);
      expect(opener.status()).toBe("settled");
    }
  );

  test("activateExistingSupervisor distinguishes live activation, blocked browser, and dead setup server takeover", async () => {
    const dir = mkdtempSync(join(tmpdir(), "life-activate-"));
    const file = join(dir, "setup.url");
    writeFileSync(file, "http://127.0.0.1:41234/#secret-fragment");
    try {
      const probed: string[] = [];
      const opened: string[] = [];
      expect(
        await activateExistingSupervisor({
          file,
          open: (url) => {
            opened.push(url);
            return Promise.resolve(true);
          },
          reachPage: (url) => {
            probed.push(url);
            return Promise.resolve();
          },
          urlOf: (url) => `${url}&step=pair`,
        })
      ).toBe("activated");
      expect(probed).toEqual(["http://127.0.0.1:41234/"]);
      // It opens where Open Life would.
      expect(opened).toEqual([
        "http://127.0.0.1:41234/#secret-fragment&step=pair",
      ]);

      // Blocked browser during repeated activation never triggers takeover of a live supervisor.
      expect(
        await activateExistingSupervisor({
          file,
          open: () => Promise.resolve(false),
          reachPage: () => Promise.resolve(),
        })
      ).toBe("activation_failed");

      // Unavailable setup server triggers takeover.
      expect(
        await activateExistingSupervisor({
          file,
          open: () => Promise.resolve(true),
          reachPage: () => Promise.reject(new Error("ECONNREFUSED")),
        })
      ).toBe("takeover");
    } finally {
      rmSync(dir, { force: true, recursive: true });
    }
  });
});

test("an update waits for a running import and a live voice conversation, as for the nightly", async () => {
  const { children, machine } = fakeMachine(answerOf({ supervised: [] }));
  const supervisor = supervisorOf(machine);
  expect(supervisor.isIdle()).toBe(false);
  await supervisor.reconcile();
  expect(supervisor.isIdle()).toBe(true);
  mkdirSync(IMPORTS_DIR, { recursive: true });
  const importing = takeOwned(IMPORT_LOCK, "chatgpt");
  expect(supervisor.isIdle()).toBe(false);
  releasePath(IMPORT_LOCK, importing ?? undefined);
  expect(supervisor.isIdle()).toBe(true);
  const talking = takeOwned(LIVE_VOICE_LOCK);
  expect(supervisor.isIdle()).toBe(false);
  releasePath(LIVE_VOICE_LOCK, talking ?? undefined);
  expect(supervisor.isIdle()).toBe(true);
  supervisor.nightly();
  expect(supervisor.isIdle()).toBe(false);
  children.at(-1)?.ended();
  await later();
  expect(supervisor.isIdle()).toBe(true);
});

test("a Life that can't start takes the update that repairs it, never during a try", async () => {
  const { machine } = fakeMachine(answerOf({ supervised: [] }));
  let refuse: (error: Error) => void = () => undefined;
  let tries = 0;
  machine.admit = () => {
    tries += 1;
    return new Promise((_resolve, reject) => {
      refuse = reject;
    });
  };
  const supervisor = supervisorOf(machine);
  const failing = async () => {
    const run = supervisor.reconcile().catch(() => undefined);
    await later();
    expect(supervisor.isIdle()).toBe(false);
    refuse(new Error("made up"));
    await run;
    expect(supervisor.isIdle()).toBe(true);
  };
  await failing();
  await failing();
  // Quit for the update: no try starts under it.
  await supervisor.stop();
  await supervisor.reconcile();
  expect(tries).toBe(2);
});

test("windows-move-parked-routing: damaged marker routes a paired install to Move", () => {
  const dir = mkdtempSync(join(tmpdir(), "parked-"));
  try {
    mkdirSync(join(dir, "move-parked.json"));
    expect(
      startupPageOf({
        ...readStartupSetupState(dir),
        started: true,
        phonePaired: true,
      })
    ).toEqual({ open: true, step: "move" });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("windows-move-parked-routing: lifeUrlOf and startupSetupOpenerOf.onReconcile route a parked PC to #move", async () => {
  const base = "http://127.0.0.1:4321/#k=secret";
  expect(
    lifeUrlOf(base, () => ({
      isBackupKeyUnsaved: false,
      moveParked: true,
      needsSpeechRecheck: false,
      phonePaired: true,
      started: true,
    }))
  ).toBe("http://127.0.0.1:4321/#k=secret&step=move");

  expect(
    lifeUrlOf(base, () => ({
      isBackupKeyUnsaved: false,
      moveParked: false,
      needsSpeechRecheck: false,
      phonePaired: true,
      started: true,
    }))
  ).toBe("http://127.0.0.1:4321/overview#k=secret");

  const opened: (string | undefined)[] = [];
  const opener = startupSetupOpenerOf({
    open: (step) => {
      opened.push(step);
      return Promise.resolve(true);
    },
    readState: () => {
      throw new Error("initial read failed");
    },
  });
  expect(await opener.attemptInitial()).toBe("read_error");
  expect(
    await opener.onReconcile({
      moveParked: true,
      phonePaired: true,
      started: true,
    })
  ).toBe("opened");
  expect(opened).toEqual(["move"]);
});

test("windows-open-life-window: launches native life-window.exe for /overview and falls back cleanly when unavailable", async () => {
  const overviewUrl = "http://127.0.0.1:4193/overview#secret-key";
  const setupUrl = "http://127.0.0.1:4193/#secret-key&step=pair";
  const launched: { exe: string; url: string }[] = [];
  const fellBack: string[] = [];

  // Overview URL with helper present launches native host window without touching browser fallback.
  expect(
    await openLifeWindow(overviewUrl, {
      fallback: (u) => {
        fellBack.push(u);
        return Promise.resolve(true);
      },
      helper: () => "C:\\Life\\life-window.exe",
      spawn: (exe, url) => {
        launched.push({ exe, url });
        return Promise.resolve("running");
      },
    })
  ).toBe(true);
  expect(launched).toEqual([
    { exe: "C:\\Life\\life-window.exe", url: overviewUrl },
  ]);
  expect(fellBack).toEqual([]);

  // Exit code 2 (no WebView2 runtime) falls back to browser cleanly.
  expect(
    await openLifeWindow(overviewUrl, {
      fallback: (u) => {
        fellBack.push(u);
        return Promise.resolve(true);
      },
      helper: () => "C:\\Life\\life-window.exe",
      spawn: () => Promise.resolve("no_webview2"),
    })
  ).toBe(true);
  expect(fellBack).toEqual([overviewUrl]);

  // Setup URLs and missing helper go straight to fallback.
  expect(
    await openLifeWindow(setupUrl, {
      fallback: (u) => {
        fellBack.push(u);
        return Promise.resolve(true);
      },
      helper: () => "C:\\Life\\life-window.exe",
    })
  ).toBe(true);
  expect(fellBack).toEqual([overviewUrl, setupUrl]);

  expect(
    await openLifeWindow(overviewUrl, {
      fallback: (u) => {
        fellBack.push(u);
        return Promise.resolve(true);
      },
      helper: () => undefined,
    })
  ).toBe(true);
  expect(fellBack).toEqual([overviewUrl, setupUrl, overviewUrl]);
});

test("prepareStorage child runs once before any helper starts, stops cleanly on quit, and failures never block startup", async () => {
  const order: string[] = [];
  const f = fakeMachine(answerOf({ supervised: [["gateway"], ["archive"]] }));
  const storageChild = fakeChild(99);
  const sup = supervisorOf({
    ...f.machine,
    admit: () => {
      order.push("admit");
      return Promise.resolve();
    },
    prepareStorage: () => {
      order.push("prepareStorage");
      expect(f.started).toEqual([]);
      return storageChild;
    },
    start: (name, args) => {
      order.push(`start:${name}`);
      return f.machine.start(name, args);
    },
  });
  const pending = sup.reconcile();
  await later();
  // While the storage child is running, no helper (not even gateway) has started yet.
  expect(f.started).toEqual([]);
  storageChild.ended(0);
  await pending;
  await sup.reconcile();
  expect(order.slice(0, 3)).toEqual([
    "prepareStorage",
    "start:gateway",
    "admit",
  ]);
  expect(order.filter((e) => e === "prepareStorage")).toHaveLength(1);
  expect(f.started).toEqual([["gateway"], ["archive"]]);

  // Quit while prepareStorage is running stops the storage child cleanly and starts no helpers.
  const fQuit = fakeMachine(
    answerOf({ supervised: [["gateway"], ["archive"]] })
  );
  const inflight = fakeChild(101);
  const supQuit = supervisorOf({
    ...fQuit.machine,
    prepareStorage: () => inflight,
  });
  const pendingQuit = supQuit.reconcile();
  await later();
  await supQuit.stop();
  expect(fQuit.stopped).toContain(101);
  inflight.ended(1);
  await pendingQuit;
  expect(fQuit.started).toEqual([]);

  // A throwing prepareStorage never blocks startup.
  const f2 = fakeMachine(answerOf({ supervised: [["gateway"], ["archive"]] }));
  const sup2 = supervisorOf({
    ...f2.machine,
    prepareStorage: () => {
      throw new Error("EFS refused");
    },
  });
  await sup2.reconcile();
  expect(f2.started).toEqual([["gateway"], ["archive"]]);
});

test("update starts skip storage encryption, and slow passes emit tray heartbeats with an encrypting row", async () => {
  expect(
    shouldRunStoragePassAtStart({
      alreadyEncrypted: false,
      eligible: true,
      updateInProgress: true,
    })
  ).toBe(false);
  expect(
    shouldRunStoragePassAtStart({
      alreadyEncrypted: true,
      eligible: true,
      updateInProgress: true,
    })
  ).toBe(false);
  expect(
    shouldRunStoragePassAtStart({
      alreadyEncrypted: false,
      eligible: true,
      updateInProgress: false,
    })
  ).toBe(true);
  expect(
    shouldRunStoragePassAtStart({
      alreadyEncrypted: true,
      eligible: false,
      updateInProgress: false,
    })
  ).toBe(true);

  const baseMenu = {
    broken: false,
    rows: [],
    showExportRecordings: false,
    showTeachVoice: false,
  };
  expect(withEncryptingRow(baseMenu, false).rows).toEqual([]);
  expect(withEncryptingRow(baseMenu, true).rows).toEqual([
    { dot: "connecting", text: "Encrypting Life’s files…" },
  ]);

  const states: boolean[] = [];
  const f = fakeMachine(answerOf({ supervised: [["gateway"]] }));
  const slowChild = fakeChild(202);
  let supRef: ReturnType<typeof supervisorOf> | undefined;
  supRef = supervisorOf({
    ...f.machine,
    onStorageStateChange: () => {
      states.push(supRef?.isPreparingStorage() === true);
    },
    prepareStorage: () => slowChild,
  });
  const pending = supRef.reconcile();
  await later();
  expect(supRef.isPreparingStorage()).toBe(true);
  expect(states).toEqual([true]);
  slowChild.ended(0);
  await pending;
  expect(supRef.isPreparingStorage()).toBe(false);
  expect(states).toEqual([true, false]);
});
