import { Database } from "bun:sqlite";
import {
  afterEach,
  expect,
  mock,
  setDefaultTimeout,
  spyOn,
  test,
} from "bun:test";
import { EventEmitter } from "node:events";
// biome-ignore lint/performance/noNamespaceImport: a test spies on its functions
import * as fs from "node:fs";
import {
  appendFileSync,
  mkdtempSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
// biome-ignore lint/performance/noNamespaceImport: a test spies on its functions
import * as clock from "./clock";
import { fileAt, foldersOf, onFileChange } from "./file-trigger";
// biome-ignore lint/performance/noNamespaceImport: a test spies on its functions
import * as files from "./files";
// biome-ignore lint/performance/noNamespaceImport: a test spies on its functions
import * as logs from "./log";

// Regression case: trigger-reliability. A full check loads the Mac (load 90+): timers fire late and FSEvents can hold an
// event back for many seconds. So the trigger's logic is tested on a watch the test speaks for (`scriptedWatch`), a
// run's cause is its `byFallback`, never how soon it came, and every wait is a bound on the slow side only. The real
// watch keeps its own tests of delivery alone (a burst, a rename, a new file, a deletion), on their own long bound.

// A wait's bound (`until`) fits inside a test's, run alone or in the full check.
setDefaultTimeout(30_000);

const stops: (() => void)[] = [];
// A test that fails midway still stops its triggers and restores its spies: a live one would log into the next test.
afterEach(() => {
  for (const stop of stops.splice(0)) {
    stop();
  }
  mock.restore();
});

/** Waits for what a timer or a watch brings; the bound is only how long a failure takes to show. */
const until = async (done: () => boolean, ms = 10_000) => {
  const end = Date.now() + ms;
  while (!done() && Date.now() < end) {
    // biome-ignore lint/performance/noAwaitInLoops: waiting on a timer or a watch
    await Bun.sleep(10);
  }
  return done();
};

/** Lets a released run end and what it owes start: promise steps only, so no timer (a fallback) can come between. */
const drained = async () => {
  for (let i = 0; i < 20; i += 1) {
    // biome-ignore lint/performance/noAwaitInLoops: one promise step at a time
    await Promise.resolve();
  }
};

/** The real watch's tests: FSEvents on a Mac loaded by a full check can hold an event back for many seconds. */
const REAL_WATCH_MS = 60_000;
/** A fallback no test waits long enough to see: a run is then the watch's. */
const FALLBACK_OFF_MS = 10 * REAL_WATCH_MS;

/** A watch the test speaks for: `hear()` is the event a real watch sends for the file; `fail()` its error. */
function scriptedWatch() {
  let listener: ((kind: string, file: string) => void) | undefined;
  let latest: EventEmitter | undefined;
  let armed = 0;
  spyOn(fs, "watch").mockImplementation(((
    _: string,
    heard: typeof listener
  ) => {
    listener = heard;
    armed += 1;
    latest = Object.assign(new EventEmitter(), { close: () => undefined });
    return latest;
  }) as never);
  return {
    /** How many watches the trigger armed. */
    armed: () => armed,
    fail: () => latest?.emit("error", new Error("made-up")),
    hear: (file = "lines.jsonl") => listener?.("change", file),
  };
}

/** Counts the fallbacks: each reads the clock once (and its judge, on a change unheard); nothing else in the trigger does. */
const fallbacksCounted = () => spyOn(clock, "realTime");

/** Waits for the next fallback. */
const fallbackCame = async (fallbacks: { mock: { calls: unknown[] } }) => {
  const seen = fallbacks.mock.calls.length;
  expect(await until(() => fallbacks.mock.calls.length > seen)).toBe(true);
};

/** A trigger on a fresh file, each run's `byFallback` kept, once the run at start went through. */
async function started(
  fallbackMs = FALLBACK_OFF_MS,
  ran: () => { againInMs?: number } | undefined = () => undefined
) {
  const path = join(mkdtempSync(join(tmpdir(), "trigger-")), "lines.jsonl");
  writeFileSync(path, "");
  const runs: boolean[] = [];
  stops.push(
    onFileChange({
      // FSEvents may split a burst's events up to ~50 ms apart.
      debounceMs: 100,
      fallbackMs,
      job: "test.job",
      ...fileAt(path),
      run: (byFallback) => {
        runs.push(byFallback);
        return ran();
      },
    })
  );
  expect(await until(() => runs.length > 0)).toBe(true);
  // A real watch's event for the file's own creation, late, counts before the test's first step.
  await Bun.sleep(150);
  return { path, runs };
}

/** Whether a run after the first `from` came by the watch, not a fallback. */
const watchRanAfter = (runs: boolean[], from: number) =>
  runs.slice(from).includes(false);

/** The real watches a trigger arms, kept to read their events (spied before the trigger starts). */
const realWatches = () => spyOn(fs, "watch");

/**
 * Until the trigger's real watch reports a write to `probe.txt` (again each second): FSEvents drops what a stream not
 * yet live missed. A file the trigger never runs for, so no probe event can stand in for the event a test checks.
 */
async function watchLive(watches: ReturnType<typeof realWatches>, dir: string) {
  const watcher = watches.mock.results.at(-1)?.value as fs.FSWatcher;
  let heard = false;
  const onChange = (_: string, file: unknown) => {
    heard ||= String(file) === "probe.txt";
  };
  watcher.on("change", onChange);
  const end = Date.now() + REAL_WATCH_MS;
  while (!heard && Date.now() < end) {
    writeFileSync(join(dir, "probe.txt"), String(Date.now()));
    // biome-ignore lint/performance/noAwaitInLoops: one write at a time, until one is heard
    await until(() => heard, 1000);
  }
  watcher.off("change", onChange);
  expect(heard).toBe(true);
}

/** A real watch's test: its live wait, each delivery's, and room for a loaded Mac's setup. */
const realWatchTimeout = (deliveries: number) =>
  (deliveries + 2) * REAL_WATCH_MS;

test(
  "a burst of appends reaches the job through a real watch",
  async () => {
    const watches = realWatches();
    const { path, runs } = await started();
    await watchLive(watches, dirname(path));
    const before = runs.length;
    for (let i = 0; i < 20; i += 1) {
      appendFileSync(path, `{"n":${i}}\n`);
    }
    expect(await until(() => watchRanAfter(runs, before), REAL_WATCH_MS)).toBe(
      true
    );
  },
  realWatchTimeout(1)
);

test("a burst of 20 events runs the job once, by its watch, never per event", async () => {
  const watch = scriptedWatch();
  const { path, runs } = await started();
  const before = runs.length;
  for (let i = 0; i < 20; i += 1) {
    appendFileSync(path, `{"n":${i}}\n`);
    watch.hear();
  }
  expect(await until(() => runs.length > before)).toBe(true);
  // Nothing else can run it: no watch of its own, the fallback ten minutes off.
  await Bun.sleep(300);
  expect(runs.slice(before)).toEqual([false]);
});

test(
  "a file replaced by an atomic rename still triggers, then and after",
  async () => {
    const watches = realWatches();
    const { path, runs } = await started();
    await watchLive(watches, dirname(path));
    const before = runs.length;
    writeFileSync(`${path}.tmp`, "{}\n");
    renameSync(`${path}.tmp`, path);
    expect(await until(() => watchRanAfter(runs, before), REAL_WATCH_MS)).toBe(
      true
    );
    await Bun.sleep(100);
    const ran = runs.length;
    appendFileSync(path, "{}\n");
    expect(await until(() => watchRanAfter(runs, ran), REAL_WATCH_MS)).toBe(
      true
    );
  },
  realWatchTimeout(2)
);

const missesIn = (log: { mock: { calls: unknown[][] } }) =>
  log.mock.calls.filter(([kind]) => kind === "trigger.missed");

test("a deaf watch (dead, or a Mac asleep) is caught by the next fallback, counted as missed, and armed again", async () => {
  const log = spyOn(logs, "log");
  const watch = scriptedWatch();
  const { path, runs } = await started(800);
  // Heard by nothing.
  appendFileSync(path, "{}\n");
  // The next fallback runs it, however young the change.
  expect(await until(() => runs.length >= 2)).toBe(true);
  expect(runs.slice(0, 2)).toEqual([false, true]);
  // No watch event came for it by a later fallback, past its grace: missed, once.
  expect(await until(() => missesIn(log).length === 1)).toBe(true);
  expect(missesIn(log)).toEqual([
    [
      "trigger.missed",
      { file: "lines.jsonl", job: "test.job", watching: true },
    ],
  ]);
  // Armed again: the next change runs by its watch.
  expect(watch.armed()).toBe(2);
  const ran = runs.length;
  appendFileSync(path, "{}\n");
  watch.hear();
  expect(await until(() => watchRanAfter(runs, ran))).toBe(true);
  expect(missesIn(log)).toHaveLength(1);
});

test("a watch that errors is armed again by the fallback", async () => {
  const watch = scriptedWatch();
  const { path, runs } = await started(200);
  expect(watch.armed()).toBe(1);
  watch.fail();
  // The fallback arms a new one, and the next change runs by it.
  expect(await until(() => watch.armed() === 2)).toBe(true);
  const ran = runs.length;
  appendFileSync(path, "{}\n");
  watch.hear();
  expect(await until(() => watchRanAfter(runs, ran))).toBe(true);
});

test("a fallback during a run is kept: it runs once that run ends, still the fallback's", async () => {
  const path = join(mkdtempSync(join(tmpdir(), "trigger-")), "lines.jsonl");
  writeFileSync(path, "");
  let runs = 0;
  const byFallbacks: boolean[] = [];
  let release: () => void = () => undefined;
  const fallbacks = fallbacksCounted();
  stops.push(
    onFileChange({
      debounceMs: 20,
      fallbackMs: 400,
      job: "test.job",
      ...fileAt(path),
      run: async (byFallback) => {
        runs += 1;
        byFallbacks.push(byFallback);
        if (runs === 1) {
          await new Promise<void>((done) => {
            release = done;
          });
        }
      },
      // No watch: a late event for the file's creation would rightly make the next run a heard one.
      statEveryMs: 60_000,
    })
  );
  // The run at start holds past a fallback.
  await fallbackCame(fallbacks);
  expect(runs).toBe(1);
  release();
  // The kept fallback runs as the run ends: promise steps only, before any later fallback could stand in for it.
  await drained();
  expect(runs).toBe(2);
  expect(byFallbacks).toEqual([false, true]);
});

test("a change a deaf watch missed during a long run is still counted missed once the run ends", async () => {
  const log = spyOn(logs, "log");
  scriptedWatch();
  const path = join(mkdtempSync(join(tmpdir(), "trigger-")), "lines.jsonl");
  writeFileSync(path, "");
  let runs = 0;
  let release: () => void = () => undefined;
  stops.push(
    onFileChange({
      debounceMs: 20,
      fallbackMs: 100,
      job: "test.job",
      ...fileAt(path),
      run: async () => {
        runs += 1;
        if (runs === 1) {
          await new Promise<void>((done) => {
            release = done;
          });
        }
      },
    })
  );
  const fallbacks = fallbacksCounted();
  // During the run at start: a change nothing hears, then fallbacks a grace apart (they wait for the run).
  appendFileSync(path, "{}\n");
  await fallbackCame(fallbacks);
  await Bun.sleep(1000);
  await fallbackCame(fallbacks);
  expect(runs).toBe(1);
  release();
  expect(await until(() => runs >= 2)).toBe(true);
  // Counted by a fallback past its 1 s grace: waited for, not sampled.
  expect(await until(() => missesIn(log).length > 0)).toBe(true);
  await Bun.sleep(300);
  expect(missesIn(log)).toHaveLength(1);
});

test("a change a live watch heard during a long run is no miss, though fallbacks came too", async () => {
  const log = spyOn(logs, "log");
  const watch = scriptedWatch();
  const fallbacks = fallbacksCounted();
  const path = join(mkdtempSync(join(tmpdir(), "trigger-")), "lines.jsonl");
  writeFileSync(path, "");
  let runs = 0;
  let release: () => void = () => undefined;
  const stop = onFileChange({
    debounceMs: 20,
    fallbackMs: 100,
    job: "test.job",
    ...fileAt(path),
    run: async () => {
      runs += 1;
      if (runs === 1) {
        await new Promise<void>((done) => {
          release = done;
        });
      }
    },
  });
  stops.push(stop);
  appendFileSync(path, "{}\n");
  watch.hear();
  // Two fallbacks a grace apart (a miss's first sight, then its count) find nothing unheard.
  await fallbackCame(fallbacks);
  await Bun.sleep(1000);
  await fallbackCame(fallbacks);
  release();
  expect(await until(() => runs >= 2)).toBe(true);
  expect(missesIn(log)).toHaveLength(0);
  // Stopped during a run with a fallback due: nothing judged or run after.
  runs = 0;
  appendFileSync(path, "{}\n");
  watch.hear();
  expect(await until(() => runs === 1)).toBe(true);
  await fallbackCame(fallbacks);
  stop();
  release();
  await drained();
  expect(runs).toBe(1);
  expect(missesIn(log)).toHaveLength(0);
});

test("a change heard during a run, then one a watch gone deaf missed, is counted missed once", async () => {
  const log = spyOn(logs, "log");
  const watch = scriptedWatch();
  const path = join(mkdtempSync(join(tmpdir(), "trigger-")), "lines.jsonl");
  writeFileSync(path, "");
  let release: () => void = () => undefined;
  stops.push(
    onFileChange({
      debounceMs: 20,
      fallbackMs: 100,
      job: "test.job",
      ...fileAt(path),
      run: () =>
        new Promise<void>((done) => {
          release = done;
        }),
    })
  );
  appendFileSync(path, "{}\n");
  watch.hear();
  // Deaf without an error: the next change is heard by nothing.
  appendFileSync(path, "{}\n");
  expect(await until(() => missesIn(log).length === 1)).toBe(true);
  release();
});

test("a change found by a fallback is never counted missed after its stop", async () => {
  const log = spyOn(logs, "log");
  scriptedWatch();
  const path = join(mkdtempSync(join(tmpdir(), "trigger-")), "lines.jsonl");
  writeFileSync(path, "");
  let runs = 0;
  let stop: () => void = () => undefined;
  stop = onFileChange({
    debounceMs: 20,
    fallbackMs: 300,
    job: "test.job",
    ...fileAt(path),
    run: () => {
      runs += 1;
      // Found (and run) by the first fallback; stopped there, before the one that would count it, however loaded the Mac.
      if (runs === 2) {
        stop();
      }
    },
  });
  stops.push(() => stop());
  appendFileSync(path, "{}\n");
  expect(await until(() => runs >= 2)).toBe(true);
  await Bun.sleep(1500);
  expect(runs).toBe(2);
  expect(missesIn(log)).toHaveLength(0);
});

test("runs never overlap, a change during one runs it once more, and none runs after its stop", async () => {
  const watch = scriptedWatch();
  const path = join(mkdtempSync(join(tmpdir(), "trigger-")), "lines.jsonl");
  writeFileSync(path, "");
  let busy = 0;
  let most = 0;
  let runs = 0;
  let release: () => void = () => undefined;
  const stop = onFileChange({
    debounceMs: 20,
    fallbackMs: 60_000,
    job: "test.job",
    ...fileAt(path),
    run: async () => {
      runs += 1;
      busy += 1;
      most = Math.max(most, busy);
      await new Promise<void>((done) => {
        release = done;
      });
      busy -= 1;
    },
  });
  stops.push(stop);
  /** A change the watch heard, its debounce run asked for: a later timer fires after the earlier one. */
  const changed = async () => {
    appendFileSync(path, "{}\n");
    watch.hear();
    await Bun.sleep(40);
  };
  // The run at start holds; two changes meanwhile, each heard and its debounce over.
  await changed();
  await changed();
  expect(runs).toBe(1);
  // Once more, and only by the changes (the fallback is a minute off), and no third.
  release();
  expect(await until(() => runs >= 2)).toBe(true);
  release();
  await drained();
  expect(runs).toBe(2);
  // A change during a run stopped meanwhile runs nothing after.
  await changed();
  expect(runs).toBe(3);
  await changed();
  stop();
  release();
  await drained();
  expect(runs).toBe(3);
  expect(most).toBe(1);
});

// Its settle passed while the run held (500 ms), or was still waiting when the run ended (150 ms); a loaded Mac may
// turn the second into the first, both bound the same way.
test.each([500, 150])(
  "a change heard during a run runs it once more only `debounceMs` after that run ends: never back to back (run held %p ms after it)",
  async (heldMs) => {
    const watch = scriptedWatch();
    const path = join(mkdtempSync(join(tmpdir(), "trigger-")), "lines.jsonl");
    writeFileSync(path, "");
    const starts: number[] = [];
    const ends: number[] = [];
    let release: () => void = () => undefined;
    stops.push(
      onFileChange({
        debounceMs: 300,
        fallbackMs: FALLBACK_OFF_MS,
        job: "test.job",
        ...fileAt(path),
        run: async () => {
          starts.push(performance.now());
          await new Promise<void>((done) => {
            release = done;
          });
          ends.push(performance.now());
        },
      })
    );
    // The run at start holds; a change heard meanwhile.
    appendFileSync(path, "{}\n");
    watch.hear();
    await Bun.sleep(heldMs);
    expect(starts).toHaveLength(1);
    release();
    expect(await until(() => starts.length === 2)).toBe(true);
    expect((starts[1] ?? 0) - (ends[0] ?? 0)).toBeGreaterThanOrEqual(290);
    release();
  }
);

/** A trigger on a fresh folder's `*.jsonl` files, each run's `byFallback` kept, once the run at start went through. */
async function startedOnFolder() {
  const dir = mkdtempSync(join(tmpdir(), "trigger-"));
  const runs: boolean[] = [];
  stops.push(
    onFileChange({
      debounceMs: 100,
      dir,
      fallbackMs: FALLBACK_OFF_MS,
      job: "test.folder",
      named: (n) => n.endsWith(".jsonl"),
      run: (byFallback) => {
        runs.push(byFallback);
      },
    })
  );
  expect(await until(() => runs.length > 0)).toBe(true);
  return { dir, runs };
}

test(
  "a new matching file in the folder reaches the job through a real watch",
  async () => {
    const watches = realWatches();
    const { dir, runs } = await startedOnFolder();
    await watchLive(watches, dir);
    const before = runs.length;
    writeFileSync(join(dir, "more.jsonl"), "{}\n");
    expect(await until(() => watchRanAfter(runs, before), REAL_WATCH_MS)).toBe(
      true
    );
  },
  realWatchTimeout(1)
);

test("a file not named never runs the job; a new one named does", async () => {
  const watch = scriptedWatch();
  const { dir, runs } = await startedOnFolder();
  const before = runs.length;
  writeFileSync(join(dir, "other.txt"), "x");
  watch.hear("other.txt");
  // Nothing else can run it: no watch of its own, the fallback ten minutes off.
  await Bun.sleep(300);
  expect(runs).toHaveLength(before);
  writeFileSync(join(dir, "more.jsonl"), "{}\n");
  watch.hear("more.jsonl");
  expect(await until(() => runs.length > before)).toBe(true);
});

test(
  "a file deleted and made again still triggers",
  async () => {
    const watches = realWatches();
    const { path, runs } = await started();
    await watchLive(watches, dirname(path));
    const before = runs.length;
    unlinkSync(path);
    expect(await until(() => watchRanAfter(runs, before), REAL_WATCH_MS)).toBe(
      true
    );
    await Bun.sleep(200);
    const between = runs.length;
    writeFileSync(path, "{}\n");
    expect(await until(() => watchRanAfter(runs, between), REAL_WATCH_MS)).toBe(
      true
    );
  },
  realWatchTimeout(2)
);

test("a run that leaves work for later runs once more after the time it asks, and no more", async () => {
  const path = join(mkdtempSync(join(tmpdir(), "trigger-")), "lines.jsonl");
  writeFileSync(path, "");
  const runs: number[] = [];
  stops.push(
    onFileChange({
      debounceMs: 20,
      fallbackMs: 60_000,
      job: "test.job",
      ...fileAt(path),
      run: () => {
        runs.push(Date.now());
        return runs.length === 1 ? { againInMs: 300 } : undefined;
      },
      // No watch: a late event for the file's creation would run it early.
      statEveryMs: 60_000,
    })
  );
  expect(await until(() => runs.length >= 2)).toBe(true);
  expect((runs[1] ?? 0) - (runs[0] ?? 0)).toBeGreaterThanOrEqual(290);
  await Bun.sleep(500);
  expect(runs).toHaveLength(2);
});

test("a run asked for later that a change runs first is not run twice", async () => {
  const watch = scriptedWatch();
  let asks = 0;
  let changeDuringRun = () => undefined;
  const { path, runs } = await started(60_000, () => {
    asks -= 1;
    if (asks < 0) {
      return;
    }
    // A change heard during the run that asks for later: its 100 ms debounce comes before the 600 ms asked for.
    changeDuringRun();
    return { againInMs: 600 };
  });
  changeDuringRun = () => {
    appendFileSync(path, "{}\n");
    watch.hear();
  };
  const before = runs.length;
  asks = 1;
  appendFileSync(path, "{}\n");
  watch.hear();
  // The run that asks, then the change's, which covers the one asked for: nothing runs at the 600 ms mark.
  expect(await until(() => runs.length >= before + 2)).toBe(true);
  await Bun.sleep(900);
  expect(runs.slice(before)).toEqual([false, false]);
});

// Regression case: todo-pull-on-store-change. Reminders' store is SQLite a long-lived process writes: no watch hears it.
test("a store a writer holds open (SQLite's WAL), read by stat: each write runs the job, the fallback says it ran it, and nothing is missed", async () => {
  const log = spyOn(logs, "log");
  const dir = mkdtempSync(join(tmpdir(), "trigger-"));
  const db = new Database(join(dir, "Data-1.sqlite"));
  db.exec("PRAGMA journal_mode=WAL; CREATE TABLE t (x)");
  const runs: boolean[] = [];
  stops.push(
    onFileChange({
      debounceMs: 50,
      dir,
      fallbackMs: 1500,
      job: "test.store",
      named: (n) => n.startsWith("Data-") && !n.endsWith("-shm"),
      run: (byFallback) => {
        runs.push(byFallback);
      },
      statEveryMs: 100,
    })
  );
  // Each write is heard by its stat: a run not the fallback's (a fallback with nothing new may run between).
  const heardRuns = () => runs.filter((byFallback) => !byFallback).length;
  expect(await until(() => runs.length > 0)).toBe(true);
  const before = heardRuns();
  db.run("INSERT INTO t VALUES (1)");
  expect(await until(() => heardRuns() === before + 1)).toBe(true);
  db.run("INSERT INTO t VALUES (2)");
  expect(await until(() => heardRuns() === before + 2)).toBe(true);
  expect(await until(() => runs.includes(true))).toBe(true);
  expect(missesIn(log)).toEqual([]);
  db.close();
});

test("a store read by stat, changed just before a fallback that comes first: heard, never the fallback's find", async () => {
  const log = spyOn(logs, "log");
  const dir = mkdtempSync(join(tmpdir(), "trigger-"));
  writeFileSync(join(dir, "Data-1.sqlite"), "");
  const runs: [number, boolean][] = [];
  stops.push(
    onFileChange({
      debounceMs: 2000,
      dir,
      fallbackMs: 800,
      job: "test.store",
      named: (n) => n.startsWith("Data-"),
      run: (byFallback) => {
        runs.push([Date.now(), byFallback]);
      },
      // Its stat never comes before the fallback.
      statEveryMs: 60_000,
    })
  );
  expect(await until(() => runs.length > 0)).toBe(true);
  const from = runs.length;
  const at = Date.now();
  appendFileSync(join(dir, "Data-1.sqlite"), "x");
  // The first run after the change is the heard one, at the end of its full settle.
  const after = () => runs.slice(from);
  expect(await until(() => after().length > 0)).toBe(true);
  expect(after()[0]?.[1]).toBe(false);
  expect((after()[0]?.[0] ?? 0) - at).toBeGreaterThanOrEqual(1900);
  expect(missesIn(log)).toEqual([]);
});

test("a fallback before a run asked for later leaves it its wait: the later run comes on time, not the fallback's", async () => {
  const path = join(mkdtempSync(join(tmpdir(), "trigger-")), "lines.jsonl");
  writeFileSync(path, "");
  const runs: [number, boolean][] = [];
  const at = Date.now();
  stops.push(
    onFileChange({
      debounceMs: 20,
      fallbackMs: 500,
      job: "test.job",
      ...fileAt(path),
      run: (byFallback) => {
        runs.push([Date.now() - at, byFallback]);
        return runs.length === 1 ? { againInMs: 1500 } : undefined;
      },
      // No watch: a late event for the file's creation would run it early.
      statEveryMs: 60_000,
    })
  );
  // A fallback may land with it (both at 1.5 s): it runs right after, as its own.
  expect(await until(() => runs.length >= 2)).toBe(true);
  expect(runs[1]?.[1]).toBe(false);
  expect(runs[1]?.[0]).toBeGreaterThanOrEqual(1400);
});

test("a heard change settles its full wait: a run asked for later, or a fallback queued behind a run, never reads it early", async () => {
  const dir = mkdtempSync(join(tmpdir(), "trigger-"));
  const file = join(dir, "Data-1.sqlite");
  writeFileSync(file, "");
  const runs: [number, boolean][] = [];
  let release: () => void = () => undefined;
  let changedAt = Number.POSITIVE_INFINITY;
  const stamps = spyOn(files, "readFileStamp");
  const fallbacks = fallbacksCounted();
  stops.push(
    onFileChange({
      debounceMs: 1000,
      dir,
      fallbackMs: 300,
      job: "test.store",
      named: (n) => n.startsWith("Data-"),
      run: async (byFallback) => {
        runs.push([Date.now(), byFallback]);
        if (runs.length === 1) {
          // Holds past a fallback (queued behind it), and asks for a run soon after it ends.
          await new Promise<void>((done) => {
            release = done;
          });
          return { againInMs: 100 };
        }
      },
      statEveryMs: 50,
    })
  );
  // A fallback queued behind the run at start, before the change.
  expect(await until(() => runs.length > 0)).toBe(true);
  await fallbackCame(fallbacks);
  appendFileSync(file, "x");
  changedAt = Date.now();
  // The change heard by a stat (a look past it), before the run ends.
  const looked = stamps.mock.calls.length;
  expect(await until(() => stamps.mock.calls.length > looked)).toBe(true);
  release();
  expect(await until(() => runs.length >= 2)).toBe(true);
  // No run before its 1 s settle ends.
  expect((runs[1]?.[0] ?? 0) - changedAt).toBeGreaterThanOrEqual(950);
  expect(runs[1]?.[1]).toBe(false);
});

test("foldersOf: one trigger per folder, naming only that folder's files", () => {
  const folders = foldersOf(["/a/x.jsonl", "/b/y.db", "/a/z.jsonl"]);
  expect(folders.map((f) => f.dir)).toEqual(["/a", "/b"]);
  const [a, b] = folders;
  expect(["x.jsonl", "y.db", "z.jsonl"].filter((n) => a?.named(n))).toEqual([
    "x.jsonl",
    "z.jsonl",
  ]);
  expect(["x.jsonl", "y.db"].filter((n) => b?.named(n))).toEqual(["y.db"]);
});
