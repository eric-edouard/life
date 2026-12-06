import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { APP_FOLDERS } from "../core/platform";
import { NO_DELETIONS } from "../memory/deletions";
import { carryLegacyMatters } from "../memory/matters/matter-carry";
import {
  projectMatterLog,
  readMatterLog,
} from "../memory/matters/matter-events";
import { Matter } from "../records/matter-version";
import { Correction } from "../records/observation";
import {
  enrichMatterLog,
  isAppOnOwnLife,
  migrateDecisionNames,
  migrateMatterLog,
  migrateMatterNames,
  migrateSettings,
  migrateStepKinds,
  migrateVoiceDisk,
  moveSeenDecisions,
  settingsOf,
  stepKindLineOf,
} from "./migrate";

test("the settings step drops `agents` and keeps the rest; a file without it is left as it is", async () => {
  const without = { sources: ["git"] };
  expect(settingsOf(without)).toBe(without);
  const state = mkdtempSync(join(tmpdir(), "life-migrate-"));
  const path = join(state, "settings.json");
  writeFileSync(
    path,
    JSON.stringify({ agents: { Comet: { wake: ["comet"] } }, ...without })
  );
  await migrateSettings(state);
  expect(JSON.parse(readFileSync(path, "utf8"))).toEqual(without);
});

test("a helper starting after the step leaves a later change of the settings as it is", async () => {
  const state = mkdtempSync(join(tmpdir(), "life-migrate-"));
  const path = join(state, "settings.json");
  writeFileSync(
    path,
    JSON.stringify({ agents: {}, memoryLanguage: "English" })
  );
  await migrateSettings(state);
  writeFileSync(path, JSON.stringify({ memoryLanguage: "French" }));
  await migrateSettings(state);
  expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({
    memoryLanguage: "French",
  });
  expect(existsSync(`${path}.migrate.lock`)).toBe(false);
});

test("the settings step drops notifications but keeps the historical GitHub read scope", () => {
  expect(
    settingsOf({
      githubRepos: ["acme/app"],
      notifications: {},
      sources: ["git"],
    })
  ).toEqual({ githubRepos: ["acme/app"], sources: ["git"] });
});

test("the settings step folds `lifelog.url` into `voice.url` and drops `lifelog`, keeping existing voice fields", () => {
  expect(
    settingsOf({
      lifelog: { url: "https://voice.example.test" },
      sources: ["voice", "git"],
      voice: { backups: true, speakers: false },
    })
  ).toEqual({
    sources: ["voice", "git"],
    voice: {
      backups: true,
      speakers: false,
      url: "https://voice.example.test",
    },
  });
  // Existing voice.url wins over legacy lifelog.url.
  expect(
    settingsOf({
      lifelog: { url: "https://old.example.test" },
      voice: { url: "https://new.example.test" },
    })
  ).toEqual({
    voice: { url: "https://new.example.test" },
  });
  const done = { sources: ["voice", "git"], voice: { backups: true } };
  expect(settingsOf(done)).toBe(done);
});

test("the corrections step: his I don't care on a name becomes that name's question dismissed, line for line; every other line stays byte for byte, a note quoting the old kind included", async () => {
  const dir = mkdtempSync(join(tmpdir(), "life-migrate-data-"));
  mkdirSync(join(dir, "memory"));
  const path = join(dir, "memory", "corrections.jsonl");
  const other =
    '{"at":"2026-11-15T09:00:00.000Z","kind":"wrong","note":"not-worth-naming","observations":["obs_000000000001"],"schemaVersion":1}';
  const uncared = JSON.stringify({
    at: "2026-11-15T09:00:00.000Z",
    kind: "not-worth-naming",
    nameOrHandle: "Kit",
    schemaVersion: 1,
  });
  writeFileSync(path, `${other}\n${uncared}\n${other}\n`);
  await migrateSettings(mkdtempSync(join(tmpdir(), "life-migrate-")), dir);
  const lines = readFileSync(path, "utf8").split("\n");
  expect(lines).toHaveLength(4);
  expect(lines[0]).toBe(other);
  expect(lines[2]).toBe(other);
  expect(Correction.parse(JSON.parse(lines[1] ?? ""))).toEqual({
    at: "2026-11-15T09:00:00.000Z",
    kind: "decision-dismissed",
    ref: "name:kit",
    schemaVersion: 1,
  });
  // Run again, nothing changes.
  const before = readFileSync(path, "utf8");
  await migrateSettings(mkdtempSync(join(tmpdir(), "life-migrate-")), dir);
  expect(readFileSync(path, "utf8")).toBe(before);
});

