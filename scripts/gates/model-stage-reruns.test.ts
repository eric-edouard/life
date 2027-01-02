import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { repoFiles } from "@life/server/src/core/git";
import { LIFE_CODE_DIR } from "@life/server/src/core/paths";

import { isInstructionsFile, isLearningFile } from "./gate-source.test";

// G9 (`memory.pipeline.cached-reruns`): every memory and add-on stage that calls a model (`begin(`) is listed with the
// prompt versions it asks and the key its output is kept under, so an unchanged re-run (same key, same prompt version)
// makes no call and writes nothing; `rerun` names the test that proves it (`<test file>::<title start>`, under
// apps/server/src). Matters' and decisions' stages are B-MATTERS' and B-CARDS' rebuilds', outside this list.

interface Stage {
  file: string;
  key: string;
  prompts: readonly string[];
  /** The test proving an unchanged re-run makes no call; null only for a stage in `UNPROVEN`. */
  rerun: string | null;
  stage: string;
}

const MODEL_STAGES: readonly Stage[] = [
  {
    file: "memory/observer/learn-skills-writer.ts",
    key: "feedback cursor and digest of the bounded nightly input",
    prompts: ["memory-learned-skills.v2"],
    rerun:
      "memory/observer/learn-skills-writer.test.ts::captures original vs hand-edited draft delta, deduplicates repeats",
    stage: "learned-skills",
  },
  {
    file: "memory/episodes/episodes.ts",
    key: "each unit's verdict by unit hash and prompt: a day is read again only when one of its units has none",
    prompts: ["memory-episodes.v13"],
    rerun:
      "memory/episodes/episodes.test.ts::a day is read again when one of its units has no verdict by this prompt",
    stage: "episodes",
  },
  {
    file: "memory/observations/extract.ts",
    key: "each unit's `extracted` line by unit hash and prompt, written per lane",
    prompts: ["memory-extract.v12"],
    rerun:
      "memory/observations/extract-lanes.test.ts::extract-killed-lane-resumes-without-calls",
    stage: "extract",
  },
  {
    file: "memory/pages/pages.ts",
    key: "each page's `seen` run: only observations newer than it ask a call; a page written per batch",
    prompts: ["memory-pages.v6"],
    rerun: "memory/pages/pages-batches.test.ts::pages-written-per-batch",
    stage: "pages",
  },
  {
    file: "memory/people/closeness-writer.ts",
    key: "each person's rounded counts and prompt",
    prompts: ["memory-closeness.v1"],
    rerun:
      "memory/people/closeness.test.ts::judged again only when the rounded counts moved or the prompt changed",
    stage: "closeness",
  },
  {
    file: "memory/communication-styles/communication-styles.ts",
    key: "each style's `inputs` (`inputsOf(prompt, input)`)",
    prompts: ["memory-communication-style.v3", "memory-chat-style.v1"],
    rerun:
      "memory/communication-styles/communication-style-read.test.ts::styles-unchanged-inputs-no-call",
    stage: "communication-styles",
  },
  {
    file: "memory/pages/situations.ts",
    key: "each situation's digest: its subject's episodes and their recent facts, the page's digest, the persona",
    prompts: ["memory-owner-situation.v2", "memory-situation.v6"],
    rerun:
      "memory/pages/situations.test.ts::a situation's digest is its subject's episodes ending at their newest: the clock changes nothing, a new episode of theirs does",
    stage: "situations",
  },
  {
    file: "memory/pages/project-situations.ts",
    key: "each project's `inputs`: its directory facts and its matters' words by refs",
    prompts: ["memory-project-situation.v3"],
    rerun:
      "memory/pages/project-situations.test.ts::a night with nothing changed asks once",
    stage: "project-situations",
  },
  {
    file: "memory/pages/matter-briefing-pass.ts",
    key: "each matter's digest: the prompt and exactly what the call is told, its open requests included",
    prompts: ["matter-briefing.v2"],
    rerun:
      "memory/pages/matter-briefing-pass.test.ts::an unchanged matter asks nothing, and one that moved on keeps its words until they are written again",
    stage: "matter-briefing",
  },
  {
    file: "memory/pages/person-now-pass.ts",
    key: "each page's digest: the prompt, name, kind, his instructions that reach a page and exactly the texts it shows",
    prompts: ["person-now.v2"],
    rerun:
      "memory/pages/person-now-pass.test.ts::unchanged text asks nothing, and changed text is written again",
    stage: "person-now",
  },
  {
    file: "memory/pages/person-portrait-pass.ts",
    key: "each person's digest: the prompt, name, his instructions that reach a page, the add-ons used, their closed months, story and persona, and the days counted up to the newest month",
    prompts: ["person-portrait.v2"],
    rerun:
      "memory/pages/person-portrait-pass.test.ts::unchanged material asks nothing, and changed material is drawn again",
    stage: "person-portrait",
  },
  {
    file: "memory/people/conversation-summaries-writer.ts",
    key: "each conversation part's turns key and prompt",
    prompts: ["memory-conversation-summary.v2"],
    rerun:
      "memory/people/conversation-summaries.test.ts::a long conversation is asked once, stored as given and shown; asking again asks nothing",
    stage: "conversation-summaries",
  },
  {
    file: "memory/people/mentions-writer.ts",
    key: "each finished exchange's key and prompt",
    prompts: ["memory-mentions.v2"],
    rerun:
      "memory/people/exchange-reads.test.ts::every finished exchange is asked once, stored as given",
    stage: "exchange-reads",
  },
  {
    file: "memory/people/voice-naming.ts",
    key: "each part's unnamed turns key and prompt",
    prompts: ["memory-voice-naming.v5"],
    rerun:
      "memory/people/voice-naming.test.ts::a night with nothing new makes no call to lifelog's voices",
    stage: "voice-naming",
  },
  {
    file: "memory/day-records.ts",
    key: "each closed day's digest of the lines it rests on",
    prompts: ["memory-day-record.v2"],
    rerun:
      "memory/day-records.test.ts::day-records-given-records: the night's records serve while nothing they read changed",
    stage: "day-records",
  },
  {
    file: "memory/appointments/build-appointments.ts",
    key: "the read's `inputs` (`inputsOf(prompt, input)`)",
    prompts: ["memory-appointments.v3"],
    rerun: null,
    stage: "appointments",
  },
  {
    file: "personal/personas.ts",
    key: "each persona's `inputs` over its 3-year window, rebuilt only once a week old",
    prompts: ["memory-persona.v3"],
    rerun:
      "personal/personas.test.ts::a persona's window is 3 years ending at the newest day of all four lists, so the clock alone changes nothing",
    stage: "personas",
  },
  {
    file: "personal/histories.ts",
    key: "each (person, month)'s digest, the story's months through the last closed year",
    prompts: ["memory-history-month.v1", "memory-history-story.v2"],
    rerun: null,
    stage: "histories",
  },
  {
    file: "memory/intake/imports.ts",
    key: "each imported conversation's gist hash",
    prompts: ["import-keep.v1"],
    rerun:
      "memory/intake/imports.test.ts::a judgment line from before hashes stands for the first version",
    stage: "imports",
  },
  {
    file: "memory/units/message-files.ts",
    key: "each file's content hash: a known hash is copied, never described again",
    prompts: ["message-file-description.v3"],
    rerun:
      "memory/units/message-files.test.ts::triage: a known ref is not opened, a known hash is copied under its new ref",
    stage: "message-files",
  },
  {
    file: "memory/ledger/pick-icons.ts",
    key: "each text's pick by its text, the icons' lines and the prompt (`iconInputsOf`): a text is asked once",
    prompts: ["memory-icons.v1"],
    rerun:
      "memory/ledger/icon-picks.test.ts::a matter's text is asked once: picks and nones are stored and read back",
    stage: "icons",
  },
  {
    file: "memory/matters/rule-matches.ts",
    key: "once per instruction in words as it is recorded (`applyInstruction`): a code effect or a line already ended asks nothing",
    prompts: ["memory-rule-matches.v2"],
    rerun:
      "memory/matters/apply-instruction.test.ts::no model runs on save for a code effect, nor for a line already ended",
    stage: "rule-matches",
  },
];

