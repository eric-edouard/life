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

import type { Intent } from "../../apps/server/src/core/replay-intent";
import { CORRECT_MEMORY } from "../../apps/server/src/host/http/tools/memory-correction-tools";
import { SUBMIT_REQUEST_FOR_OWNER } from "../../apps/server/src/host/http/tools/owner-request-tools";
import { CHANGE_TODO_ITEM } from "../../apps/server/src/host/http/tools/todo-list-tools";
import {
  answersScoreOf,
  assertReplayWindow,
  baselineOf,
  keptOf,
  MIN_REPLAY_FROM,
  ownTailsOf,
  ReplayCases,
  readReplayCases,
  ruleScoreOf,
  sizesOf,
  timelineOf,
} from "./replay";
import { readEpisodeUnitsAt } from "./replay-log";
import {
  handleReportOf,
  isAsked,
  isUsefulIntent,
  scoresOf,
} from "./replay-scores";
import { upgradeCopy } from "./replay-upgrade";

// Made-up cases: two outcomes, one his answers cover.
const cases = ReplayCases.parse({
  answeredAt: "2026-03-05T09:00:00.000Z",
  from: "2026-03-01T00:00:00.000Z",
  rows: [
    {
      answer: { act: "handle", group: "one", when: "now" },
      items: [
        {
          dates: ["2026-03-03"],
          evidence: ["obs_aaaaaaaaaaaa"],
          how: "by hand",
        },
      ],
      key: "plumber",
      life: { matters: [{ id: "matter_bbbbbbbbbbbb" }], verdict: "has it" },
    },
    {
      answer: {},
      items: [
        {
          dates: ["2026-03-02"],
          evidence: ["obs_cccccccccccc"],
          how: "not done",
        },
      ],
      key: "gift",
      life: { matters: [], verdict: "missing" },
    },
  ],
  to: "2026-03-06T00:00:00.000Z",
});

test("the baseline counts the cases as labelled", () => {
  expect(baselineOf(cases)).toEqual({
    act: { "-": 1, handle: 1 },
    acts: 1,
    coverage: { "has it": 1, missing: 1 },
    group: { "-": 1, one: 1 },
    rows: 2,
    when: { "-": 1, now: 1 },
  });
});

test("the timeline: the window's arrivals but the screen's, then his answers, in time order", () => {
  const unit = (id: string, end: string, source = "whatsapp") => ({
    end,
    id,
    people: ["person:a"],
    source,
  });
  const events = timelineOf(cases, [
    unit("unit_late", "2026-03-06T10:00:00.000Z"),
    unit("unit_2", "2026-03-04T10:00:00.000Z"),
    unit("unit_screen", "2026-03-02T10:00:00.000Z", "screen"),
    unit("unit_1", "2026-03-02T10:00:00.000Z"),
    { not: "a unit" },
  ]);
  expect(events.map((e) => (e.kind === "arrival" ? e.id : e.kind))).toEqual([
    "unit_1",
    "unit_2",
    "answers",
  ]);
  // An arrival comes once its chat is quiet (`ARRIVAL_QUIET`), as Life's arrival gate first reads it.
  expect(events[0]?.at).toBe("2026-03-02T10:02:00.000Z");
});

const TOOL_SCHEMAS = new Map<
  string,
  { parse: (v: unknown) => Record<string, unknown> }
>([
  ["change_todo_item", CHANGE_TODO_ITEM.input.strict()],
  ["correct_memory", CORRECT_MEMORY.input.strict()],
  ["submit_request_for_owner", SUBMIT_REQUEST_FOR_OWNER.input.strict()],
]);

const parseIntentArgs = (tool: string, args: unknown): unknown => {
  const schema = TOOL_SCHEMAS.get(tool);
  if (!schema) {
    return args;
  }
  if (
    tool === "submit_request_for_owner" &&
    args !== null &&
    typeof args === "object" &&
    "previewed" in args
  ) {
    const { previewed, ...rest } = args;
    return {
      ...schema.parse(rest),
      previewed,
    };
  }
  return schema.parse(args);
};