test("the matter step: a step of kind fact becomes news, a held probably_done ending_unconfirmed, line for line; the rest byte for byte", async () => {
  const dir = mkdtempSync(join(tmpdir(), "life-migrate-data-"));
  mkdirSync(join(dir, "memory"));
  const path = join(dir, "memory", "matter-versions.jsonl");
  const open =
    '{"id":"matter_000000000001","state":"open","steps":[{"kind":"to_do"}],"title":"fact"}';
  const news =
    '{"id":"matter_000000000002","state":"probably_done","steps":[{"ending":"probably_done","kind":"fact"},{"kind":"episode"}]}';
  writeFileSync(path, `${open}\n${news}\n`);
  await migrateStepKinds(dir);
  expect(readFileSync(path, "utf8")).toBe(
    `${open}\n{"id":"matter_000000000002","state":"ending_unconfirmed","steps":[{"ending":"ending_unconfirmed","kind":"news"},{"kind":"episode"}]}\n`
  );
  expect(stepKindLineOf(open)).toBe(open);
  expect(stepKindLineOf(stepKindLineOf(news))).toBe(stepKindLineOf(news));
});

test("the matter names step: attention-matters.jsonl moves to matter-versions.jsonl line for line (nextLook, the matter prompt), a deletion's attention keys read matter:, his words stay, the seen state stays on a copy; run again, nothing changes", async () => {
  const dir = mkdtempSync(join(tmpdir(), "life-migrate-data-"));
  const state = mkdtempSync(join(tmpdir(), "life-migrate-"));
  mkdirSync(join(dir, "memory"));
  mkdirSync(join(state, "watch"));
  const old = join(dir, "memory", "attention-matters.jsonl");
  const versions = join(dir, "memory", "matter-versions.jsonl");
  const corrections = join(dir, "memory", "corrections.jsonl");
  const plain =
    '{"id":"matter_000000000001","nextLook":null,"state":"open","steps":[{"kind":"to_do"}],"title":"memory-attention-observer, nextCheck attention"}';
  const checked =
    '{"id":"matter_000000000002","madeBy":{"prompt":"memory-attention-observer.v5"},"nextCheck":"2026-12-03T09:00:00.000Z","state":"open","steps":[{"kind":"to_do"}]}';
  writeFileSync(old, `${checked}\n${plain}\n${checked}\n`);
  const other =
    '{"at":"2026-11-15T09:00:00.000Z","kind":"wrong","note":"attention:matter_000000000001","observations":["obs_000000000001"],"schemaVersion":1}';
  const deleted =
    '{"keptMatterVersions":[{"dropped":["a"],"key":"attention:matter_000000000002:3"}],"kind":"deleted","note":"attention:x","shown":["attention:matter_000000000002:3","persona:p1"]}';
  writeFileSync(corrections, `${other}\n${deleted}\n`);
  writeFileSync(join(state, "watch", "attention-seen.json"), "{}");
  await migrateMatterNames(dir, state);
  expect(existsSync(old)).toBe(false);
  const moved =
    '{"id":"matter_000000000002","madeBy":{"prompt":"memory-matter-observer.v5"},"nextLook":"2026-12-03T09:00:00.000Z","state":"open","steps":[{"kind":"to_do"}]}';
  expect(readFileSync(versions, "utf8")).toBe(`${moved}\n${plain}\n${moved}\n`);
  expect(readFileSync(corrections, "utf8")).toBe(
    `${other}\n{"keptMatterVersions":[{"dropped":["a"],"key":"matter:matter_000000000002:3"}],"kind":"deleted","note":"attention:x","shown":["matter:matter_000000000002:3","persona:p1"]}\n`
  );
  // Life's state moves only in the app on his own Life (`isAppOnOwnLife`), never on a copy.
  expect(existsSync(join(state, "watch", "attention-seen.json"))).toBe(true);
  const before = readFileSync(versions, "utf8");
  await migrateMatterNames(dir, state);
  expect(readFileSync(versions, "utf8")).toBe(before);
});

