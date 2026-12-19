// Run from Life's root. Only the self-contained preview is kept.
import { execFile } from "node:child_process";
import {
  cp,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { stderr, stdout } from "node:process";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";

import { sha256Hasher } from "../../../apps/server/src/core/hash.ts";
import { data, files, journeys } from "../product-journeys.mjs";
import { architecture } from "./architecture.mjs";
import behaviors from "./behaviors.json" with { type: "json" };
import catalog from "./catalog.json" with { type: "json" };
import domains from "./domains.json" with { type: "json" };
import matter from "./matter.json" with { type: "json" };
import promise from "./promise.json" with { type: "json" };
import repair from "./repair.json" with { type: "json" };

const localTextExtension = /\.(?:md|json|xml|yml)$/u;

const walks = [
  {
    id: "matter",
    title: matter.title,
    example: matter.example,
    steps: matter.steps,
  },
  ...repair.chapters.map((chapter) => ({
    ...chapter,
    revision: repair.revision,
  })),
];
const walkSteps = walks.flatMap((walk) => walk.steps);
const descriptions = { ...promise.files, ...matter.files, ...repair.files };
const read = (path) => readFile(path, "utf8");
const asset = (name) => read(new URL(name, import.meta.url));
const version = "0.11.0";
const candidates = [
  join(Bun.env.CODEX_HOME || join(homedir(), ".codex"), "plugins/cache/life"),
  join(
    Bun.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude"),
    "plugins/cache/floorplan"
  ),
].map((dir) => join(dir, "floorplan", version, "skills/floorplan"));

// Hash sorted relative paths, NUL and bytes. Both clients ship the same upstream skill.
const checksum = (await asset("floorplan.sha256")).trim();
const skillFile = async (dir, name) => {
  const path = join(dir, name);
  const stat = await lstat(path);
  if (stat.isSymbolicLink()) {
    throw new Error("Unexpected symlink in Floorplan skill");
  }
  return stat.isFile() ? await readFile(path) : undefined;
};
const isVerified = async (dir) => {
  const names = await readdir(dir, { recursive: true }).catch((error) => {
    if (error.code === "ENOENT") {
      return [];
    }
    throw error;
  });
  const hash = sha256Hasher();
  const bytes = await Promise.all(
    names.sort().map((name) => skillFile(dir, name))
  );
  for (const [i, content] of bytes.entries()) {
    if (content) {
      hash.update(`${names[i]}\0`).update(content);
    }
  }
  return hash.digest("hex") === checksum;
};
const verified = await Promise.all(candidates.map(isVerified));
const source = candidates.find((_, index) => verified[index]);
if (source === undefined) {
  throw new Error(
    `Install official Floorplan ${version} for Life. No verified copy found.`
  );
}
const unplaced = new Set(Object.keys(journeys));
const groups = catalog.areas.flatMap((area) => area.groups);
const ids = new Set(behaviors.map((item) => item.id));
for (const group of groups) {
  if (group.related?.some((id) => !ids.has(id))) {
    throw new Error(`Unknown related behavior in ${group.id}`);
  }
  for (const key of group.journeys) {
    if (!unplaced.delete(key)) {
      throw new Error(`Duplicate or unknown journey ${key}`);
    }
  }
}
const references = new Set(files);
if (ids.size !== behaviors.length) {
  throw new Error("Duplicate behavior ID");
}
for (const item of behaviors) {
  if (
    !(
      groups.some((group) => group.id === item.group) && item.sources.length > 0
    ) ||
    item.related.some((id) => !ids.has(id))
  ) {
    throw new Error(`Invalid product references for ${item.id}`);
  }
}
for (const step of [...promise.steps, ...walkSteps, ...behaviors]) {
  for (const key of step.journeys) {
    if (!journeys[key]) {
      throw new Error(`Unknown journey ${key}`);
    }
  }
  for (const path of [...step.sources, ...step.tests]) {
    references.add(path);
  }
}

// Keep the reviewed line numbers tied to their evidence snapshot, even as files move.
const domainIds = new Set(domains.map((domain) => domain.id));
if (domainIds.size !== domains.length) {
  throw new Error("Duplicate domain ID");
}
const reports = await Promise.all(
  domains.map((domain) => asset(`discovery/${domain.id}.json`))
);
for (const [index, domain] of domains.entries()) {
  const report = JSON.parse(reports[index]);
  if (
    report.id !== domain.id ||
    report.items.length === 0 ||
    domain.related.some((id) => !domainIds.has(id))
  ) {
    throw new Error(`Invalid domain ${domain.id}`);
  }
  const titles = new Set();
  for (const item of report.items) {
    if (
      !(item.title && item.answer) ||
      titles.has(item.title) ||
      item.sources.length === 0 ||
      item.behaviors.some((id) => !ids.has(id)) ||
      item.journeys.some((id) => !Object.hasOwn(journeys, id))
    ) {
      throw new Error(`Invalid domain entry ${domain.id} / ${item.title}`);
    }
    titles.add(item.title);
    for (const ref of [...item.sources, ...item.tests]) {
      const match = /^(?<path>.+):[1-9]\d*$/u.exec(ref);
      if (!match || ref.startsWith("/") || ref.split("/").includes("..")) {
        throw new Error(`Missing source location for ${ref}`);
      }
      references.add(match.groups.path);
    }
  }
  Object.assign(domain, report);
}

const flowIds = new Set(["promise"]);
for (const walk of walks) {
  if (
    !walk.id ||
    flowIds.has(walk.id) ||
    !walk.title ||
    walk.steps.length < 2
  ) {
    throw new Error(`Invalid walkthrough: ${walk.id}`);
  }
  flowIds.add(walk.id);
}
for (const chapter of repair.chapters) {
  if (
    !(
      domainIds.has(chapter.domain) &&
      chapter.tab &&
      chapter.example &&
      chapter.intro
    ) ||
    chapter.steps.some(
      (step) =>
        !(
          groups.some((group) => group.id === step.node) &&
          step.proposal &&
          step.unknown &&
          step.cases.length > 0 &&
          step.behaviors.length > 0
        )
    )
  ) {
    throw new Error(`Incomplete repair chapter: ${chapter.id}`);
  }
}

// A title must lead back to exactly one case, even if the domain inventories move.
const caseTitles = domains.flatMap((domain) =>
  domain.items.map((item) => item.title)
);
for (const step of walkSteps) {
  if (
    !(
      step.title &&
      step.note &&
      step.outcome &&
      step.quote &&
      step.branch?.title &&
      step.branch.note &&
      step.branch.outcome &&
      step.proof &&
      step.sources.length > 0 &&
      step.tests.length > 0 &&
      catalog.areas.some((area) => area.title === step.area)
    ) ||
    step.behaviors.some((id) => !ids.has(id)) ||
    step.cases.some(
      (title) => caseTitles.filter((entry) => entry === title).length !== 1
    ) ||
    step.sources.some((path) => !descriptions[path]?.description)
  ) {
    throw new Error(`Invalid walkthrough step: ${step.title}`);
  }
}

await mkdir(".journeys", { recursive: true });
const stage = await mkdtemp(".journeys/product-");
const output = join(stage, "map");
const skill = join(stage, "skill");
const run = async (command, ...args) => {
  const { stdout: result } = await promisify(execFile)("node", [
    join(skill, "scripts", `${command}.mjs`),
    ".",
    "--unattended",
    "--json",
    ...args,
  ]);
  const parsed = JSON.parse(result);
  if (!parsed.ok) {
    throw new Error(parsed.report || command);
  }
  const warnings = parsed.warnings ?? [];
  for (const warning of warnings) {
    stderr.write(`${warning}\n`);
  }
};
try {
  await cp(source, skill, { recursive: true });
  if (!(await isVerified(skill))) {
    throw new Error("Floorplan changed during staging");
  }
  const { scriptJson } = await import(
    pathToFileURL(join(skill, "assets/page-safety.mjs"))
  );
  const ui = await asset("view.js");
  const walkUi = await asset("view-walk.js");
  // The graph omits some documentation and configuration. Only link real text files in this checkout.
  const localText = [...references].filter((path) =>
    localTextExtension.test(path)
  );
  await Promise.all(
    localText.map(async (path) => {
      if (
        path.startsWith("/") ||
        path.split("/").includes("..") ||
        !(await lstat(path)).isFile()
      ) {
        throw new Error(`Invalid local document: ${path}`);
      }
    })
  );
  const payload = scriptJson({
    localText,
    walks,
    ...catalog,
    domains,
    behaviors,
    journeys,
    unplaced: [...unplaced],
    promise,
  });
  const code = ui.replace('"LIFE_PRODUCT_DATA"', () => payload);
  if (code === ui) {
    throw new Error("Missing product view data slot");
  }
  await writeFile(join(skill, "assets/ui/01-life.js"), `${walkUi}\n${code}`);
  await run("scan", "--out", join(output, ".cache/scan.json"));
  await writeFile(
    join(output, "architecture.json"),
    JSON.stringify(architecture(catalog.areas, promise.steps, walks))
  );
  await mkdir(join(output, "descriptions"));
  await writeFile(
    join(output, "descriptions/walkthroughs.json"),
    JSON.stringify({ files: descriptions })
  );
  await run("build", "--out", output);
  const graph = JSON.parse(await read(join(output, "graph.json")));
  const paths = new Set(graph.files.map((file) => file.p));
  for (const step of walkSteps) {
    for (const path of [...step.sources, ...step.tests]) {
      if (!paths.has(path)) {
        throw new Error(`Missing walkthrough file: ${path}`);
      }
    }
  }
  const outside = [...references.difference(paths)];
  const missing = outside.filter((path) => !localText.includes(path));
  const index = join(output, "index.html");
  if (
    !(await read(index)).includes("life-product") ||
    graph.schema !== "floorplan/graph@1"
  ) {
    throw new Error("Incompatible viewer");
  }
  const target = ".journeys/life-floorplan.html";
  await rename(index, target);
  stdout.write(
    `${target} · ${paths.size} files · ${behaviors.length} behaviors · ${Object.keys(journeys).length} journeys · ${references.size - outside.length} linked graph files · ${outside.length - missing.length} local documents · ${data.length} OpenSpec domains · ${domains.length} product domains · ${domains.flatMap((d) => d.items).length} cases\n`
  );
  if (missing.length > 0 || unplaced.size > 0) {
    stderr.write(
      `Unmapped files: ${missing.join(", ")}. Unplaced journeys: ${[...unplaced].join(", ")}\n`
    );
  }
} finally {
  await rm(stage, { recursive: true, force: true });
}
