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
import { projectMatterLog } from "../memory/matters/matter-events";
import { Correction } from "../records/observation";
import { retagArgsOf } from "./google-calendar";
import {
  isAppOnOwnLife,
  migrateDecisionEventTags,
  migrateDecisionNames,
  migrateMatterNames,
  migrateSettingsFile,
  moveSeenDecisions,
  repairFix3aCloses,
  runReleaseMigrations,
  senderLineOf,
  settingsOf,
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

test("the matter names step: a deletion's attention keys read matter:, his words stay, the seen state stays on a copy; run again, nothing changes", async () => {
  const dir = mkdtempSync(join(tmpdir(), "life-migrate-data-"));
  const state = mkdtempSync(join(tmpdir(), "life-migrate-"));
  mkdirSync(join(dir, "memory"));
  mkdirSync(join(state, "watch"));
  const corrections = join(dir, "memory", "corrections.jsonl");
  const other =
    '{"at":"2026-11-15T09:00:00.000Z","kind":"wrong","note":"attention:matter_000000000001","observations":["obs_000000000001"],"schemaVersion":1}';
  const deleted =
    '{"keptMatterVersions":[{"dropped":["a"],"key":"attention:matter_000000000002:3"}],"kind":"deleted","note":"attention:x","shown":["attention:matter_000000000002:3","persona:p1"]}';
  writeFileSync(corrections, `${other}\n${deleted}\n`);
  writeFileSync(join(state, "watch", "attention-seen.json"), "{}");
  await migrateMatterNames(dir, state);
  expect(readFileSync(corrections, "utf8")).toBe(
    `${other}\n{"keptMatterVersions":[{"dropped":["a"],"key":"matter:matter_000000000002:3"}],"kind":"deleted","note":"attention:x","shown":["matter:matter_000000000002:3","persona:p1"]}\n`
  );
  // Life's state moves only in the app on his own Life, never on a copy.
  expect(existsSync(join(state, "watch", "attention-seen.json"))).toBe(true);
  const before = readFileSync(corrections, "utf8");
  await migrateMatterNames(dir, state);
  expect(readFileSync(corrections, "utf8")).toBe(before);
});

// Regression start-never-reads-matter-versions (#2881, PR 4a): startup migrations never read or rewrite
// matter-versions.jsonl, attention-matters.jsonl, or matter-icons.jsonl, and never create matter-log.jsonl.
test("start-never-reads-matter-versions: runReleaseMigrations ignores legacy matter files and succeeds on a fresh memory", async () => {
  const dir = mkdtempSync(join(tmpdir(), "life-migrate-data-"));
  const state = mkdtempSync(join(tmpdir(), "life-migrate-"));
  const memory = join(dir, "memory");
  mkdirSync(memory);
  const poisoned = "{not valid json\n";
  writeFileSync(join(memory, "matter-versions.jsonl"), poisoned);
  writeFileSync(join(memory, "attention-matters.jsonl"), poisoned);
  writeFileSync(join(memory, "matter-icons.jsonl"), poisoned);

  await runReleaseMigrations(state, dir);

  expect(readFileSync(join(memory, "matter-versions.jsonl"), "utf8")).toBe(
    poisoned
  );
  expect(readFileSync(join(memory, "attention-matters.jsonl"), "utf8")).toBe(
    poisoned
  );
  expect(readFileSync(join(memory, "matter-icons.jsonl"), "utf8")).toBe(
    poisoned
  );
  expect(existsSync(join(memory, "matter-log.jsonl"))).toBe(false);
  expect(existsSync(join(memory, "icon-picks.jsonl"))).toBe(false);

  // Once the one-time Fix 3A repair marker is set, even with a live log present, a poisoned matter-versions.jsonl is never read.
  writeFileSync(join(memory, "matter-log.jsonl"), "");
  await runReleaseMigrations(state, dir);
  expect(readFileSync(join(memory, "matter-versions.jsonl"), "utf8")).toBe(
    poisoned
  );

  // A fresh init-style empty memory also runs cleanly without creating legacy files.
  const fresh = mkdtempSync(join(tmpdir(), "life-migrate-fresh-"));
  const freshState = mkdtempSync(join(tmpdir(), "life-migrate-fresh-state-"));
  mkdirSync(join(fresh, "memory"));
  await runReleaseMigrations(freshState, fresh);
  expect(existsSync(join(fresh, "memory", "matter-log.jsonl"))).toBe(false);
  expect(existsSync(join(fresh, "memory", "matter-versions.jsonl"))).toBe(
    false
  );
  rmSync(dir, { force: true, recursive: true });
  rmSync(fresh, { force: true, recursive: true });
  rmSync(freshState, { force: true, recursive: true });
  rmSync(state, { force: true, recursive: true });
});

test("Fix 3A repair: re-closes 6 Dec matters missing from the log with their state, steps and his marks, then skips via done marker", async () => {
  const dir = mkdtempSync(join(tmpdir(), "life-fix3a-data-"));
  const state = mkdtempSync(join(tmpdir(), "life-fix3a-state-"));
  const memory = join(dir, "memory");
  mkdirSync(memory);
  const baseMatter = (overrides: Record<string, unknown>) => ({
    areas: [],
    at: "2026-12-06T15:00:00.000Z",
    benefit: "high",
    closedAt: "2026-12-06T15:00:00.000Z",
    closingRefs: [],
    deadline: null,
    delayCost: "low",
    delivery: "offer",
    evidence: "strong",
    goal: "Finish the task",
    id: "matter_000000000001",
    impact: "medium",
    madeBy: { model: "test", prompt: "v11", run: "r1" },
    materialChange: "none",
    matterKey: "task-1",
    nextLook: null,
    nextStep: { kind: "do", text: "Do it" },
    people: [],
    policyHash: "0123456789abcdef",
    projects: [],
    rev: 1,
    schemaVersion: 1,
    sources: [
      {
        at: "2026-12-05T10:00:00.000Z",
        sourceRef: "msg:whatsapp|wamid-1",
      },
    ],
    state: "done",
    steps: [
      {
        ending: "done",
        kind: "to_do",
        ref: "obs_000000000001",
      },
    ],
    title: "Task one",
    unknowns: [],
    ...overrides,
  });
  const versions = [
    // 6 Dec done with raw source + feedback + matter-direction correction
    baseMatter({
      feedback: "useful",
      id: "matter_000000000001",
      state: "done",
    }),
    // 6 Dec dismissed with only derived source (obs_)
    baseMatter({
      id: "matter_000000000002",
      sources: [
        { at: "2026-12-05T10:00:00.000Z", sourceRef: "obs_000000000002" },
      ],
      state: "dismissed",
      steps: [
        {
          ending: "dismissed",
          kind: "to_do",
          ref: "obs_000000000002",
        },
      ],
    }),
    // 6 Dec closed but already in matter-log.jsonl: skipped
    baseMatter({ id: "matter_000000000003", state: "done" }),
    // 5 Dec closed: not Fix 3A, skipped
    baseMatter({
      at: "2026-12-05T15:00:00.000Z",
      closedAt: "2026-12-05T15:00:00.000Z",
      id: "matter_000000000004",
      state: "done",
    }),
    // 6 Dec still open: skipped
    baseMatter({
      closedAt: undefined,
      id: "matter_000000000005",
      state: "open",
    }),
  ];
  writeFileSync(
    join(memory, "matter-versions.jsonl"),
    `${versions.map((v) => JSON.stringify(v)).join("\n")}\n`
  );
  writeFileSync(
    join(memory, "matter-log.jsonl"),
    `${JSON.stringify({
      at: "2026-12-06T12:00:00.000Z",
      by: "code",
      goal: "Already logged",
      id: "mev_000000000001",
      kind: "opened",
      matterId: "matter_000000000003",
      origin: "inferred",
      people: [],
      primary: { at: "2026-12-05T10:00:00.000Z", ref: "msg:whatsapp|wamid-3" },
      projects: [],
    })}\n`
  );
  writeFileSync(
    join(memory, "corrections.jsonl"),
    `${JSON.stringify({
      at: "2026-12-06T11:00:00.000Z",
      goal: "His pinned goal",
      kind: "matter-direction",
      matter: "matter_000000000001",
      schemaVersion: 1,
      steps: ["obs_000000000001"],
    })}\n`
  );

  const res = await repairFix3aCloses(dir, state);
  expect(res).toEqual({
    appended: 12,
    byKind: {
      closed: 2,
      opened: 2,
      pin: 2,
      revised: 2,
      step: 2,
      step_ended: 2,
    },
    matters: 2,
  });
  expect(existsSync(join(state, "migrations", "fix-3a-closes.done"))).toBe(
    true
  );

  const proj = projectMatterLog(
    NO_DELETIONS,
    undefined,
    join(memory, "matter-log.jsonl")
  );
  expect(proj.refused).toEqual([]);
  const m1 = proj.matters.find((m) => m.id === "matter_000000000001");
  const m2 = proj.matters.find((m) => m.id === "matter_000000000002");
  expect(m1?.lifecycle).toBe("closed");
  expect(m1?.closed?.ending).toBe("done");
  expect(m1?.feedback).toBe("useful");
  expect(m1?.goal).toBe("His pinned goal");
  expect(m1?.steps[0]?.ending).toBe("done");
  expect(m2?.lifecycle).toBe("closed");
  expect(m2?.closed?.ending).toBe("dropped");
  expect(m2?.steps[0]?.ending).toBe("dropped");
  expect(
    proj.matters.find((m) => m.id === "matter_000000000004")
  ).toBeUndefined();
  expect(
    proj.matters.find((m) => m.id === "matter_000000000005")
  ).toBeUndefined();

  // Second run hits the zero-cost done marker without reading matter-versions.jsonl.
  writeFileSync(join(memory, "matter-versions.jsonl"), "{poisoned\n");
  expect(await repairFix3aCloses(dir, state)).toBeUndefined();

  rmSync(dir, { force: true, recursive: true });
  rmSync(state, { force: true, recursive: true });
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