test("the matter names step refuses when both the old and the new matters file are there, and overwrites nothing", async () => {
  const dir = mkdtempSync(join(tmpdir(), "life-migrate-data-"));
  mkdirSync(join(dir, "memory"));
  writeFileSync(join(dir, "memory", "attention-matters.jsonl"), "{}\n");
  writeFileSync(join(dir, "memory", "matter-versions.jsonl"), "{}\n{}\n");
  await expect(migrateMatterNames(dir)).rejects.toThrow("already there");
  expect(
    readFileSync(join(dir, "memory", "matter-versions.jsonl"), "utf8")
  ).toBe("{}\n{}\n");
});

test("the decision names step: a dismissed check reads decision-dismissed, a complaint's card its decision and a complaint row kind decision agent question, in place; words quoting them and every other line stay byte for byte; run again, nothing changes", async () => {
  const dir = mkdtempSync(join(tmpdir(), "life-migrate-data-"));
  mkdirSync(join(dir, "memory"));
  const corrections = join(dir, "memory", "corrections.jsonl");
  const ledger = join(dir, "memory", "ledger.jsonl");
  const quoting =
    '{"at":"2026-11-15T09:00:00.000Z","kind":"wrong","note":"\\"check-dismissed\\" is fine","observations":["obs_000000000001"],"schemaVersion":1}';
  writeFileSync(
    corrections,
    `{"at":"2026-11-15T09:00:00.000Z","kind":"check-dismissed","note":"no","ref":"name:dre"}\n${quoting}\n`
  );
  const other =
    '{"after":{"title":"the card"},"at":"2026-11-15T09:00:00.000Z","kind":"ask"}';
  writeFileSync(
    ledger,
    `{"after":{"agent":"desk","complaint":{"card":{"ref":"name:dre"},"kind":"name","ref":"name:dre","report":false}},"at":"2026-11-15T09:00:00.000Z","kind":"ask"}\n${other}\n{"after":{"complaint":{"decision":{"ref":"dec_000000000001"},"kind":"decision","ref":"dec_000000000001"}},"at":"2026-11-15T09:00:00.000Z","kind":"ask"}\n`
  );
  const record = join(dir, "memory", "complaints.jsonl");
  const unknownRow =
    '{"ask":"entry_000000000002","at":"2026-11-15T09:00:00.000Z","kind":"unknown","prompt":null,"schemaVersion":1,"stage":"unknown"}';
  writeFileSync(
    record,
    `{"ask":"entry_000000000001","at":"2026-11-15T09:00:00.000Z","kind":"decision","prompt":null,"schemaVersion":1,"stage":"unknown"}\n${unknownRow}\n`
  );
  await migrateDecisionNames(dir);
  expect(readFileSync(corrections, "utf8")).toBe(
    `{"at":"2026-11-15T09:00:00.000Z","kind":"decision-dismissed","note":"no","ref":"name:dre"}\n${quoting}\n`
  );
  expect(readFileSync(ledger, "utf8")).toBe(
    `{"after":{"agent":"desk","complaint":{"decision":{"ref":"name:dre"},"kind":"name","ref":"name:dre","report":false}},"at":"2026-11-15T09:00:00.000Z","kind":"ask"}\n${other}\n{"after":{"complaint":{"decision":{"ref":"dec_000000000001"},"kind":"agent question","ref":"dec_000000000001"}},"at":"2026-11-15T09:00:00.000Z","kind":"ask"}\n`
  );
  // Regression (case complaint-record-old-kind): the complaint record's rows follow, others byte for byte.
  expect(readFileSync(record, "utf8")).toBe(
    `{"ask":"entry_000000000001","at":"2026-11-15T09:00:00.000Z","kind":"agent question","prompt":null,"schemaVersion":1,"stage":"unknown"}\n${unknownRow}\n`
  );
  const before =
    readFileSync(ledger, "utf8") +
    readFileSync(corrections, "utf8") +
    readFileSync(record, "utf8");
  await migrateDecisionNames(dir);
  expect(
    readFileSync(ledger, "utf8") +
      readFileSync(corrections, "utf8") +
      readFileSync(record, "utf8")
  ).toBe(before);
});

