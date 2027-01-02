import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { repoFiles } from "@life/server/src/core/git";
import { LIFE_CODE_DIR } from "@life/server/src/core/paths";
import { PROCESSING_STEPS } from "@life/server/src/host/night/processing-steps";
import { partsIn } from "@life/server/src/models/prompt-parts";

import { readPromptVersions, SUITES } from "../evals/prompt-versions";
import type { Entry, Subgroup } from "./prompt-catalog";
import { CATALOG, FRAMES, GROUPS } from "./prompt-catalog";

export const PROMPTS_DOC = "docs/prompts.md";

/** A prompt file's name and version. */
const FILE = /^(.+?)\.v(\d+)\.md$/;

/** A prompt's name as code writes it: a versioned name in quotes. */
const CALL = /["'`]([a-z][a-z0-9]*(?:-[a-z0-9]+)+)\.v(\d+)["'`]/g;

const PARAM = /\{\{(\w+)\}\}/g;

const BACKTICKS = /`+/g;

/** A comment line, whose prompt names may be history (a retired prompt's), never a call. */
const COMMENT = /^\s*(\/\/|\/\*|\*)/;

const MD = /\.md$/;

const TRAILING_LINES = /\n+$/;

interface PromptFile {
  file: string;
  name: string;
  version: number;
}

export const readPromptFiles = (): PromptFile[] =>
  readdirSync(join(LIFE_CODE_DIR, "prompts")).flatMap((file) => {
    const m = FILE.exec(file);
    return m?.[1] !== undefined
      ? [{ file, name: m[1], version: Number(m[2]) }]
      : [];
  });

/** Production prompt references exclude historical test fixtures. */
export const isPromptCodeFile = (file: string) =>
  !(
    file.endsWith(".test.ts") ||
    file.includes("/node_modules/") ||
    file.includes("/test-data/")
  );

/** Life’s code: apps/, with tests, fixtures and dependencies left out. */
const readCodeFiles = () =>
  repoFiles(LIFE_CODE_DIR, ["apps"], [".ts"]).filter(isPromptCodeFile);

interface Call {
  /** What its line binds the name to, used elsewhere: an exported constant, or a map's key (`READS`'s read). */
  bound?: string;
  file: string;
  line: number;
  name: string;
  version: number;
}

/** An exported constant bound to a prompt's name, or a map's key whose `prompt` it is. */
const BINDS =
  /export const (\w+) = ["'`][a-z][\w-]*\.v\d+|(\w+): \{ prompt: ["'`][a-z][\w-]*\.v\d+/;

/**
 * Every prompt name Life's code writes (`apps/`, tests and comments left out), where it writes it: a reference
 * inventory, not a trace of calls. A catalog entry whose file is gone fails on its own.
 */
export const readPromptCalls = (): Call[] =>
  readCodeFiles().flatMap((file) =>
    readFileSync(join(LIFE_CODE_DIR, file), "utf8")
      .split("\n")
      .flatMap((text, i) =>
        [...(COMMENT.test(text) ? [] : text.matchAll(CALL))].map((m) => {
          const bound = BINDS.exec(text);
          return {
            ...(bound ? { bound: bound[1] ?? bound[2] } : {}),
            file,
            line: i + 1,
            name: m[1] ?? "",
            version: Number(m[2]),
          };
        })
      )
  );

/** What the catalog's backticked names are checked against: the code's words, the night's steps, the files there are. */
interface CodeNames {
  hasFile: (path: string) => boolean;
  nightSteps: Set<string>;
  /** A Shown line's names, by prompt: the words of the code building its calls, and its parts. */
  shownWords: Map<string, Set<string>>;
  words: Set<string>;
}

/** A night step as `host/night/nightly.ts` names it: `steps.at = "…"` or `steps.step("…", …)`. */
const NIGHT_STEP = /steps\.(?:at = |step\()"([^"]+)"/g;

const CODE_WORD = /[A-Za-z_][\w-]*/g;

const BACKTICKED = /`([^`]+)`/g;

const PATH = /^[\w./-]+\.(?:md|ts)$/;

const IDENTIFIER = /^[A-Za-z_][\w.]*$/;

const COMMAND_WORD = /^[a-z][\w-]*$/;

const NIGHT_STEP_NAMED = /Night step `([^`]+)`/g;

/** A constant's name, as code writes one; a read's key is lower case. */
const CONSTANT = /^[A-Z]/;

/**
 * The words of the code that may build a prompt's calls, by prompt: the files naming it, and those using what binds it
 * there (its exported constant; its read's key, `READS.<key>` or a constant set to `"<key>"`), with its parts' names.
 */
const readShownWords = (
  code: Map<string, string>,
  calls: Call[],
  files: PromptFile[]
) => {
  // A bound name is a word (`BINDS`): no escaping.
  const uses = (bound: string, text: string) =>
    new RegExp(`\\b${bound}\\b`).test(text);
  const keyUses = (key: string) => {
    const aliases = [...code.values()].flatMap((text) =>
      [
        ...text.matchAll(new RegExp(`(\\w+) = ["'\`]${key}["'\`]`, "g")),
      ].flatMap((m) => (m[1] === undefined ? [] : [m[1]]))
    );
    return (text: string) =>
      new RegExp(`\\bREADS\\.${key}\\b`).test(text) ||
      aliases.some((a) => uses(a, text));
  };
  return new Map(
    [...new Set(calls.map((c) => c.name))].map((name) => {
      const own = calls.filter((c) => c.name === name);
      const isUsing = own.flatMap((c) => {
        const { bound } = c;
        if (bound === undefined || bound === "") {
          return [];
        }
        return CONSTANT.test(bound)
          ? [(text: string) => uses(bound, text)]
          : [keyUses(bound)];
      });
      const shown = [...code].filter(
        ([file, text]) =>
          own.some((c) => c.file === file) || isUsing.some((u) => u(text))
      );
      const [latest] = files
        .filter((f) => f.name === name)
        .toSorted((a, b) => b.version - a.version);
      return [
        name,
        new Set([
          ...shown.flatMap(([, text]) => text.match(CODE_WORD) ?? []),
          ...(latest
            ? partsIn(
                readFileSync(
                  join(LIFE_CODE_DIR, "prompts", latest.file),
                  "utf8"
                )
              )
            : []),
        ]),
      ];
    })
  );
};

/** The code's names: every word of `apps/` (tests left out), the night's steps, and where a path in the catalog may live. */
export const readCodeNames = (): CodeNames => {
  const code = new Map(
    readCodeFiles().map((f) => [
      f,
      readFileSync(join(LIFE_CODE_DIR, f), "utf8"),
    ])
  );
  const nightly = readFileSync(
    join(LIFE_CODE_DIR, "apps/server/src/host/night/nightly.ts"),
    "utf8"
  );
  return {
    hasFile: (path) =>
      ["", "apps/server/src", "prompts", "scripts"].some((dir) =>
        existsSync(join(LIFE_CODE_DIR, dir, path))
      ),
    nightSteps: new Set([
      ...[...nightly.matchAll(NIGHT_STEP)].flatMap((m) =>
        m[1] === undefined ? [] : [m[1]]
      ),
      ...PROCESSING_STEPS.filter((s) => s.inNight === true).map(
        (s) => s.nightName ?? s.name
      ),
    ]),
    shownWords: readShownWords(code, readPromptCalls(), readPromptFiles()),
    words: new Set(
      [...code.values()].flatMap((text) => text.match(CODE_WORD) ?? [])
    ),
  };
};

/** Whether one backticked name is still in the code: a file that exists, a word the code writes, a night step, or a
 * `life …` command whose words the code writes. Anything else (`{{owner}}`, `<context>`) names no code. */
const isNameInCode = (name: string, code: CodeNames) => {
  if (code.nightSteps.has(name)) {
    return true;
  }
  if (PATH.test(name)) {
    return code.hasFile(name);
  }
  if (name.startsWith("life ")) {
    return name
      .split(" ")
      .slice(1)
      .filter((w) => COMMAND_WORD.test(w))
      .every((w) => code.words.has(w));
  }
  if (IDENTIFIER.test(name)) {
    return name.split(".").every((w) => code.words.has(w));
  }
  return !name.includes(" ");
};

/** The backticked names of `text` that `isIn` refuses, one line each. */
const missingNamesOf = (
  name: string,
  text: string,
  isIn: (n: string) => boolean
) =>
  [...text.matchAll(BACKTICKED)]
    .flatMap((m) => (m[1] === undefined ? [] : [m[1]]))
    .filter((n) => !isIn(n))
    .map((n) => `${name}: names \`${n}\`, which the code doesn't have`);

/**
 * Each backticked name of the catalog's hand-written text (an entry's `when` and `input`, a frame's lines) that the
 * code no longer has, and each "Night step `x`" that names no step of the night: one line each. An input key, part or
 * fill (a Shown line's word) is looked for in its own prompt's callers alone (`shownWords`).
 */
export const catalogNameProblemsOf = (
  catalog: Record<string, Pick<Entry, "input" | "when">>,
  code: CodeNames
) => {
  const inCode = (n: string) => isNameInCode(n, code);
  return [
    ...Object.entries(FRAMES).flatMap(([key, f]) =>
      missingNamesOf(
        `${key} frame`,
        [f.title, f.before, f.after].join(" "),
        inCode
      )
    ),
    ...Object.entries(catalog).flatMap(([name, e]) => {
      const shown = code.shownWords.get(name) ?? new Set<string>();
      return [
        ...missingNamesOf(name, e.when, inCode),
        ...missingNamesOf(name, e.input ?? "", (n) =>
          IDENTIFIER.test(n)
            ? n.split(".").every((w) => shown.has(w))
            : inCode(n)
        ),
        ...[...`${e.when} ${e.input}`.matchAll(NIGHT_STEP_NAMED)]
          .flatMap((m) => (m[1] === undefined ? [] : [m[1]]))
          .filter((n) => !code.nightSteps.has(n))
          .map(
            (n) => `${name}: night step \`${n}\` is not a step of the night`
          ),
      ];
    }),
  ];
};

/** What is wrong between the catalog, prompts/ and the code, one line each; empty when they agree. */
export const catalogProblemsOf = (files: PromptFile[], calls: Call[]) => {
  const names = new Set(files.map((f) => f.name));
  const fileNames = new Set(files.map((f) => f.file.replace(MD, "")));
  const latest = (name: string) =>
    Math.max(...files.filter((f) => f.name === name).map((f) => f.version));
  return [
    ...[...names]
      .filter((n) => !CATALOG[n])
      .map(
        (n) => `prompts/${n}: no catalog entry in scripts/gen/prompts-doc.ts`
      ),
    ...Object.keys(CATALOG)
      .filter((n) => !names.has(n))
      .map((n) => `${n}: in the catalog, no file in prompts/`),
    ...calls
      .filter((c) => !fileNames.has(`${c.name}.v${c.version}`))
      .map(
        (c) =>
          `${c.file}:${c.line} names ${c.name} v${c.version}: no such file in prompts/`
      ),
    ...[...names]
      .filter(
        (n) => !calls.some((c) => c.name === n && c.version === latest(n))
      )
      .map((n) => `${n} v${latest(n)}: no code names the latest version`),
  ];
};

const cell = (s: string) => s.replaceAll("|", "\\|").replaceAll("\n", " ");

/** docs/prompts.md as the catalog, prompts/ and the code make it. */
export const promptsDoc = (
  files = readPromptFiles(),
  calls = readPromptCalls(),
  versions = readPromptVersions()
) => {
  const prompts = Object.entries(CATALOG)
    .map(([name, entry]) => {
      const own = files
        .filter((f) => f.name === name)
        .toSorted((a, b) => b.version - a.version);
      const [latest] = own;
      if (!latest) {
        throw new Error(`No prompt file found for ${name}`);
      }
      const text = readFileSync(
        join(LIFE_CODE_DIR, "prompts", latest.file),
        "utf8"
      ).trim();
      const frame = entry.frame ?? "ask";
      const recorded = versions[latest.file];
      const params = [
        ...new Set([
          ...(FRAMES[frame].hasOwnerRule ? ["owner"] : []),
          ...[...text.matchAll(PARAM)].flatMap((m) =>
            m[1] === undefined ? [] : [m[1]]
          ),
        ]),
      ].toSorted();
      return {
        ...entry,
        calledFrom: [
          ...new Set(
            calls
              .filter((c) => c.name === name && c.version === latest.version)
              .map((c) => c.file)
          ),
        ].toSorted(),
        frame,
        latest,
        name,
        older: own.slice(1),
        params,
        parts: partsIn(text),
        recorded,
        suite: SUITES[name],
        text,
      };
    })
    .toSorted((a, b) => a.name.localeCompare(b.name));
  const inSubgroup = (s: Subgroup) => prompts.filter((p) => p.subgroup === s);
  const link = (file: string) => `[${file}](../${file})`;
  const fence = "`".repeat(
    Math.max(
      3,
      ...prompts.map(
        (p) =>
          Math.max(
            0,
            ...[...p.text.matchAll(BACKTICKS)].map((m) => m[0].length)
          ) + 1
      )
    )
  );
  const detail = (p: (typeof prompts)[number]) => [
    `#### ${p.name}`,
    "",
    "| | |",
    "|---|---|",
    `| File | ${link(`prompts/${p.latest.file}`)}, v${p.latest.version}${p.older.length ? ` (older on disk: ${p.older.map((o) => `v${o.version}`).join(", ")})` : ""} |`,
    `| Used when | ${cell(p.when)} |`,
    `| Re-checked | ${cell(p.recorded?.rechecked ?? "not recorded")}${p.suite !== undefined && p.suite !== "" ? ` (cases: ${link(p.suite)})` : ""} |`,
    `| Called from | ${p.calledFrom.map((f) => link(f)).join(", ")} |`,
    `| Frame | [${FRAMES[p.frame].title.split(" (")[0]}](#${p.frame}-frame) |`,
    ...(p.input !== undefined && p.input !== ""
      ? [`| Shown | ${cell(p.input)} |`]
      : []),
    `| Parts | ${p.parts.length ? p.parts.map((x) => `\`${x}\``).join(", ") : "none"} |`,
    `| Params | ${p.params.length ? p.params.map((x) => `\`{{${x}}}\``).join(", ") : "none"} |`,
    "",
    "<details><summary>Full text</summary>",
    "",
    `${fence}md`,
    p.text,
    fence,
    "",
    "</details>",
    "",
  ];
  return [
    "# Prompts",
    "",
    "Reference: every prompt Life sends a model or an agent, by group, with when it runs and what a call puts around it.",
    "Generated by `bun scripts/gen/prompts-doc.ts` from its catalog, `prompts/` and the code; `bun run check` fails when",
    "this page is stale, a prompt has no catalog entry, the code names a prompt with no file, no code names a prompt's latest version,",
    "or the catalog's text names a file, function, setting, night step or command the code no longer has (a Shown line's",
    "input key, part or fill: one its own prompt's callers no longer write).",
    "",
    "## How a prompt reaches the model",
    "",
    "Each prompt is sent inside one of these frames; its entry below names which, and what its call shows.",
    "",
    "| Frame | Before the text | After the text |",
    "|---|---|---|",
    ...Object.entries(FRAMES).map(
      ([key, f]) =>
        `| <a id="${key}-frame"></a>${cell(f.title)} | ${cell(f.before)} | ${cell(f.after)} |`
    ),
    "",
    "## Contents",
    "",
    "| Group | Prompts |",
    "|---|---|",
    ...GROUPS.flatMap(({ group, subgroups }) =>
      subgroups.map(
        (s) =>
          `| ${group} · ${s} | ${inSubgroup(s)
            .map((p) => `[${p.name}](#${p.name})`)
            .join(", ")} |`
      )
    ),
    "",
    ...GROUPS.flatMap(({ group, subgroups }) => [
      `## ${group}`,
      "",
      ...subgroups.flatMap((s) => [
        `### ${s}`,
        "",
        "| Prompt | Version | Used when |",
        "|---|---|---|",
        ...inSubgroup(s).map(
          (p) =>
            `| [${p.name}](#${p.name}) | v${p.latest.version} | ${cell(p.when)} |`
        ),
        "",
        ...inSubgroup(s).flatMap(detail),
      ]),
    ]),
  ]
    .join("\n")
    .replace(TRAILING_LINES, "\n");
};

if (import.meta.main) {
  await Bun.write(join(LIFE_CODE_DIR, PROMPTS_DOC), promptsDoc());
}
