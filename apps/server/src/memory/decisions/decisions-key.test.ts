import { expect, setSystemTime, spyOn, test } from "bun:test";
// biome-ignore lint/performance/noNamespaceImport: test instruments fs reads for key-completeness verification
import * as fs from "node:fs";
import { rmSync } from "node:fs";
import { join, relative } from "node:path";
import { clock, DAY, realTime } from "../../core/clock";
import { writeJson } from "../../core/files";
import { LIFE_STATE_DIR, OWNER_DATA_DIR } from "../../core/paths";
import { setSettings } from "../../core/settings";
// biome-ignore lint/performance/noNamespaceImport: a test spies on its functions
import * as voices from "../../sources/voice-server/voice-server-speakers";
// biome-ignore lint/performance/noNamespaceImport: a test spies on its functions
import * as lock from "../memory-lock";
import { projectSituationPath } from "../situation-parts";
// biome-ignore lint/performance/noNamespaceImport: a test spies on its functions
import * as who from "../who";
import { DECISIONS } from "./agent-question-lines";
import { requestDecision } from "./agent-questions";
import { CHECKS_READ, POLL_SLICE_INPUTS } from "./decision-poll-slices";
import { decisionsAndKeyNow } from "./decisions";

test("h2-decisions-locked-reuse: key stays deterministic and projections reuse across lock periods until an input changes", async () => {
  const path = projectSituationPath("test-locked-project");
  const queue = spyOn(voices, "readNamingQueue").mockResolvedValue([]);
  const locked = spyOn(lock, "isLocked").mockReturnValue(false);
  try {
    const { key } = await decisionsAndKeyNow(null);
    expect((await decisionsAndKeyNow(null)).key).toBe(key);
    // Acquiring the lock neither mints a random UUID key nor forces a 5 s rebuild.
    locked.mockReturnValue(true);
    expect((await decisionsAndKeyNow(null)).key).toBe(key);
    setSystemTime(new Date(realTime() + 10_000));
    expect((await decisionsAndKeyNow(null)).key).toBe(key);
    // An actual input change invalidates immediately even while locked.
    writeJson(path, { lines: [] });
    expect((await decisionsAndKeyNow(null)).key).not.toBe(key);
  } finally {
    queue.mockRestore();
    locked.mockRestore();
    setSystemTime();
    rmSync(path, { force: true });
  }
});

test("scoped poll slices: a card-only change refreshes inbox without re-running base readPeople", async () => {
  const queue = spyOn(voices, "readNamingQueue").mockResolvedValue([]);
  const peopleSpy = spyOn(who, "readPeople");
  try {
    rmSync(DECISIONS, { force: true });
    await decisionsAndKeyNow(null);
    peopleSpy.mockClear();
    await requestDecision("planner", {
      context: "Card-only change.",
      deadline: new Date(clock().getTime() + DAY).toISOString(),
      links: [],
      onSilence: "ok",
      options: [
        { id: "ok", label: "OK" },
        { id: "no", label: "No" },
      ],
      question: "Proceed?",
      title: "Scoped card",
    });
    const res = await decisionsAndKeyNow(null);
    expect(res.checks.some((c) => c.title === "Scoped card")).toBe(true);
    expect(peopleSpy).not.toHaveBeenCalled();
  } finally {
    rmSync(DECISIONS, { force: true });
    queue.mockRestore();
    peopleSpy.mockRestore();
  }
});

// A project head's answer (`read_matters` of a project) is kept under this key: its situation is a file of its own, so
// one written, or rebuilt, gives a new key and an `ifNot` read never answers `unchanged` with the old one.
test("the checks' key moves when a project's situation is written", async () => {
  const queue = spyOn(voices, "readNamingQueue").mockResolvedValue([]);
  const path = projectSituationPath("test-key-project");
  try {
    const { key } = await decisionsAndKeyNow(null);
    writeJson(path, { lines: [] });
    const written = (await decisionsAndKeyNow(null)).key;
    expect(written).not.toBe(key);
    writeJson(path, { lines: [{ cites: ["obs_a"], text: "Moved on." }] });
    expect((await decisionsAndKeyNow(null)).key).not.toBe(written);
  } finally {
    rmSync(path, { force: true });
    queue.mockRestore();
  }
});