test("the seen marks move to seen-decisions.json only in the app on his own Life, and never over a newer one", () => {
  const state = mkdtempSync(join(tmpdir(), "life-migrate-"));
  const seen = join(state, "watch", "seen-cards.json");
  const seenTo = join(state, "watch", "seen-decisions.json");
  mkdirSync(join(state, "watch"));
  writeFileSync(seen, '{"old":1}');
  moveSeenDecisions(state, false);
  expect([existsSync(seen), existsSync(seenTo)]).toEqual([true, false]);
  moveSeenDecisions(state, true);
  expect([existsSync(seen), readFileSync(seenTo, "utf8")]).toEqual([
    false,
    '{"old":1}',
  ]);
  writeFileSync(seen, '{"left":1}');
  moveSeenDecisions(state, true);
  expect([readFileSync(seen, "utf8"), readFileSync(seenTo, "utf8")]).toEqual([
    '{"left":1}',
    '{"old":1}',
  ]);
});

test("a memory rewrite keeps a crash's unterminated tail: a whole row rewritten and left unterminated, a torn one byte for byte", async () => {
  const row = (kind: string) =>
    `{"ask":"entry_000000000001","at":"2026-11-15T09:00:00.000Z","kind":"${kind}","prompt":null,"schemaVersion":1,"stage":"unknown"}`;
  const cases = [
    [row("decision"), row("agent question")],
    ['{"ask":"entry_0', '{"ask":"entry_0'],
  ];
  // A torn tail cut inside a character keeps its raw bytes.
  const tornDir = mkdtempSync(join(tmpdir(), "life-migrate-data-"));
  mkdirSync(join(tornDir, "memory"));
  const torn = Buffer.from([0x7b, 0x22, 0xe0, 0xb8]);
  const tornPath = join(tornDir, "memory", "complaints.jsonl");
  writeFileSync(
    tornPath,
    Buffer.concat([Buffer.from(`${row("decision")}\n`), torn])
  );
  await migrateDecisionNames(tornDir);
  expect(readFileSync(tornPath)).toEqual(
    Buffer.concat([Buffer.from(`${row("agent question")}\n`), torn])
  );
  await Promise.all(
    cases.map(async ([tail, after]) => {
      const dir = mkdtempSync(join(tmpdir(), "life-migrate-data-"));
      mkdirSync(join(dir, "memory"));
      const record = join(dir, "memory", "complaints.jsonl");
      writeFileSync(record, `${row("decision")}\n${tail}`);
      await migrateDecisionNames(dir);
      expect(readFileSync(record, "utf8")).toBe(
        `${row("agent question")}\n${after}`
      );
    })
  );
});

