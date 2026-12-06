import { Database } from "bun:sqlite";
import { afterEach, expect, mock, spyOn, test } from "bun:test";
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
import { join } from "node:path";
import { fileAt, onFileChange } from "./file-trigger";
// biome-ignore lint/performance/noNamespaceImport: a test spies on its functions
import * as logs from "./log";

// Regression case: trigger-reliability. The real trigger path: a real watch on a temp folder, real writes.

const stops: (() => void)[] = [];
// A test that fails midway still stops its triggers and restores its spies: a live one would log into the next test.
afterEach(() => {
  for (const stop of stops.splice(0)) {
    stop();
  }
  mock.restore();
});

/** A trigger on a fresh file, counting its runs, once the run at start and the file's own creation went through. */
async function started(
  fallbackMs = 60_000,
  ran: () => { againInMs?: number } | undefined = () => undefined
) {
  const path = join(mkdtempSync(join(tmpdir(), "trigger-")), "lines.jsonl");
  writeFileSync(path, "");
  const runs: number[] = [];
  stops.push(
    onFileChange({
      // FSEvents may split a burst's events up to ~50 ms apart.
      debounceMs: 100,
      fallbackMs,
      job: "test.job",
      ...fileAt(path),
      run: () => {
        runs.push(Date.now());
        return ran();
      },
    })
  );
  await Bun.sleep(150);
  return { path, runs };
}

const until = async (done: () => boolean, ms = 3000) => {
  const end = Date.now() + ms;
  while (!done() && Date.now() < end) {
    // biome-ignore lint/performance/noAwaitInLoops: waiting on a real watch
    await Bun.sleep(10);
  }
  return done();
};

test("a burst of 20 appends runs the job well under a second after, once or twice (FSEvents may split a burst), never per append", async () => {
  const { path, runs } = await started();
  const before = runs.length;
  const at = Date.now();
  for (let i = 0; i < 20; i += 1) {
    appendFileSync(path, `{"n":${i}}\n`);
  }
  expect(await until(() => runs.length === before + 1)).toBe(true);
  expect((runs[before] ?? Number.POSITIVE_INFINITY) - at).toBeLessThan(1000);
  await Bun.sleep(300);
  expect(runs.length - before).toBeLessThanOrEqual(2);
});

test("a file replaced by an atomic rename still triggers, then and after", async () => {
  const { path, runs } = await started();
  const before = runs.length;
  writeFileSync(`${path}.tmp`, "{}\n");
  renameSync(`${path}.tmp`, path);
  expect(await until(() => runs.length === before + 1)).toBe(true);
  await Bun.sleep(100);
  appendFileSync(path, "{}\n");
  expect(await until(() => runs.length === before + 2)).toBe(true);
});

const missesIn = (log: { mock: { calls: unknown[][] } }) =>
  log.mock.calls.filter(([kind]) => kind === "trigger.missed");

test("a deaf watch (dead, or a Mac asleep) is caught by the next fallback at once, counted as missed, and armed again", async () => {
  const log = spyOn(logs, "log");
  const deaf = spyOn(fs, "watch").mockImplementation(
    () => Object.assign(new EventEmitter(), { close: () => undefined }) as never
  );
  const { path, runs } = await started(800);
  deaf.mockRestore();
  appendFileSync(path, "{}\n");
  await Bun.sleep(100);
  // Nothing heard it.
  expect(runs).toHaveLength(1);
  // The next fallback runs it, however young the change.
  expect(await until(() => runs.length === 2, 1500)).toBe(true);
  // No watch event came for it by a later fallback, past its grace: missed, once.
  expect(await until(() => missesIn(log).length === 1, 3000)).toBe(true);
  expect(missesIn(log)).toEqual([
    [
      "trigger.missed",
      { file: "lines.jsonl", job: "test.job", watching: true },
    ],
  ]);
  // Armed again: the next change runs at once, not on the fallback.
  await Bun.sleep(50);
  const ran = runs.length;
  const at = Date.now();
  appendFileSync(path, "{}\n");
  expect(await until(() => runs.length === ran + 1)).toBe(true);
  expect((runs[ran] ?? Number.POSITIVE_INFINITY) - at).toBeLessThan(250);
  expect(missesIn(log)).toHaveLength(1);
  log.mockRestore();
});

test("a watch that errors is armed again by the fallback", async () => {
  const real = fs.watch;
  const made: fs.FSWatcher[] = [];
  const watches = spyOn(fs, "watch").mockImplementation(((
    ...args: Parameters<typeof fs.watch>
  ) => {
    const w = real(...args);
    made.push(w);
    return w;
  }) as typeof fs.watch);
  const { path, runs } = await started(200);
  expect(made).toHaveLength(1);
  made[0]?.emit("error", new Error("made-up"));
  // The fallback arms a new one.
  expect(await until(() => made.length === 2, 1000)).toBe(true);
  watches.mockRestore();
  await Bun.sleep(50);
  const ran = runs.length;
  const at = Date.now();
  appendFileSync(path, "{}\n");
  // `>`: a fallback (every 200 ms, it always runs the job) may add one of its own.
  expect(await until(() => runs.length > ran)).toBe(true);
  expect((runs[ran] ?? Number.POSITIVE_INFINITY) - at).toBeLessThan(150);
});

