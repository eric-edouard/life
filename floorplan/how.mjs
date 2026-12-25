// The "How it works" map: one JSON file per mechanism in how/, turned into a Floorplan architecture.
import fs from "node:fs";
import path from "node:path";

const folder = path.join(import.meta.dirname, "how");
const root = path.dirname(import.meta.dirname);
const promptDir = path.join(root, "prompts");
const promptFiles = fs.existsSync(promptDir) ? fs.readdirSync(promptDir) : [];

/** Resolves an unversioned prompt ref like "prompts/main-session.md" to the highest-versioned file in prompts/. */
export const resolveCodePath = (file) => {
  const match = /^prompts\/([a-z0-9-]+)\.md$/u.exec(file);
  if (!match || fs.existsSync(path.join(root, file))) return file;
  const prefix = `${match[1]}.v`;
  const best = promptFiles
    .map((name) => (name.startsWith(prefix) && name.endsWith(".md") ? Number(name.slice(prefix.length, -3)) : NaN))
    .filter(Number.isInteger)
    .sort((a, b) => b - a)[0];
  return best === undefined ? file : `prompts/${match[1]}.v${best}.md`;
};

/** The main path of a page: the steps of its example, without the ones only some cases need (`aside`). */
export const mainPathOf = (page) => page.numbers === false ? [] : page.walk.map(({ step }) => step).filter((step) => !page.aside?.includes(step));

/** The front page, in order: each group is a column of pages. */
export const GROUPS = JSON.parse(fs.readFileSync(path.join(folder, "groups.json"), "utf8"));

/** Where a step runs. Floorplan colours a box by its kind, so each place takes one kind. */
export const PLACES = {
  owner: { kind: "feature", label: "The owner" },
  pendant: { kind: "library", label: "Pendant" },
  phone: { kind: "ui", label: "Phone" },
  computer: { kind: "service", label: "Computer" },
  voice: { kind: "worker", label: "Voice server" },
  stored: { kind: "data", label: "Stored on the computer" },
  outside: { kind: "external", label: "Outside service" },
  github: { kind: "infra", label: "GitHub" },
};

const PLANNED = GROUPS.flatMap((group) => group.pages);
const tooLong = (text, max) => (typeof text === "string" && text.trim() ? text.length > max : true);

/** What is wrong with one mechanism, as sentences. */
export const problemsOf = (page, boxes = {}) => {
  const steps = new Map((page.steps ?? []).map((step) => [step.id, step]));
  const joined = new Set((page.lines ?? []).flatMap((line) => [line.from, line.to]));
  const out = [];
  const say = (bad, text) => bad && out.push(`${page.id}: ${text}`);
  say(!/^[a-z][a-z0-9-]*$/u.test(page.id ?? ""), "needs an id of lowercase letters and dashes");
  say(!PLANNED.includes(page.id), "is not listed in how/groups.json");
  say(tooLong(page.label, 40), "label is missing or over 40 characters");
  say(tooLong(page.summary, 140), "summary is missing or over 140 characters");
  say(!page.details, "details are missing");
  say(steps.size !== (page.steps ?? []).length, "two steps share an id");
  for (const step of steps.values()) {
    say(!/^[a-z][a-z0-9-]*$/u.test(step.id), `step id "${step.id}" is not lowercase letters and dashes`);
    say(!PLACES[step.runs], `step "${step.id}" runs in an unknown place "${step.runs}"`);
    say(tooLong(step.label, 34), `step "${step.id}" label is missing or over 34 characters`);
    say(tooLong(step.summary, 140), `step "${step.id}" summary is missing or over 140 characters (${step.summary?.length})`);
    say(!step.details, `step "${step.id}" has no details`);
    say(!joined.has(step.id), `step "${step.id}" has no line`);
    say(step.see && !(boxes.how?.has(step.see) ?? PLANNED.includes(step.see)), `step "${step.id}" points at a page that does not exist: ${step.see}`);
    for (const file of step.code ?? []) say(!fs.existsSync(path.join(root, resolveCodePath(file))), `step "${step.id}" names a file that does not exist: ${file}`);
  }
  for (const line of page.lines ?? []) {
    for (const end of [line.from, line.to]) say(!steps.has(end), `a line names an unknown step "${end}"`);
    say(tooLong(line.label, 28), `line ${line.from} to ${line.to}: label is missing or over 28 characters`);
  }
  say((page.walk ?? []).length < 2, "the walkthrough needs at least two entries");
  for (const { step } of page.walk ?? []) say(!steps.has(step), `the walkthrough names an unknown step "${step}"`);
  for (const map of ["product", "technical"])
    for (const id of page[map] ?? []) say(boxes[map] && !boxes[map].has(id), `no ${map} box "${id}"`);
  return out;
};

export const readPages = () =>
  PLANNED.map((id) => path.join(folder, `${id}.json`))
    .filter((file) => fs.existsSync(file))
    .map((file) => JSON.parse(fs.readFileSync(file, "utf8")));

/** Floorplan's architecture.json for this map. It holds no files: the steps link to the Technical map instead. */
export const architectureOf = (pages) => ({
  $schema: "floorplan/architecture@1",
  audience: "everyone",
  project: {
    name: "Life",
    summary: "How the complex parts of Life work, step by step. Each page is one mechanism. Inside a page, the colour of a box shows where that step runs.",
  },
  nodes: pages.flatMap((page) => [
    { id: page.id, label: page.label, kind: "feature", summary: page.summary, details: page.details },
    ...page.steps.map((step) => ({
      id: `${page.id}.${step.id}`, parent: page.id, label: step.label, kind: PLACES[step.runs].kind, summary: step.summary, details: step.details,
    })),
  ]),
  edges: pages.flatMap((page) =>
    page.lines.map((line) => ({ from: `${page.id}.${line.from}`, to: `${page.id}.${line.to}`, kind: "call", label: line.label }))
  ),
  flows: pages.map((page) => ({
    id: page.id, title: page.label, description: page.summary, steps: page.walk.map(({ step, note }) => ({ node: `${page.id}.${step}`, note })),
  })),
  tour: [],
});