test("the draft files step: a card's one stamped file becomes its files, a batch's too; a recent message's file and every other line stay byte for byte", async () => {
  const dir = mkdtempSync(join(tmpdir(), "life-migrate-data-"));
  mkdirSync(join(dir, "memory"));
  const path = join(dir, "memory", "decisions.jsonl");
  const stamp = {
    mime: "application/pdf",
    name: "quote.pdf",
    path: "/tmp/quote.pdf",
    sha256: "0".repeat(64),
    size: 52_000,
  };
  const recent = [
    { at: "2026-11-15T09:00:00.000Z", file: { kind: "pdf", name: "a.pdf" } },
  ];
  const textOnly = JSON.stringify({
    draft: { recent, text: "Hi", to: "Kit" },
    id: "dec_000000000001",
    kind: "asked",
  });
  const sent = '{"eventId":"$e","id":"dec_000000000001","kind":"sent"}';
  const one = JSON.stringify({
    draft: { file: stamp, recent, text: "Here", to: "Kit" },
    id: "dec_000000000002",
    kind: "asked",
  });
  writeFileSync(path, `${textOnly}\n${one}\n${sent}\n`);
  await migrateSettings(mkdtempSync(join(tmpdir(), "life-migrate-")), dir);
  const lines = readFileSync(path, "utf8").split("\n");
  expect(lines).toHaveLength(4);
  expect([lines[0], lines[2]]).toEqual([textOnly, sent]);
  expect(JSON.parse(lines[1] ?? "")).toEqual({
    draft: { files: [stamp], recent, text: "Here", to: "Kit" },
    id: "dec_000000000002",
    kind: "asked",
  });
  // Run again, nothing changes.
  const before = readFileSync(path, "utf8");
  await migrateSettings(mkdtempSync(join(tmpdir(), "life-migrate-")), dir);
  expect(readFileSync(path, "utf8")).toBe(before);
});

test("the voice disk step stops voice jobs, atomically moves lifelog folders and watch sqlite, rewrites server.env as 0600, and is idempotent", async () => {
  const root = mkdtempSync(join(tmpdir(), "life-migrate-disk-"));
  const appData = join(root, "AppSupport");
  const machineDir = join(appData, "Life");
  const state = join(machineDir, "state");
  const oldVoice = join(appData, "lifelog");
  const oldQuiet = join(appData, "lifelog-quiet");
  mkdirSync(join(oldVoice, "audio"), { recursive: true });
  mkdirSync(oldQuiet, { recursive: true });
  mkdirSync(join(state, "watch"), { recursive: true });
  writeFileSync(join(oldVoice, "audio", "clip.opus"), "audio-bytes");
  writeFileSync(
    join(oldVoice, "server.env"),
    `CUSTOM_PATH=${oldVoice}/extra\nKEEP=1\n`,
    { mode: 0o600 }
  );
  writeFileSync(join(oldQuiet, "secrets.json"), '{"deviceToken":"t"}', {
    mode: 0o600,
  });
  writeFileSync(join(state, "watch", "lifelog.sqlite"), "db");
  writeFileSync(join(state, "watch", "lifelog.sqlite-wal"), "wal");

  const stopped: [string, boolean | undefined][] = [];
  const moved = await migrateVoiceDisk({
    appData,
    canMoveFolders: true,
    isHostRunning: () => Promise.resolve(false),
    machineDir,
    state,
    stopJob: (name, o) => {
      stopped.push([name, o?.keepPlist]);
      return Promise.resolve();
    },
  });
  expect(moved).toEqual({
    quiet: true,
    serverEnv: true,
    voice: true,
    watch: true,
  });
  // Every launchd job is booted out with keepPlist: true so `life voice start --refresh` still sees and restarts them.
  expect(stopped).toEqual([
    ["voice-server", true],
    ["voice-quiet", true],
    ["voice-identity", true],
    ["voice-embedder", true],
  ]);
  expect(existsSync(oldVoice)).toBe(false);
  expect(existsSync(oldQuiet)).toBe(false);
  expect(existsSync(join(state, "watch", "lifelog.sqlite"))).toBe(false);
  expect(
    readFileSync(join(machineDir, "voice", "audio", "clip.opus"), "utf8")
  ).toBe("audio-bytes");
  const envPath = join(machineDir, "voice", "server.env");
  expect(readFileSync(envPath, "utf8")).toBe(
    `CUSTOM_PATH=${join(machineDir, "voice")}/extra\nKEEP=1\n`
  );
  // biome-ignore lint/suspicious/noBitwiseOperators: POSIX mode bits
  expect(statSync(envPath).mode & 0o777).toBe(0o600);
  expect(
    readFileSync(join(machineDir, "voice-quiet", "secrets.json"), "utf8")
  ).toBe('{"deviceToken":"t"}');
  expect(readFileSync(join(state, "watch", "voice.sqlite"), "utf8")).toBe("db");
  expect(readFileSync(join(state, "watch", "voice.sqlite-wal"), "utf8")).toBe(
    "wal"
  );
  // Second run finds nothing old left to move.
  expect(
    await migrateVoiceDisk({
      appData,
      canMoveFolders: true,
      isHostRunning: () => Promise.resolve(false),
      machineDir,
      state,
    })
  ).toBeNull();
  rmSync(root, { force: true, recursive: true });
});

