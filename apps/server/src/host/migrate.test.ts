import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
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
import { retagArgsOf } from "./google-calendar";
import {
  enrichMatterLog,
  isAppOnOwnLife,
  migrateDecisionEventTags,
  migrateDecisionNames,
  migrateIconPicks,
  migrateMatterLog,
  migrateMatterNames,
  migrateSettingsFile,
  migrateStepKinds,
  moveSeenDecisions,
  runReleaseMigrations,
  senderLineOf,
  settingsOf,
  stepKindLineOf,
} from "./migrate";

test("the settings step drops `agents` and keeps the rest; a file without it is left as it is", () => {
  const without = { sources: ["git"] };
  expect(settingsOf(without)).toBe(without);
  const state = mkdtempSync(join(tmpdir(), "life-migrate-"));
  const path = join(state, "settings.json");
  writeFileSync(
    path,
    JSON.stringify({ agents: { Comet: { wake: ["comet"] } }, ...without })
  );
  migrateSettingsFile(state);
  expect(JSON.parse(readFileSync(path, "utf8"))).toEqual(without);
});

test("a helper starting after the step leaves a later change of the settings as it is", () => {
  const state = mkdtempSync(join(tmpdir(), "life-migrate-"));
  const path = join(state, "settings.json");
  writeFileSync(
    path,
    JSON.stringify({ agents: {}, memoryLanguage: "English" })
  );
  migrateSettingsFile(state);
  writeFileSync(path, JSON.stringify({ memoryLanguage: "French" }));
  migrateSettingsFile(state);
  expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({
    memoryLanguage: "French",
  });
  expect(existsSync(`${path}.migrate.lock`)).toBe(false);
});