test("a fallback during a run is kept: it runs once that run ends, still the fallback's", async () => {
  const path = join(mkdtempSync(join(tmpdir(), "trigger-")), "lines.jsonl");
  writeFileSync(path, "");
  let runs = 0;
  const byFallbacks: boolean[] = [];
  let release: () => void = () => undefined;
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
  // The run at start holds past one fallback (at 0.4 s); the next is at 0.8 s.
  await Bun.sleep(550);
  expect(runs).toBe(1);
  release();
  // The kept fallback runs as the run ends, not at the next fallback's tick.
  await Bun.sleep(1);
  expect(runs).toBe(2);
  expect(byFallbacks).toEqual([false, true]);
});

test("a change a deaf watch missed during a long run is still counted missed once the run ends", async () => {
  const log = spyOn(logs, "log");
  const deaf = spyOn(fs, "watch").mockImplementation(
    () => Object.assign(new EventEmitter(), { close: () => undefined }) as never
  );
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
  // During the run at start: a change nothing hears, then a fallback (it waits for the run).
  await Bun.sleep(20);
  appendFileSync(path, "{}\n");
  await Bun.sleep(1100);
  expect(runs).toBe(1);
  release();
  expect(await until(() => runs >= 2)).toBe(true);
  // Counted by a fallback past its 1 s grace: waited for, not sampled (a loaded Mac's timers run late).
  expect(await until(() => missesIn(log).length > 0)).toBe(true);
  await Bun.sleep(300);
  expect(missesIn(log)).toHaveLength(1);
  deaf.mockRestore();
  log.mockRestore();
});

test("a change a live watch heard during a long run is no miss, though a fallback came too", async () => {
  const log = spyOn(logs, "log");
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
  await Bun.sleep(150);
  appendFileSync(path, "{}\n");
  await Bun.sleep(1100);
  release();
  expect(await until(() => runs >= 2)).toBe(true);
  await Bun.sleep(300);
  expect(missesIn(log)).toHaveLength(0);
  // Stopped during a run with a fallback due: nothing judged or run after.
  runs = 0;
  appendFileSync(path, "{}\n");
  await Bun.sleep(1200);
  expect(runs).toBe(1);
  stop();
  release();
  await Bun.sleep(300);
  expect(runs).toBe(1);
  expect(missesIn(log)).toHaveLength(0);
  log.mockRestore();
});

test("a change heard during a run, then one a watch gone deaf missed, is counted missed once", async () => {
  const log = spyOn(logs, "log");
  const real = fs.watch;
  const made: fs.FSWatcher[] = [];
  const watches = spyOn(fs, "watch").mockImplementation(((
    ...args: Parameters<typeof fs.watch>
  ) => {
    const w = real(...args);
    made.push(w);
    return w;
  }) as typeof fs.watch);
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
  await Bun.sleep(150);
  appendFileSync(path, "{}\n");
  await Bun.sleep(150);
  // Deaf without an error: the next change is heard by nothing.
  made[0]?.close();
  appendFileSync(path, "{}\n");
  expect(await until(() => missesIn(log).length === 1, 3000)).toBe(true);
  release();
  watches.mockRestore();
  log.mockRestore();
});

test("a change found by a fallback is never counted missed after its stop", async () => {
  const log = spyOn(logs, "log");
  const deaf = spyOn(fs, "watch").mockImplementation(
    () => Object.assign(new EventEmitter(), { close: () => undefined }) as never
  );
  const path = join(mkdtempSync(join(tmpdir(), "trigger-")), "lines.jsonl");
  writeFileSync(path, "");
  let runs = 0;
  const stop = onFileChange({
    debounceMs: 20,
    fallbackMs: 300,
    job: "test.job",
    ...fileAt(path),
    run: () => {
      runs += 1;
    },
  });
  stops.push(stop);
  deaf.mockRestore();
  appendFileSync(path, "{}\n");
  // Found (and run) by the first fallback; stopped before the one that would count it.
  expect(await until(() => runs === 2, 1000)).toBe(true);
  stop();
  await Bun.sleep(1500);
  expect(runs).toBe(2);
  expect(missesIn(log)).toHaveLength(0);
  log.mockRestore();
});

test("runs never overlap, a change during one runs it once more, and none runs after its stop", async () => {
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
  // The run at start holds; two changes meanwhile, far enough apart to be two timers.
  await Bun.sleep(50);
  appendFileSync(path, "{}\n");
  await Bun.sleep(80);
  appendFileSync(path, "{}\n");
  await Bun.sleep(80);
  expect(runs).toBe(1);
  release();
  expect(await until(() => runs === 2)).toBe(true);
  stop();
  release();
  await Bun.sleep(150);
  expect(runs).toBe(2);
  expect(most).toBe(1);
});