test("isAppOnOwnLife is true only for an installed app (no .git) on his own Life, never a checkout or a copy/demo", () => {
  const root = mkdtempSync(join(tmpdir(), "life-migrate-guard-"));
  const appCode = join(root, "app-resources");
  const checkoutCode = join(root, "checkout");
  const copyData = join(root, "copy-data");
  mkdirSync(appCode, { recursive: true });
  mkdirSync(join(checkoutCode, ".git"), { recursive: true });
  mkdirSync(copyData, { recursive: true });

  expect(isAppOnOwnLife(APP_FOLDERS.data, appCode)).toBe(true);
  expect(isAppOnOwnLife(copyData, appCode)).toBe(false);
  expect(isAppOnOwnLife(APP_FOLDERS.data, checkoutCode)).toBe(false);
  expect(isAppOnOwnLife(copyData, checkoutCode)).toBe(false);
  rmSync(root, { force: true, recursive: true });
});

test("the voice disk step refuses when LifelogHost runs or when both old and new paths exist, and skips folders when not allowed", async () => {
  const root = mkdtempSync(join(tmpdir(), "life-migrate-refuse-"));
  const appData = join(root, "AppSupport");
  const machineDir = join(appData, "Life");
  const state = join(machineDir, "state");
  mkdirSync(join(appData, "lifelog"), { recursive: true });
  mkdirSync(state, { recursive: true });

  // Running LifelogHost stops the move before stopping jobs or renaming.
  let stopped = 0;
  await expect(
    migrateVoiceDisk({
      appData,
      canMoveFolders: true,
      isHostRunning: () => Promise.resolve(true),
      machineDir,
      state,
      stopJob: () => {
        stopped += 1;
        return Promise.resolve();
      },
    })
  ).rejects.toThrow("LifelogHost is still running");
  expect(stopped).toBe(0);
  expect(existsSync(join(appData, "lifelog"))).toBe(true);

  // Dev checkout or copy/demo never moves live folders or stops jobs.
  expect(
    await migrateVoiceDisk({
      appData,
      canMoveFolders: false,
      isHostRunning: () => Promise.resolve(false),
      machineDir,
      state,
      stopJob: () => {
        stopped += 1;
        return Promise.resolve();
      },
    })
  ).toBeNull();
  expect(stopped).toBe(0);
  expect(existsSync(join(appData, "lifelog"))).toBe(true);

  // Conflict: both old and new exist -> refuse, touch nothing.
  mkdirSync(join(machineDir, "voice"), { recursive: true });
  await expect(
    migrateVoiceDisk({
      appData,
      canMoveFolders: true,
      isHostRunning: () => Promise.resolve(false),
      machineDir,
      state,
      stopJob: () => {
        stopped += 1;
        return Promise.resolve();
      },
    })
  ).rejects.toThrow("both old and new voice paths exist");
  expect(stopped).toBe(0);
  rmSync(root, { force: true, recursive: true });
});

// Regression matter-log-migration (#2443, E1): his matters move into the matter log. Made-up matters, one per path.
const SEEN = "2026-12-01T08:00:00.000Z";
const versionOf = (n: string, over: Partial<Matter>) =>
  Matter.parse({
    areas: [],
    at: "2026-12-01T09:00:00.000Z",
    delivery: "offer",
    evidence: "strong",
    goal: `Goal ${n}`,
    id: `matter_00000000e1${n}0`,
    impact: "medium",
    matterKey: `made-up-${n}`,
    people: [],
    policyHash: "0123456789abcdef",
    primarySource: `msg:whatsapp|e1${n}`,
    projects: [],
    rev: 1,
    schemaVersion: 1,
    sources: [
      { at: SEEN, channel: "whatsapp", sourceRef: `msg:whatsapp|e1${n}` },
    ],
    state: "open",
    steps: [{ kind: "promise", ref: `obs_00000000e1${n}0` }],
    title: `Matter ${n}`,
    ...over,
  });