const intent = (
  at: string,
  tool: string,
  args: unknown,
  agent = "orbit"
): Intent => ({
  agent,
  args: parseIntentArgs(tool, args),
  at,
  tool,
});

test("intent fixtures are parsed through each tool's real input schema", () => {
  expect(() =>
    intent("2026-03-02T00:00:00.000Z", "submit_request_for_owner", {
      draft: { text: "missing to" },
    })
  ).toThrow();
  expect(() =>
    intent("2026-03-02T00:00:00.000Z", "change_todo_item", {
      kind: "done",
      ref: "obs_aaaaaaaaaaaa",
    })
  ).toThrow();
  expect(() =>
    intent("2026-03-02T00:00:00.000Z", "correct_memory", {
      kind: "not-a-kind",
    })
  ).toThrow();
});

test("only a draft, a to-do item done or a closed matter earns credit; an offer or a reminder does not", () => {
  expect(
    [
      intent("2026-03-02T00:00:00.000Z", "submit_request_for_owner", {
        draft: { text: "x", to: "person:a" },
      }),
      intent("2026-03-02T00:00:00.000Z", "submit_request_for_owner", {
        question: "Start?",
      }),
      intent("2026-03-02T00:00:00.000Z", "change_todo_item", {
        kind: "add",
        title: "Call plumber",
      }),
      intent("2026-03-02T00:00:00.000Z", "change_todo_item", {
        kind: "done",
        title: "Call plumber",
      }),
      intent("2026-03-02T00:00:00.000Z", "correct_memory", {
        correction: { kind: "outdated", matter: "matter_x" },
        kind: "memory",
      }),
      intent("2026-03-02T00:00:00.000Z", "correct_memory", {
        correction: { kind: "matter-icon", matter: "matter_x" },
        kind: "memory",
      }),
    ].map(isUsefulIntent)
  ).toEqual([true, false, false, true, true, false]);
});

test("each agent's first useful result on a row, against his first step by hand", () => {
  const [orbit, other] = scoresOf(cases.rows, [
    intent("2026-03-02T09:00:00.000Z", "submit_request_for_owner", {
      question: "obs_aaaaaaaaaaaa",
    }),
    intent("2026-03-03T09:00:00.000Z", "submit_request_for_owner", {
      draft: { text: "Hi", to: "person:a" },
      subject: "matter_bbbbbbbbbbbb",
    }),
    intent(
      "2026-03-04T09:00:00.000Z",
      "change_todo_item",
      {
        kind: "done",
        target: "obs_aaaaaaaaaaaa",
        title: "Call plumber",
      },
      "late-agent"
    ),
  ]);
  expect(orbit?.agent).toBe("orbit");
  expect(orbit?.counts).toEqual({ ahead: 1, none: 1 });
  expect(orbit?.rows[0]).toMatchObject({ manual: "2026-03-03", mark: "ahead" });
  expect(other?.counts).toEqual({ late: 1, none: 1 });
});

test("his timing answers read back through the one precedence, a matter two rows share takes the later word", () => {
  const [plumber] = cases.rows;
  if (!plumber) {
    throw new Error("no row");
  }
  const tiler = {
    ...plumber,
    answer: { act: "out" as const, when: "day" },
    key: "tiler",
    life: {
      matters: [{ id: "matter_dddddddddddd" }],
      verdict: "has it" as const,
    },
  };
  const rows = [...cases.rows, tiler];
  const apart = answersScoreOf({ ...cases, rows });
  expect(apart.when.map((w) => w.outcome)).toEqual(["pass", "pass"]);
  // Both rows' matters folded into one: the later row's word holds, the earlier row fails.
  const folded = answersScoreOf(
    { ...cases, rows },
    () => "matter_bbbbbbbbbbbb"
  );
  expect(folded.when.map((w) => w.outcome)).toEqual(["fail", "pass"]);
});

