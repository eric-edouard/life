import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  anotherHostRunning,
  type HostAnswer,
  type HostMachine,
  supervisorOf,
} from "./supervise";

/** A child a test starts: it stops only when the test says so. */
function fakeChild(pid: number) {
  let end: (code: number) => void = () => undefined;
  const exited = new Promise<unknown>((done) => {
    end = done;
  });
  return { ended: () => end(0), exited, pid };
}

/** A machine with a fake clock: `wait` resolves at once, so a restart lands on the next turn. */
function fakeMachine(answer: HostAnswer) {
  const started: string[][] = [];
  const stopped: number[] = [];
  const children: ReturnType<typeof fakeChild>[] = [];
  const machine: HostMachine = {
    app: () => Promise.resolve(answer),
    menu: () => Promise.resolve({ broken: false, rows: [] }),
    start: (_name, args) => {
      const child = fakeChild(children.length + 1);
      started.push(args);
      children.push(child);
      return child;
    },
    stop: (child) => {
      stopped.push(child.pid);
    },
    wait: () => Promise.resolve(),
  };
  return { children, machine, started, stopped };
}

/** The answer `life app` gives, with the parts a test changes. */
const answerOf = (o: Partial<HostAnswer> = {}): HostAnswer => ({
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
  const host = supervisorOf(machine);
  await host.reconcile();
  await host.minute();
  expect(started).toEqual([]);
  expect(await host.menu()).toEqual({ broken: false, rows: [] });
});

test("the archive and the watcher run, and what the answer names is started once", async () => {
  const { machine, started } = fakeMachine(answerOf());
  const host = supervisorOf(machine);
  await host.reconcile();
  await host.reconcile();
  expect(started).toEqual([["archive"], ["watch"]]);
});

test("a child that stopped starts again after the delay, while it is still wanted", async () => {
  const { children, machine, started } = fakeMachine(answerOf());
  const host = supervisorOf(machine);
  await host.reconcile();
  expect(started).toEqual([["archive"], ["watch"]]);
  children[0]?.ended();
  await later();
  expect(started).toEqual([["archive"], ["watch"], ["archive"]]);
});

test("the set follows the answer: a command no longer named is stopped, a new one started", async () => {
  const answer = answerOf();
  const { machine, started, stopped } = fakeMachine(answer);
  const host = supervisorOf(machine);
  await host.reconcile();
  // The desk turned on and voice's server added: the answer is read again every minute.
  answer.supervised = [
    ["archive"],
    ["watch"],
    ["desk"],
    ["voice", "run", "server"],
  ];
  await host.reconcile();
  expect(started).toEqual([
    ["archive"],
    ["watch"],
    ["desk"],
    ["voice", "run", "server"],
  ]);
  expect(stopped).toEqual([]);
  answer.supervised = [["archive"]];
  await host.reconcile();
  // The watcher, the desk and voice's server stop; the archive keeps the child it had.
  expect(stopped).toEqual([2, 3, 4]);
  expect(started.length).toBe(4);
});

test("the nightly runs on its interval, a second one never beside one still running", async () => {
  const { children, machine, started } = fakeMachine(
    answerOf({ nightlyEveryMinutes: 2 })
  );
  const host = supervisorOf(machine);
  await host.minute();
  // One minute gone of two: no nightly yet.
  expect(nightlies(started)).toEqual([]);
  await host.minute();
  expect(nightlies(started)).toEqual([["memory", "nightly"]]);
  // Due again while it still runs: nothing starts.
  await host.minute();
  await host.minute();
  expect(nightlies(started).length).toBe(1);
  children.at(-1)?.ended();
  await later();
  await host.minute();
  await host.minute();
  expect(nightlies(started).length).toBe(2);
});

test("quitting stops every child, and nothing starts again", async () => {
  const { children, machine, started, stopped } = fakeMachine(
    answerOf({ nightlyEveryMinutes: 1 })
  );
  const host = supervisorOf(machine);
  await host.minute();
  expect(started.length).toBe(3);
  host.stop();
  expect(stopped.sort()).toEqual([1, 2, 3]);
  children[0]?.ended();
  await later();
  expect(started.length).toBe(3);
});

test("a second host leaves the running one alone: its pid file names a live process", () => {
  const dir = mkdtempSync(join(tmpdir(), "life-host-"));
  const file = join(dir, "life.pid");
  try {
    // No pid file yet: the first host.
    expect(anotherHostRunning(file, () => true)).toBe(false);
    writeFileSync(file, "4242");
    expect(anotherHostRunning(file, () => true)).toBe(true);
    // A dead pid's file is taken over.
    expect(anotherHostRunning(file, () => false)).toBe(false);
    expect(anotherHostRunning(file, (pid) => pid > 0)).toBe(true);
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
});