test("the settings step drops the halo's `aura` and keeps the rest", () => {
  expect(settingsOf({ aura: { colour: 3 }, sources: ["git"] })).toEqual({
    sources: ["git"],
  });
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
  await runReleaseMigrations(mkdtempSync(join(tmpdir(), "life-migrate-")), dir);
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
  await runReleaseMigrations(mkdtempSync(join(tmpdir(), "life-migrate-")), dir);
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
  // Life's state moves only in the app on his own Life, never on a copy.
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
  await runReleaseMigrations(mkdtempSync(join(tmpdir(), "life-migrate-")), dir);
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
  await runReleaseMigrations(mkdtempSync(join(tmpdir(), "life-migrate-")), dir);
  expect(readFileSync(path, "utf8")).toBe(before);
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

test("Life's card events take the decision tag once, failures stay for the next run, his other events are never touched", async () => {
  // A fake calendar as Google keeps it: the list filters by one private property, a patch merges the properties given.
  const events = new Map<string, Record<string, string>>([
    ["card-1", { lifeCard: "dec_000000000001", lifeOutput: "card" }],
    ["card-2", { lifeCard: "dec_000000000002", lifeOutput: "card" }],
    [
      "appointment",
      { lifeAppointment: "apt_000000000001", lifeOutput: "appointments" },
    ],
    ["his", { someApp: "card" }],
  ]);
  const before = structuredClone(Object.fromEntries(events));
  const patched: string[] = [];
  let failing = "card-2";
  const cal = {
    list: (_from: string, _to: string, filter?: string) => {
      const [k, v] = (filter ?? "").split("=");
      return Promise.resolve(
        [...events]
          .filter(([, props]) => k !== undefined && props[k] === v)
          .map(([id, props]) => ({ allDay: false, id, props }))
      );
    },
    retag: (id: string, props: Record<string, string>) => {
      if (id === failing) {
        return Promise.reject(new Error("offline"));
      }
      patched.push(id);
      events.set(id, { ...events.get(id), ...props });
      return Promise.resolve();
    },
  };
  expect(await migrateDecisionEventTags(cal)).toBe(1);
  expect(events.get("card-2")).toEqual(before["card-2"]);
  failing = "";
  expect(await migrateDecisionEventTags(cal)).toBe(1);
  expect(events.get("card-1")).toEqual({
    lifeCard: "",
    lifeDecision: "dec_000000000001",
    lifeOutput: "decision",
  });
  expect(events.get("card-2")?.lifeDecision).toBe("dec_000000000002");
  expect(events.get("appointment")).toEqual(before.appointment);
  expect(events.get("his")).toEqual(before.his);
  expect(await migrateDecisionEventTags(cal)).toBe(0);
  expect(patched).toEqual(["card-1", "card-2"]);
});

test("the tag migration patches only an event tagged as Life's card, and only its private properties, telling no guest", async () => {
  expect(
    retagArgsOf("cal@x", "card-1", {
      lifeCard: "",
      lifeDecision: "dec_000000000001",
      lifeOutput: "decision",
    })
  ).toEqual([
    "update",
    "cal@x",
    "card-1",
    "--private-prop=lifeCard=",
    "--private-prop=lifeDecision=dec_000000000001",
    "--private-prop=lifeOutput=decision",
    "--send-updates=none",
  ]);
  const patched: string[] = [];
  const unfiltered = {
    list: () =>
      Promise.resolve<
        { allDay: boolean; id: string; props: Record<string, string> }[]
      >([
        {
          allDay: false,
          id: "card",
          props: { lifeCard: "dec_000000000003", lifeOutput: "card" },
        },
        { allDay: false, id: "his", props: { someApp: "card" } },
      ]),
    retag: (id: string) => {
      patched.push(id);
      return Promise.resolve();
    },
  };
  expect(await migrateDecisionEventTags(unfiltered)).toBe(1);
  expect(patched).toEqual(["card"]);
});

test("the icon picks step: matter-icons.jsonl moves to icon-picks.jsonl byte for byte, a torn tail kept; run again, nothing changes", async () => {
  const dir = mkdtempSync(join(tmpdir(), "life-migrate-data-"));
  mkdirSync(join(dir, "memory"));
  const old = join(dir, "memory", "matter-icons.jsonl");
  const to = join(dir, "memory", "icon-picks.jsonl");
  const bytes =
    '{"at":"2026-12-01T00:00:00.000Z","icon":"key","inputs":"0123456789abcdef","schemaVersion":1}\n{"at":"2026-12-0';
  writeFileSync(old, bytes);
  await migrateIconPicks(dir);
  expect(existsSync(old)).toBe(false);
  expect(readFileSync(to, "utf8")).toBe(bytes);
  await migrateIconPicks(dir);
  expect(readFileSync(to, "utf8")).toBe(bytes);
});

test("the senders step (#2532): each message a matter event cites takes its sender, a given one kept, any other ref or line byte for byte", () => {
  const senderOf = (ref: string) =>
    ref === "msg:whatsapp|wamid-1" ? "unknown:+15550000001" : undefined;
  const opened =
    '{"at":"2026-12-07T09:00:00.000Z","by":"model","id":"mev_1","kind":"opened","matterId":"matter_000000000001","primary":{"at":"2026-12-07T09:00:00.000Z","ref":"msg:whatsapp|wamid-1"}}';
  expect(JSON.parse(senderLineOf(opened, senderOf)).primary).toEqual({
    at: "2026-12-07T09:00:00.000Z",
    by: "unknown:+15550000001",
    ref: "msg:whatsapp|wamid-1",
  });
  const kept =
    '{"kind":"closing","refs":[{"at":"2026-12-07T09:00:00.000Z","by":"person:me","ref":"msg:whatsapp|wamid-1"}]}';
  const gone =
    '{"kind":"closing","refs":[{"at":"2026-12-07T09:00:00.000Z","ref":"msg:whatsapp|wamid-9"}]}';
  const other = '{"kind":"pin","refs":[{"ref":"obs_000000000001"}]}';
  for (const l of [kept, gone, other]) {
    expect(senderLineOf(l, senderOf)).toBe(l);
  }
});

// Regression cli-never-runs-memory-migrations (#2851): running any `bun life` CLI command from a checkout/worktree
// drops retired settings keys for its own state (`migrateSettingsFile`) but never touches memory/ files.
test("cli-never-runs-memory-migrations: bun life commands drop retired settings keys and leave unmigrated memory/ files untouched", () => {
  const root = mkdtempSync(join(tmpdir(), "life-cli-no-migrate-"));
  const dir = join(root, "data");
  const memory = join(dir, "memory");
  const state = join(root, "state");
  mkdirSync(memory, { recursive: true });
  mkdirSync(state, { recursive: true });
  const fixtures: Record<string, string> = {
    "attention-matters.jsonl": `${JSON.stringify({ id: "matter_000000000001", nextCheck: "2026-12-03T09:00:00.000Z", state: "open", steps: [{ kind: "fact" }] })}\n`,
    "corrections.jsonl": `${JSON.stringify({ at: "2026-11-15T09:00:00.000Z", kind: "not-worth-naming", nameOrHandle: "Kit", schemaVersion: 1 })}\n${JSON.stringify({ at: "2026-11-15T09:00:00.000Z", kind: "check-dismissed", ref: "name:dre", schemaVersion: 1 })}\n`,
    "decisions.jsonl": `${JSON.stringify({ draft: { file: { mime: "application/pdf", name: "a.pdf", path: "/tmp/a.pdf", sha256: "0".repeat(64), size: 10 }, text: "Hi", to: "Kit" }, id: "dec_000000000001", kind: "asked" })}\n`,
    "matter-icons.jsonl":
      '{"at":"2026-12-01T00:00:00.000Z","icon":"key","inputs":"0123456789abcdef","schemaVersion":1}\n',
  };
  for (const [name, content] of Object.entries(fixtures)) {
    writeFileSync(join(memory, name), content);
  }
  writeFileSync(
    join(state, "settings.json"),
    JSON.stringify({ aura: { colour: 3 }, sources: ["git"] })
  );
  const entry = join(import.meta.dir, "../desk/life-entry.ts");
  const env = {
    ...process.env,
    HOME: root,
    LIFE_MACHINE_DIR: join(root, "machine"),
    LIFE_OWNER_DATA_DIR: dir,
    LIFE_STATE_DIR: state,
    NODE_ENV: "",
  };
  try {
    for (const args of [["settings"], ["app"]]) {
      const run = Bun.spawnSync(["bun", entry, ...args], { env });
      expect(run.exitCode).toBe(0);
    }
    expect(
      JSON.parse(readFileSync(join(state, "settings.json"), "utf8"))
    ).toEqual({
      sources: ["git"],
    });
    for (const [name, content] of Object.entries(fixtures)) {
      expect(readFileSync(join(memory, name), "utf8")).toBe(content);
    }
    for (const moved of [
      "icon-picks.jsonl",
      "matter-versions.jsonl",
      "matter-log.jsonl",
    ]) {
      expect(existsSync(join(memory, moved))).toBe(false);
    }
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});