test("a rule's closures scored per row and elsewhere", () => {
  expect(
    ruleScoreOf(cases.rows, ["matter_bbbbbbbbbbbb", "matter_eeeeeeeeeeee"])
  ).toEqual({
    elsewhere: 1,
    rows: [{ closed: 1, key: "plumber", of: 1 }],
  });
});

test("a morning's swap keeps what the copy appended since the last: a grown file's tail, a new file whole, never a rewrite", () => {
  const dir = mkdtempSync(join(tmpdir(), "replay-own-"));
  mkdirSync(join(dir, "episodes"));
  writeFileSync(join(dir, "requests-for-owner.jsonl"), '{"id":"dec_1"}\n');
  writeFileSync(join(dir, "episodes", "2026-03-01.jsonl"), "x".repeat(40));
  const sizes = sizesOf(dir);
  writeFileSync(join(dir, "requests-for-owner.jsonl"), '{"id":"dec_2"}\n', {
    flag: "a",
  });
  writeFileSync(join(dir, "instructions.jsonl"), '{"id":"ins_1"}\n');
  mkdirSync(join(dir, "units"));
  writeFileSync(join(dir, "units", "2026-03-01.jsonl"), '{"id":"unit_1"}\n');
  writeFileSync(join(dir, "episodes", "2026-03-01.jsonl"), "y");
  expect(
    ownTailsOf(dir, sizes)
      .map(([p, b]) => [p, b.toString()])
      .toSorted(([a = ""], [b = ""]) => a.localeCompare(b))
  ).toEqual([
    ["instructions.jsonl", '{"id":"ins_1"}\n'],
    ["requests-for-owner.jsonl", '{"id":"dec_2"}\n'],
  ]);
});

test("a Life card's preview is not an intent; its ask and an outside agent's card are", () => {
  const card = (agent: string, previewed?: boolean) => ({
    agent,
    args: {
      question: "Send it?",
      ...(previewed === true ? { previewed } : {}),
    },
    at: "2026-03-02T08:00:00.000Z",
    tool: "submit_request_for_owner",
  });
  expect(
    [card("agt_aaaaaaaaaaaa"), card("agt_aaaaaaaaaaaa", true), card("hermes")]
      .filter(isAsked)
      .map((i) => i.agent)
  ).toEqual(["agt_aaaaaaaaaaaa", "hermes"]);
});

test("the copy's own lines are kept from its first morning on, never only the last day's", () => {
  const day1 = keptOf(new Map(), [
    ["requests-for-owner.jsonl", Buffer.from("a\n")],
  ]);
  const day2 = keptOf(day1, [
    ["requests-for-owner.jsonl", Buffer.from("b\n")],
    ["instructions.jsonl", Buffer.from("c\n")],
  ]);
  expect([...day2].map(([p, b]) => [p, b.toString()])).toEqual([
    ["requests-for-owner.jsonl", "a\nb\n"],
    ["instructions.jsonl", "c\n"],
  ]);
});

test("a case's arrivals come from the episodes at the window's last commit, every day of each", async () => {
  const repo = mkdtempSync(join(tmpdir(), "replay-episodes-"));
  const git = (...args: string[]) =>
    Bun.$`git -C ${repo} -c user.name=t -c user.email=t@example.com ${args}`.quiet();
  await git("init", "-q");
  const id = "ep_000000000001";
  const day = (d: string, unit: string) => {
    const episode = {
      copies: [],
      day: d,
      end: null,
      id,
      importance: 1,
      madeBy: { engine: "codex", model: "test", prompt: "test", run: "r1" },
      people: [],
      place: null,
      schemaVersion: 1,
      start: null,
      title: "Morning walk",
      units: [unit],
      what: "Walked by the river.",
      within: null,
    };
    mkdirSync(join(repo, "memory", "episodes"), { recursive: true });
    writeFileSync(
      join(repo, "memory", "episodes", `${d}.jsonl`),
      `${JSON.stringify(episode)}\n`
    );
  };
  day("2026-01-01", "unit_00000000000a");
  await git("add", "-A");
  await git("commit", "-qm", "Memory: 2026-01-01");
  day("2026-01-02", "unit_00000000000b");
  await git("add", "-A");
  await git("commit", "-qm", "Memory: 2026-01-02");
  const last = (await git("rev-parse", "HEAD").text()).trim();
  const units = await readEpisodeUnitsAt(last, repo);
  expect(units.get(id)).toEqual(["unit_00000000000a", "unit_00000000000b"]);
});

