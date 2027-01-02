import { afterEach, expect, spyOn, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { readLogSince } from "../../core/jsonl";
import { releasePath, takeOwned } from "../../core/lock";
import * as logs from "../../core/log";
import { OWNER_REQUESTS_LOCK } from "../../memory/owner-requests/owner-requests-lock";
import { SubmittedRequestEvent } from "../../memory/owner-requests/submitted-request-events";
import { memoryLockPath } from "../../memory/store/memory-lock";
import { migrateStagedRestore, runStartupAdmission } from "./startup-admission";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true });
});

const asked = (id: string, icon?: string) =>
  JSON.stringify({
    ask: "Add it",
    asker: "agent_test",
    at: "2026-12-30T07:00:00.000Z",
    context: "It says microphone here too.",
    deadline: "2026-12-31T07:00:00.000Z",
    id,
    kind: "asked",
    links: [],
    onSilence: null,
    options: [
      { id: "add", label: "Add", outgoing: true },
      { id: "no", label: "Not now" },
    ],
    ...(icon === undefined
      ? {}
      : {
          plugin: {
            asks: "add",
            facts: [
              { detail: "Only while you talk", icon, title: "Hears you" },
              { icon: "network", title: "Uses the network" },
            ],
            id: "voice-test",
            name: "Voice test",
          },
        }),
    push: "now",
    question: "Add this plugin?",
    recommended: "add",
    schemaVersion: 3,
    title: "Add Voice test",
  });
const PLAIN = asked("dec_000000000001");
const OLD = asked("dec_000000000002", "microphone");
const NEW = asked("dec_000000000002", "chat");
const CUT = '{"id":"dec_0000000';

const install = (log: string) => {
  const root = mkdtempSync(join(tmpdir(), "life-plugin-icons-"));
  roots.push(root);
  const dataDir = join(root, "data");
  const stateDir = join(root, "state");
  mkdirSync(join(dataDir, "memory"), { recursive: true });
  mkdirSync(stateDir);
  const file = join(dataDir, "memory", "requests-for-owner.jsonl");
  writeFileSync(file, log);
  const git = (...args: string[]) =>
    Bun.spawnSync(["git", ...args], { cwd: dataDir }).stdout.toString();
  git("init", "-q");
  git("config", "user.name", "Test");
  git("config", "user.email", "test@example.com");
  git("add", ".");
  git("commit", "-q", "-m", "seed");
  const backups = join(stateDir, "migrations-backup");
  return {
    backups: () =>
      existsSync(backups)
        ? readdirSync(backups).map((f) =>
            readFileSync(join(backups, f), "utf8")
          )
        : [],
    commits: () => git("log", "--format=%s").trim().split("\n").length,
    dataDir,
    log: () => readFileSync(file, "utf8"),
    read: () => readLogSince(file, undefined, SubmittedRequestEvent).rows,
    start: () => runStartupAdmission({ dataDir, stateDir, version: "0.0.1" }),
    stateDir,
  };
};

test("a stored card with the retired icon is readable again after Life's start", async () => {
  const life = install(`${PLAIN}\n${OLD}\n${CUT}`);
  expect(life.read).toThrow(/icon/);

  await life.start();

  expect(life.log()).toBe(`${PLAIN}\n${NEW}\n${CUT}`);
  expect(life.read()).toHaveLength(2);
  expect(life.backups()).toEqual([`${PLAIN}\n${OLD}\n${CUT}`]);
  expect(life.commits()).toBe(2);

  await life.start();
  expect(life.backups()).toHaveLength(1);
  expect(life.commits()).toBe(2);
});

test("a staged restore converts its own copy, without a commit or the live lock", async () => {
  const life = install(`${OLD}\n`);
  mkdirSync(dirname(OWNER_REQUESTS_LOCK), { recursive: true });
  const live = takeOwned(OWNER_REQUESTS_LOCK, "owner-requests");
  if (live === null) throw new Error("the lock is taken");
  try {
    await migrateStagedRestore(life);
  } finally {
    releasePath(OWNER_REQUESTS_LOCK, live);
  }
  expect(life.log()).toBe(`${NEW}\n`);
  expect(life.commits()).toBe(1);
});

test.each([
  ["another line can't be read", `${OLD}\n{"kind":"asked"}\n`, 1],
  ["the only unreadable line is another's", `${PLAIN}\n{"kind":"asked"}\n`, 0],
  ["no card holds the icon", `${PLAIN}\n${NEW}\n`, 0],
])("nothing is written and Life starts when %s", async (_, log, errors) => {
  const logged = spyOn(logs, "log");
  try {
    const life = install(log);
    await life.start();
    expect(life.log()).toBe(log);
    expect(life.backups()).toEqual([]);
    expect(
      logged.mock.calls.filter(([event]) => event === "run.error")
    ).toHaveLength(errors);
  } finally {
    logged.mockRestore();
  }
});

test.each([
  ["memory's", (o: { dataDir: string }) => memoryLockPath(o.dataDir)],
  [
    "the requests'",
    (o: { stateDir: string }) => join(o.stateDir, "owner-requests.lock"),
  ],
])("a run holding %s lock leaves it for the next start", async (_, lockOf) => {
  const life = install(`${OLD}\n`);
  const lock = lockOf(life);
  const other = takeOwned(lock);
  if (other === null) throw new Error("the lock is taken");
  await life.start();
  expect(life.log()).toBe(`${OLD}\n`);
  releasePath(lock, other);
  await life.start();
  expect(life.log()).toBe(`${NEW}\n`);
});
