// Only the optional OpenSpec reader writes HTML. Understand Anything owns both graphs.
import { execFile } from "node:child_process";
import { access, mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { dirname, relative, resolve } from "node:path";
import { stdout as output } from "node:process";
import { promisify } from "node:util";

const read = (path) => readFile(path, "utf8");
const exists = async (path) => {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
};
const { stdout } = await promisify(execFile)("git", ["rev-parse", "HEAD"]);
const gitCommitHash = stdout.trim();
const scenarioPattern =
  /^(?<label>.+)\n\n- \*\*WHEN\*\* .+\n- \*\*THEN\*\* (?<then>.+)$/u;
const data = [];
const files = new Set();
const ids = new Set();
const requireMap = (ok, where) => {
  if (!ok) {
    throw new Error(`Invalid product map: ${where}`);
  }
};
const routes = new Map();
const lines = (await read("openspec/paths.md"))
  .split("\n")
  .filter((line) => line.startsWith("- "));
for (const line of lines) {
  const [key, route] = line.slice(2).split(" · ");
  const steps = route?.split(" → ");
  requireMap(
    !routes.has(key) && steps?.length >= 2 && steps.every(Boolean),
    line
  );
  routes.set(key, steps);
}
const targets = new Map();
const links = (row, file) =>
  Array.from(row.matchAll(/\]\((?<url>[^)]+)\)/gu), ([, href]) => {
    const path = relative(".", resolve(dirname(file), href.split("#")[0]));
    requireMap(!path.startsWith(".."), `${file} → ${href}`);
    targets.set(path, `${file} → ${href}`);
    return path;
  });
const slugs = [
  "access",
  "capture",
  "memory",
  "decisions",
  "messaging",
  "commitments",
  "recovery",
];
const entries = await readdir("openspec/specs");
for (const entry of entries) {
  requireMap(slugs.includes(entry), entry);
}
const catalogs = await Promise.all(
  slugs.map(async (slug) => {
    const spec = `openspec/specs/${slug}/spec.md`;
    const side = spec.replace("spec.md", "evidence.md");
    const [specText, notesText] = await Promise.all([read(spec), read(side)]);
    return { slug, spec, side, specText, notesText };
  })
);
for (const { slug, spec, side, specText, notesText } of catalogs) {
  const [intro, ...requirements] = specText.split(/^### Requirement: /mu);
  const [, name] = intro.match(/^# (?<name>.+) Specification/mu);
  const notes = new Map();
  const rows = [];
  const blocks = notesText.split(/^## /mu).slice(1);
  for (const block of blocks) {
    const [id] = block.split("\n");
    requireMap(!notes.has(id), `${side} ${id}`);
    notes.set(id, block);
  }
  for (const block of requirements) {
    const [head, ...cases] = block.trim().split(/^#### Scenario: /mu);
    const [, id, title] = head.match(/^(?<id>LIFE-J\d{3}) (?<title>.+)/u) ?? [];
    const note = notes.get(id);
    requireMap(
      typeof note === "string" &&
        note.split("\n")[2] === title &&
        !ids.has(id) &&
        head.includes(`(evidence.md#${id.toLowerCase()})`),
      `${spec} ${head.split("\n")[0]}`
    );
    ids.add(id);
    notes.delete(id);
    const [requirement] = head.match(/^Life SHALL .+$/mu);
    const rule = requirement.replace(" SHALL ", " will ");
    const [, capability] = head.match(/^Capability: (?<capability>.+)/mu);
    const key = id.slice("LIFE-".length);
    const steps = routes.get(key);
    requireMap(steps, `${id} has no path`);
    routes.delete(key);
    const examples = cases.map((part) => {
      const match = part.trim().match(scenarioPattern);
      requireMap(match, `${id} scenario`);
      const { label, then } = match.groups;
      return [
        label.replace("Limit · ", ""),
        then,
        label.startsWith("Limit · "),
      ];
    });
    links(note, side);
    const sources = links(note.match(/^Evidence: .+$/mu)?.[0] ?? "", side);
    const tests = links(note.match(/^Related tests: .+$/mu)?.[0] ?? "", side);
    requireMap(sources.length, `${id} has no source`);
    const methods =
      note.match(/^iOS examples: (?<names>.+)$/mu)?.[1].match(/test\w+/gu) ??
      [];
    requireMap(cases.length, id);
    for (const path of [...sources, ...tests]) {
      files.add(path);
    }
    const history = note.match(/^Historical run: .+$/mu)?.[0];
    rows.push([
      Number(id.slice("LIFE-J".length)),
      capability,
      title,
      examples,
      rule,
      sources,
      tests,
      history
        ?.replace(/\[(?<label>[^\]]+)\]\([^)]+\)/u, "$1")
        .replaceAll("`", ""),
      `${side}#${id.toLowerCase()}`,
      steps,
      slug,
      methods,
    ]);
  }
  requireMap(
    notes.size === 0 && rows.length > 0,
    `${side} ${[...notes.keys()]}`
  );
  data.push([name, rows]);
}
requireMap(routes.size === 0, `unmatched paths ${[...routes.keys()]}`);
await Promise.all(
  [...targets].map(async ([path, location]) =>
    requireMap(await exists(path), location)
  )
);

const graphPath = ".ua/knowledge-graph.json";
const knowledge = (await exists(graphPath))
  ? JSON.parse(await read(graphPath))
  : { nodes: [], layers: [] };
const paths = new Map(knowledge.nodes.map((n) => [n.id, n.filePath]));
const layersByPath = new Map();
const componentData = [];
for (const { name, description, nodeIds } of knowledge.layers) {
  componentData.push([name, description, nodeIds.length]);
  for (const id of nodeIds) {
    const path = paths.get(id);
    if (files.has(path)) {
      layersByPath.set(path, name);
    }
  }
}
const missing = [...files].filter((path) => !layersByPath.has(path));
if (missing.length > 0) {
  for (const path of missing) {
    layersByPath.set(path, "Unmapped");
  }
  componentData.push([
    "Unmapped",
    "No layer found in the local analysis.",
    missing.length,
  ]);
}
const embed = (value) => JSON.stringify(value).replaceAll("<", "\\u003c");
const html = (await read("scripts/gen/product-map.html"))
  .replace('"PRODUCT_DATA"', () => embed(data))
  .replace('"LAYER_DATA"', () => embed(Object.fromEntries(layersByPath)))
  .replace('"COMPONENT_DATA"', () => embed(componentData))
  .replace('"GRAPH_REVISION"', () =>
    embed(knowledge.project?.gitCommitHash ?? "")
  )
  .replace('"REVISION"', () => embed(gitCommitHash));
await mkdir(".ua", { recursive: true });
await writeFile(".ua/product-map.html", html);
output.write(
  `${ids.size} journeys, ${files.size} linked files. Open .ua/product-map.html\n`
);