// Regression case preferences-inbox-rereads: his inbox was kept under a key that never saw `settings.json`, so a
// preference he changed (`askWithinDays`, `minInterruptImpact`) showed only once another file moved.
test("preferences-inbox-rereads: the checks' key moves when he changes a preference", async () => {
  const queue = spyOn(voices, "readNamingQueue").mockResolvedValue([]);
  try {
    const { key } = await decisionsAndKeyNow(null);
    setSettings({ preferences: { askWithinDays: 7 } });
    expect((await decisionsAndKeyNow(null)).key).not.toBe(key);
  } finally {
    setSettings({ preferences: null });
    queue.mockRestore();
  }
});

test("poll key completeness: every data/state path read by decisionsAndKeyNow is covered by declared slice inputs or explicit exemptions", async () => {
  const queue = spyOn(voices, "readNamingQueue").mockResolvedValue([]);
  const readPaths = new Set<string>();
  const origReadFile = fs.readFileSync;
  const origReaddir = fs.readdirSync;
  const record = (p: unknown) => {
    if (typeof p === "string") {
      readPaths.add(p);
    }
  };
  const readSpy = spyOn(fs, "readFileSync").mockImplementation(((
    p: Parameters<typeof fs.readFileSync>[0],
    ...rest: unknown[]
  ) => {
    record(p);
    return (origReadFile as (...a: unknown[]) => unknown)(p, ...rest);
  }) as typeof fs.readFileSync);
  const dirSpy = spyOn(fs, "readdirSync").mockImplementation(((
    p: Parameters<typeof fs.readdirSync>[0],
    ...rest: unknown[]
  ) => {
    record(p);
    return (origReaddir as (...a: unknown[]) => unknown)(p, ...rest);
  }) as typeof fs.readdirSync);
  try {
    // Force a cold read by toggling a harmless preference so base + inbox both execute.
    setSettings({ preferences: { askWithinDays: 9 } });
    await decisionsAndKeyNow(null);
  } finally {
    setSettings({ preferences: null });
    readSpy.mockRestore();
    dirSpy.mockRestore();
    queue.mockRestore();
  }

  const coveredPrefixes = [
    ...CHECKS_READ,
    ...POLL_SLICE_INPUTS.voices,
    join(OWNER_DATA_DIR, "truth"),
    join(OWNER_DATA_DIR, "memory", "contact-people.json"),
    join(OWNER_DATA_DIR, "memory", "corrections.jsonl"),
    join(OWNER_DATA_DIR, "memory", "episodes"),
    join(OWNER_DATA_DIR, "memory", "extracted.jsonl"),
    join(OWNER_DATA_DIR, "memory", "fact-check-answers.jsonl"),
    join(OWNER_DATA_DIR, "memory", "fact-checks.jsonl"),
    join(OWNER_DATA_DIR, "memory", "ledger.jsonl"),
    join(OWNER_DATA_DIR, "memory", "matter-log.jsonl"),
    join(OWNER_DATA_DIR, "memory", "observations"),
    join(OWNER_DATA_DIR, "memory", "people-inferred.jsonl"),
    join(OWNER_DATA_DIR, "memory", "supersessions.jsonl"),
    join(OWNER_DATA_DIR, "memory", "unresolved.jsonl"),
    join(LIFE_STATE_DIR, "memory", "index.sqlite"),
    join(LIFE_STATE_DIR, "memory", "matter-index.sqlite"),
    join(LIFE_STATE_DIR, "person-pictures"),
    join(LIFE_STATE_DIR, "push-id.key"),
    join(LIFE_STATE_DIR, "secrets"),
    // Read by `fixesNow` on every poll and serialized directly into `checksKeyOf`:
    join(LIFE_STATE_DIR, "imessage-automation.json"),
    join(LIFE_STATE_DIR, "phone-push-failing.json"),
    join(
      LIFE_STATE_DIR,
      "home",
      "Library",
      "Application Support",
      "Life",
      "bridges"
    ),
    ...POLL_SLICE_INPUTS.exempt.map((rel) => join(OWNER_DATA_DIR, rel)),
  ];
  const isCovered = (p: string) =>
    coveredPrefixes.some(
      (prefix) => p === prefix || p.startsWith(`${prefix}/`)
    );
  const uncovered = [...readPaths].filter(
    (p) =>
      (p.startsWith(`${OWNER_DATA_DIR}/`) ||
        p.startsWith(`${LIFE_STATE_DIR}/`)) &&
      !isCovered(p)
  );
  expect(
    uncovered.map((p) =>
      p.startsWith(OWNER_DATA_DIR)
        ? `data/${relative(OWNER_DATA_DIR, p)}`
        : `state/${relative(LIFE_STATE_DIR, p)}`
    )
  ).toEqual([]);
});