const DO = { kind: "do", text: "Send the form" } as const;
const MATTERS = [
  versionOf("a", { nextStep: DO }), // admitted
  versionOf("1", {
    nextStep: DO,
    primarySource: "obs_00000000e111",
    sources: [
      { at: SEEN, sourceRef: "obs_00000000e111" },
      { at: SEEN, channel: "whatsapp", sourceRef: "msg:whatsapp|e11" },
    ],
  }), // raised by Life's reading of a raw line: opens on the line
  versionOf("b", { deferredAt: SEEN }), // his Later: touched
  versionOf("c", { matterKey: "step:obs_00000000e1c0" }), // a lone step he owes, untouched
  versionOf("d", { evidence: "uncertain" }), // not admitted, untouched
  versionOf("e", { steps: [] }), // the desk works on it, waiting
  versionOf("f", {
    closedAt: "2026-12-03T09:00:00.000Z",
    closedBy: "life",
    closingRefs: ["msg:whatsapp|e1f-paid"],
    nextStep: DO,
    sources: [
      { at: SEEN, channel: "whatsapp", sourceRef: "msg:whatsapp|e1f" },
      {
        at: "2026-12-03T08:00:00.000Z",
        channel: "whatsapp",
        sourceRef: "msg:whatsapp|e1f-paid",
      },
    ],
    state: "done",
    steps: [],
  }), // closed on a raw line
  versionOf("0", {
    closedAt: "2026-12-03T09:00:00.000Z",
    closedBy: "life",
    closingRefs: ["obs_00000000e101"],
    nextStep: DO,
    state: "done",
    steps: [],
  }), // closed on Life's reading alone
];

test("matter-log-migration: admitted, touched and desk-worked matters move with their watch; a lone step, an unadmitted matter and a close on Life's reading alone stay history; none uncarried; run again, nothing is written", async () => {
  const dir = mkdtempSync(join(tmpdir(), "life-migrate-data-"));
  const state = mkdtempSync(join(tmpdir(), "life-migrate-"));
  const memory = join(dir, "memory");
  mkdirSync(memory);
  mkdirSync(join(state, "desk"));
  const legacy = join(memory, "matter-versions.jsonl");
  writeFileSync(legacy, MATTERS.map((m) => `${JSON.stringify(m)}\n`).join(""));
  const db = new Database(join(state, "desk", "desk.sqlite"));
  db.run(
    "create table assignment (matter_id text, wait_events text, wait_until text, wait_reason text, wait_is_default integer, closed_at text)"
  );
  db.run("create table matter_work (matter_id text, lease text)");
  db.run(
    `insert into assignment values ('matter_00000000e1e0', '[{"chat":"chat-e","from_me":false}]', '2026-12-20T09:00:00.000Z', 'The signed form', 0, null)`
  );
  db.close();
  const before = readFileSync(legacy, "utf8");

  const done = await migrateMatterLog(dir, state);

  expect(done).toEqual({
    broken: { derivedOnlyClosures: 0, uncarried: 0 },
    history: { close_refused: 1, lone: 1, not_admitted: 1 },
    legacy: { closed: 2, closing: 0, open: 6, total: 8 },
    moved: { closed: 1, closing: 0, open: 4, total: 5 },
  });
  expect(readFileSync(legacy, "utf8")).toBe(before);
  const file = join(memory, "matter-log.jsonl");
  const moved = new Map(
    projectMatterLog(NO_DELETIONS, undefined, file).matters.map((m) => [
      m.id.slice(-2, -1),
      m,
    ])
  );
  expect([...moved.keys()].toSorted()).toEqual(["1", "a", "b", "e", "f"]);
  expect(moved.get("1")?.primary.ref).toBe("msg:whatsapp|e11");
  expect(moved.get("b")?.deferredAt).toBe(SEEN);
  expect(moved.get("e")?.watch).toMatchObject({
    ends: false,
    expects: "The signed form",
    triggers: [{ chat: "chat-e", from_me: false }],
  });
  expect(moved.get("f")?.closed?.refs.map((r) => r.ref)).toEqual([
    "msg:whatsapp|e1f-paid",
  ]);

  // Not due again; carried again by hand, every matter reads as it is and nothing is written.
  const lines = readFileSync(file, "utf8");
  expect(await migrateMatterLog(dir, state)).toBeUndefined();
  const again = carryLegacyMatters({
    corrections: join(memory, "corrections.jsonl"),
    d: NO_DELETIONS,
    decisions: join(memory, "decisions.jsonl"),
    desk: {
      leases: new Set(),
      open: new Set(["matter_00000000e1e0"]),
      waits: new Map(),
    },
    file,
    matters: MATTERS,
  });
  expect(new Set(again.values())).toEqual(
    new Set(["unchanged", "lone", "not_admitted", "close_refused"])
  );
  expect(readFileSync(file, "utf8")).toBe(lines);
  expect(readMatterLog(file).filter((e) => e.kind === "legacy")).toHaveLength(
    5
  );
  rmSync(dir, { force: true, recursive: true });
  rmSync(state, { force: true, recursive: true });
});