/** Stages whose zero-call re-run has no test yet: only shrinks (a proof added means its name leaves). */
const UNPROVEN = ["appointments", "histories"];

const SERVER = join(LIFE_CODE_DIR, "apps/server/src");
const OUTSIDE = [
  "memory/matters/",
  "memory/observer/",
  "memory/owner-requests/",
];
const STARTS_A_RUN = /\bawait begin\(/;

/** The production files of memory/ and personal/ that start a model run, as `apps/server/src`-relative paths. */
const modelFilesOf = (files: { path: string; text: string }[]) =>
  files
    .filter(
      ({ path }) =>
        isInstructionsFile(path) ||
        isLearningFile(path) ||
        !OUTSIDE.some((o) => path.startsWith(o))
    )
    .filter(({ text }) => STARTS_A_RUN.test(text))
    .map(({ path }) => path);

/** A stage's re-run proof missing: its named test gone, or none outside `UNPROVEN`. */
function proofProblemsOf(s: Stage, read: (path: string) => string | null) {
  if (s.rerun === null) {
    return UNPROVEN.includes(s.stage) ? [] : [`${s.stage}: no re-run proof`];
  }
  const [file = "", title = ""] = s.rerun.split("::");
  return read(file)?.includes(`test("${title}`) === true
    ? []
    : [`${s.stage}: no test ${s.rerun}`];
}

/** What is wrong with the inventory: model files with no row, rows whose prompt is not in code or proof is missing. */
function problemsOf(
  stages: readonly Stage[],
  modelFiles: string[],
  read: (path: string) => string | null,
  code: string
) {
  const listed = new Set(stages.map((s) => s.file));
  return [
    ...modelFiles.filter((f) => !listed.has(f)).map((f) => `no row: ${f}`),
    ...stages.flatMap((s) => [
      ...s.prompts
        .filter(
          (p) =>
            read(join("..", "..", "..", "prompts", `${p}.md`)) === null ||
            !code.includes(`"${p}"`)
        )
        .map((p) => `${s.stage}: prompt ${p} not asked`),
      ...proofProblemsOf(s, read),
    ]),
  ];
}

const productionFiles = () =>
  repoFiles(
    LIFE_CODE_DIR,
    ["apps/server/src/memory", "apps/server/src/personal"],
    [".ts"]
  )
    .filter((p) => !p.endsWith(".test.ts"))
    .map((p) => ({
      path: p.slice("apps/server/src/".length),
      text: readFileSync(join(LIFE_CODE_DIR, p), "utf-8"),
    }));

const readServer = (path: string) => {
  try {
    return readFileSync(join(SERVER, path), "utf-8");
  } catch {
    return null;
  }
};

test("model-stage-reruns: every model stage is listed with its key, its prompt versions in code and a re-run proof", () => {
  const files = productionFiles();
  const code = files.map((f) => f.text).join("\n");
  expect(
    problemsOf(MODEL_STAGES, modelFilesOf(files), readServer, code)
  ).toEqual([]);
  // `UNPROVEN` only shrinks: a stage proved leaves it.
  expect(
    MODEL_STAGES.filter((s) => s.rerun === null).map((s) => s.stage)
  ).toEqual(UNPROVEN);
});

test("model-stage-reruns: a model stage with no row, a stale prompt or a missing proof fails", () => {
  const row: Stage = {
    file: "memory/a.ts",
    key: "k",
    prompts: ["memory-extract.v11"],
    rerun: "memory/a.test.ts::a-case",
    stage: "a",
  };
  const files: Record<string, string | undefined> = {
    "../../../prompts/memory-extract.v11.md": "x",
    "memory/a.test.ts": 'test("a-case: x", () => {});',
  };
  const read = (p: string) => files[p] ?? null;
  expect(
    problemsOf([row], ["memory/a.ts"], read, '"memory-extract.v11"')
  ).toEqual([]);
  expect(
    problemsOf(
      [row],
      ["memory/a.ts", "memory/b.ts"],
      read,
      '"memory-extract.v11"'
    )
  ).toEqual(["no row: memory/b.ts"]);
  expect(
    problemsOf([row], ["memory/a.ts"], read, '"memory-extract.v10"')
  ).toEqual(["a: prompt memory-extract.v11 not asked"]);
  expect(
    problemsOf(
      [{ ...row, rerun: "memory/a.test.ts::gone" }],
      [],
      read,
      '"memory-extract.v11"'
    )
  ).toEqual(["a: no test memory/a.test.ts::gone"]);
  expect(
    problemsOf([{ ...row, rerun: null }], [], read, '"memory-extract.v11"')
  ).toEqual(["a: no re-run proof"]);
  expect(
    modelFilesOf([
      { path: "memory/b.ts", text: 'const s = await begin("b", "main", {});' },
      { path: "memory/matters/c.ts", text: "await begin(" },
    ])
  ).toEqual(["memory/b.ts"]);
});