// Its settle passed while the run held (500 ms), or was still waiting when the run ended (150 ms).
test.each([500, 150])(
  "a change heard during a run runs it once more only `debounceMs` after that run ends: never back to back (run held %p ms after it)",
  async (heldMs) => {
    const path = join(mkdtempSync(join(tmpdir(), "trigger-")), "lines.jsonl");
    writeFileSync(path, "");
    const starts: number[] = [];
    const ends: number[] = [];
    let release: () => void = () => undefined;
    stops.push(
      onFileChange({
        debounceMs: 300,
        fallbackMs: 60_000,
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
    await Bun.sleep(50);
    appendFileSync(path, "{}\n");
    await Bun.sleep(heldMs);
    expect(starts).toHaveLength(1);
    release();
    expect(await until(() => starts.length === 2)).toBe(true);
    expect((starts[1] ?? 0) - (ends[0] ?? 0)).toBeGreaterThanOrEqual(290);
    release();
  }
);

/** A trigger on a fresh folder's `*.jsonl` files, counting its runs, once the run at start went through. */
async function startedOnFolder() {
  const dir = mkdtempSync(join(tmpdir(), "trigger-"));
  const runs: number[] = [];
  stops.push(
    onFileChange({
      debounceMs: 100,
      dir,
      fallbackMs: 60_000,
      job: "test.folder",
      named: (n) => n.endsWith(".jsonl"),
      run: () => {
        runs.push(Date.now());
      },
    })
  );
  await Bun.sleep(150);
  return { dir, runs };
}

test("a new matching file in the folder counts, and a file not named never runs it", async () => {
  const { dir, runs } = await startedOnFolder();
  const before = runs.length;
  writeFileSync(join(dir, "other.txt"), "x");
  await Bun.sleep(300);
  expect(runs).toHaveLength(before);
  writeFileSync(join(dir, "more.jsonl"), "{}\n");
  expect(await until(() => runs.length > before)).toBe(true);
});

test("a file deleted and made again still triggers", async () => {
  const { path, runs } = await started();
  const before = runs.length;
  unlinkSync(path);
  expect(await until(() => runs.length > before)).toBe(true);
  await Bun.sleep(200);
  const between = runs.length;
  writeFileSync(path, "{}\n");
  expect(await until(() => runs.length > between)).toBe(true);
});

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
  let asks = 0;
  const { path, runs } = await started(60_000, () => {
    asks -= 1;
    return asks >= 0 ? { againInMs: 600 } : undefined;
  });
  asks = 1;
  appendFileSync(path, "{}\n");
  expect(await until(() => asks === 0)).toBe(true);
  const asked = runs.length;
  // A change before the run asked for: it runs, and covers it; nothing runs at the 600 ms mark.
  appendFileSync(path, "{}\n");
  expect(await until(() => runs.length > asked)).toBe(true);
  const after = runs.length;
  await Bun.sleep(900);
  expect(runs).toHaveLength(after);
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
  await Bun.sleep(300);
  const before = runs.length;
  db.run("INSERT INTO t VALUES (1)");
  expect(await until(() => runs.length === before + 1, 1000)).toBe(true);
  await Bun.sleep(300);
  db.run("INSERT INTO t VALUES (2)");
  expect(await until(() => runs.length === before + 2, 1000)).toBe(true);
  expect(runs.slice(before)).toEqual([false, false]);
  expect(await until(() => runs.includes(true), 3000)).toBe(true);
  expect(log.mock.calls.filter(([kind]) => kind === "trigger.missed")).toEqual(
    []
  );
  db.close();
  log.mockRestore();
});

test("a store read by stat, changed just before a fallback that comes first: heard, never the fallback's find", async () => {
  const log = spyOn(logs, "log");
  const dir = mkdtempSync(join(tmpdir(), "trigger-"));
  writeFileSync(join(dir, "Data-1.sqlite"), "");
  const byFallbacks: boolean[] = [];
  stops.push(
    onFileChange({
      debounceMs: 2000,
      dir,
      fallbackMs: 800,
      job: "test.store",
      named: (n) => n.startsWith("Data-"),
      run: (byFallback) => {
        byFallbacks.push(byFallback);
      },
      // Its stat never comes before the fallback.
      statEveryMs: 60_000,
    })
  );
  await Bun.sleep(150);
  const at = Date.now();
  appendFileSync(join(dir, "Data-1.sqlite"), "x");
  expect(await until(() => byFallbacks.length === 2, 4000)).toBe(true);
  expect(Date.now() - at).toBeGreaterThanOrEqual(1900);
  expect(byFallbacks.slice(0, 2)).toEqual([false, false]);
  expect(log.mock.calls.filter(([kind]) => kind === "trigger.missed")).toEqual(
    []
  );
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
  await Bun.sleep(400);
  appendFileSync(file, "x");
  changedAt = Date.now();
  await Bun.sleep(150);
  release();
  expect(await until(() => runs.length >= 2)).toBe(true);
  // Heard at most one stat after the change: no run before its 1 s settle ends.
  expect((runs[1]?.[0] ?? 0) - changedAt).toBeGreaterThanOrEqual(950);
  expect(runs[1]?.[1]).toBe(false);
});