// Regression matter-log-reading (#2443, E2b-1): a log moved in before it held a matter's reading takes it once from
// the matter's latest legacy version, its opening never written again.
test("matter-log-reading: a matter the log took without its reading gets one revised from its version; run again, nothing is written", async () => {
  const dir = mkdtempSync(join(tmpdir(), "life-migrate-data-"));
  const memory = join(dir, "memory");
  mkdirSync(memory);
  const version = versionOf("1", {
    deadline: "2026-12-09T18:00:00.000Z",
    impact: "high",
    nextStep: { kind: "do", text: "Send the form" },
    sources: [
      {
        at: SEEN,
        channel: "whatsapp",
        quote: "Please send the signed form",
        sourceRef: "msg:whatsapp|e11",
      },
    ],
  });
  writeFileSync(
    join(memory, "matter-versions.jsonl"),
    `${JSON.stringify(version)}\n`
  );
  const head = { at: version.at, by: "model", matterId: version.id };
  const file = join(memory, "matter-log.jsonl");
  // As E1 wrote it: an opening and its legacy mark, no reading.
  writeFileSync(
    file,
    [
      {
        ...head,
        goal: version.goal,
        id: "mev_00000000e2b1",
        kind: "opened",
        origin: "inferred",
        people: [],
        primary: { at: SEEN, ref: "msg:whatsapp|e11" },
        projects: [],
      },
      {
        ...head,
        by: "code",
        file: "matter-versions.jsonl",
        id: "mev_00000000e2b2",
        kind: "legacy",
        rev: 1,
      },
    ]
      .map((e) => `${JSON.stringify(e)}\n`)
      .join("")
  );

  expect(await enrichMatterLog(dir)).toEqual({ matters: 1, revised: 1 });

  expect(readMatterLog(file).map((e) => e.kind)).toEqual([
    "opened",
    "legacy",
    "revised",
  ]);
  const [m] = projectMatterLog(NO_DELETIONS, undefined, file).matters;
  expect(m).toMatchObject({
    deadline: "2026-12-09T18:00:00.000Z",
    delivery: "offer",
    evidence: "strong",
    impact: "high",
    nextStep: { kind: "do", text: "Send the form" },
    sources: [
      {
        at: SEEN,
        channel: "whatsapp",
        quote: "Please send the signed form",
        ref: "msg:whatsapp|e11",
      },
    ],
    title: "Matter 1",
  });
  const lines = readFileSync(file, "utf8");
  expect(await enrichMatterLog(dir)).toBeUndefined();
  expect(readFileSync(file, "utf8")).toBe(lines);
  rmSync(dir, { force: true, recursive: true });
});