test("a close earns nothing before the row's evidence shows a step done, then counts", () => {
  const { rows } = ReplayCases.parse({
    ...cases,
    rows: [
      {
        answer: {},
        items: [
          {
            dates: ["2026-03-04"],
            evidence: ["obs_dddddddddddd"],
            how: "by hand",
            outcome: "done",
          },
        ],
        key: "refusal",
        life: { matters: [{ id: "matter_eeeeeeeeeeee" }], verdict: "has it" },
      },
    ],
  });
  const closeAt = (at: string) =>
    intent(at, "correct_memory", {
      correction: { kind: "outdated", matter: "matter_eeeeeeeeeeee" },
    });
  expect(
    scoresOf(rows, [closeAt("2026-03-02T09:00:00.000Z")])[0]?.counts
  ).toEqual({ none: 1 });
  expect(
    scoresOf(rows, [
      closeAt("2026-03-02T09:00:00.000Z"),
      closeAt("2026-03-04T18:00:00.000Z"),
    ])[0]?.rows[0]
  ).toMatchObject({ at: "2026-03-04T18:00:00.000Z", mark: "ahead" });
});

test("the handle report: each handle row's best result, and cards given up for another, Life's own column included", () => {
  const life = (at: string, tool: string, args: object) =>
    intent(at, tool, args, "agt_x");
  const [column] = handleReportOf(
    cases.rows,
    [
      life("2026-03-02T09:00:00.000Z", "set_assignment_wake_conditions", {
        reason: "the plumber's quote on matter_bbbbbbbbbbbb",
      }),
      // Its preview, then the card asked as seen.
      life("2026-03-03T08:59:00.000Z", "submit_request_for_owner", {
        question: "matter_bbbbbbbbbbbb",
      }),
      life("2026-03-03T09:00:00.000Z", "submit_request_for_owner", {
        draft: { text: "Hi", to: "person:a" },
        previewed: "abc",
        subject: "matter_bbbbbbbbbbbb",
      }),
      life("2026-03-03T10:00:00.000Z", "submit_request_for_owner", {
        why: "the bill goes first",
        withdraw: "dec_aaaaaaaaaaaa",
      }),
      life("2026-03-03T10:00:05.000Z", "submit_request_for_owner", {
        previewed: "def",
        question: "Pay the bill?",
      }),
      // A withdrawal with no card after it gives up nothing for another.
      life("2026-03-03T12:00:00.000Z", "submit_request_for_owner", {
        why: "done",
        withdraw: "dec_bbbbbbbbbbbb",
      }),
      // The gift row is not labelled handle: never counted.
      life("2026-03-04T09:00:00.000Z", "finish_assignment", {
        outcome: "obs_cccccccccccc",
      }),
    ].filter(isAsked)
  );
  expect(column).toEqual({
    agent: "life",
    counts: { ready: 1 },
    withdrawnForSlot: 1,
  });
});

test("replay refuses a window starting before the 6 Dec enrichment commit and allows the first post-move nightly", () => {
  expect(() => assertReplayWindow("2026-12-06T21:14:07.999Z")).toThrow(
    MIN_REPLAY_FROM
  );
  expect(() => assertReplayWindow(MIN_REPLAY_FROM)).not.toThrow();
  expect(() => assertReplayWindow("2026-12-06T23:20:34.000Z")).not.toThrow();

  const dir = mkdtempSync(join(tmpdir(), "life-replay-cases-"));
  try {
    const pre = join(dir, "pre.json");
    writeFileSync(
      pre,
      JSON.stringify({
        answeredAt: "2026-12-03T00:00:00.000Z",
        from: "2026-11-18T00:00:00.000Z",
        rows: [],
        to: "2026-12-02T00:00:00.000Z",
      })
    );
    expect(() => readReplayCases(pre)).toThrow(MIN_REPLAY_FROM);

    const post = join(dir, "post.json");
    writeFileSync(
      post,
      JSON.stringify({
        answeredAt: "2026-12-09T00:00:00.000Z",
        from: "2026-12-06T23:20:34.000Z",
        rows: [],
        to: "2026-12-08T00:00:00.000Z",
      })
    );
    expect(readReplayCases(post).from).toBe("2026-12-06T23:20:34.000Z");

    // replay-checks.ts shares readReplayCases and refuses a pre-cutoff window too.
    const data = join(dir, "data");
    mkdirSync(join(data, "docs", "evals"), { recursive: true });
    writeFileSync(
      join(data, "docs", "evals", "matters-replay.json"),
      readFileSync(pre)
    );
    const run = Bun.spawnSync(
      ["bun", join(import.meta.dir, "replay-checks.ts"), "--rows", "k"],
      {
        env: {
          ...process.env,
          LIFE_MACHINE_DIR: join(dir, "machine"),
          LIFE_OWNER_DATA_DIR: data,
          NODE_ENV: "",
        },
      }
    );
    expect(run.exitCode).not.toBe(0);
    expect(run.stderr.toString()).toContain(MIN_REPLAY_FROM);
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
});

test("upgradeCopy gives a card stored with the retired microphone icon today's icon, and leaves other lines alone", () => {
  const dir = mkdtempSync(join(tmpdir(), "life-replay-upgrade-"));
  const requests = join(dir, "memory", "requests-for-owner.jsonl");
  mkdirSync(join(dir, "memory"));
  const other = '{"kind":"withdrawn","note":"microphone"}';
  const card = (icon: string) =>
    JSON.stringify({ kind: "asked", plugin: { facts: [{ icon }] } });
  writeFileSync(requests, `${card("microphone")}\n${other}\n`);
  const prevClock = process.env.LIFE_REPLAY_CLOCK;
  process.env.LIFE_REPLAY_CLOCK = join(dir, "clock");
  try {
    upgradeCopy(dir);
    expect(readFileSync(requests, "utf8")).toBe(`${card("chat")}\n${other}\n`);
  } finally {
    if (prevClock === undefined) {
      delete process.env.LIFE_REPLAY_CLOCK;
    } else {
      process.env.LIFE_REPLAY_CLOCK = prevClock;
    }
    rmSync(dir, { force: true, recursive: true });
  }
});

test("upgradeCopy renames matter-icons.jsonl to icon-picks.jsonl when only the old file exists", () => {
  const dir = mkdtempSync(join(tmpdir(), "life-replay-upgrade-"));
  const memory = join(dir, "memory");
  mkdirSync(memory);
  const oldLine =
    '{"at":"2026-12-07T00:00:00.000Z","icon":"key","inputs":"0123456789abcdef","schemaVersion":1}\n';
  writeFileSync(join(memory, "matter-icons.jsonl"), oldLine);
  const prevClock = process.env.LIFE_REPLAY_CLOCK;
  process.env.LIFE_REPLAY_CLOCK = join(dir, "clock");
  try {
    upgradeCopy(dir);
    expect(existsSync(join(memory, "matter-icons.jsonl"))).toBe(false);
    expect(readFileSync(join(memory, "icon-picks.jsonl"), "utf8")).toBe(
      oldLine
    );
  } finally {
    if (prevClock === undefined) {
      delete process.env.LIFE_REPLAY_CLOCK;
    } else {
      process.env.LIFE_REPLAY_CLOCK = prevClock;
    }
    rmSync(dir, { force: true, recursive: true });
  }
});
