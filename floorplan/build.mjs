#!/usr/bin/env node
// Builds Life's two maps, Product and Technical, from the sources in this folder, then joins them.
// Run it from the repo root: node floorplan/build.mjs. It needs Node 20.11 and the Floorplan plugin.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const here = import.meta.dirname;
const root = path.dirname(here);
const site = path.join(here, "site");
const read = (file) => fs.readFileSync(file, "utf8");
const json = (file) => JSON.parse(read(file));

const findSkill = () => {
  if (process.env.FLOORPLAN_SKILL) return process.env.FLOORPLAN_SKILL;
  const versions = path.join(os.homedir(), ".claude/plugins/cache/floorplan/floorplan");
  const newest = fs.existsSync(versions)
    ? fs.readdirSync(versions).sort((a, b) => a.localeCompare(b, "en", { numeric: true })).at(-1)
    : undefined;
  if (!newest) throw new Error("Install the Floorplan plugin, or set FLOORPLAN_SKILL to its skills/floorplan folder.");
  return path.join(versions, newest, "skills/floorplan");
};
const skill = findSkill();
const env = { ...process.env, FLOORPLAN_UNATTENDED: "1" };
const run = (...args) => execFileSync("node", args, { cwd: root, env, encoding: "utf8", maxBuffer: 1 << 28 });
const script = (name, ...args) => run(path.join(skill, "scripts", `${name}.mjs`), ".", ...args);

const MAPS = [
  { id: "product", label: "Product", dir: path.join(here, "product") },
  { id: "technical", label: "Technical", dir: here },
];
const links = json(path.join(here, "links.json"));
const { withPolicy, scriptJson, scriptCode } = await import(pathToFileURL(path.join(skill, "assets/page-safety.mjs")));

fs.mkdirSync(site, { recursive: true });
const scan = path.join(here, ".cache/scan.json");
script("scan", "--out", scan);
const graphs = {};
for (const map of MAPS) {
  fs.mkdirSync(path.join(map.dir, ".cache"), { recursive: true });
  if (map.dir !== here) {
    fs.rmSync(path.join(map.dir, "descriptions"), { recursive: true, force: true });
    if (fs.existsSync(path.join(here, "descriptions")))
      fs.cpSync(path.join(here, "descriptions"), path.join(map.dir, "descriptions"), { recursive: true });
  }
  const build = (facts) => {
    const result = JSON.parse(script("build", "--out", map.dir, "--scan", facts, "--json"));
    graphs[map.id] = result.ok ? json(path.join(map.dir, "graph.json")) : undefined;
    return result;
  };
  let result = build(scan);
  if (result.ok) {
    // The first build shows which box owns each file. The second one keeps only what this map is about:
    // the product map shows written connections and files that a capability owns; the technical map leaves out
    // what tests and tools import, so they never stand in front of the product.
    const owner = new Map(graphs[map.id].files.map((file) => [file.p, file.n]));
    const facts = json(scan);
    if (map.id === "product") {
      facts.files = facts.files.filter((file) => owner.has(file.path) && owner.get(file.path) !== "unassigned");
      for (const list of ["edges", "extEdges", "externals", "routes", "http", "hosts"]) facts[list] = [];
    } else {
      const isTooling = (file) => owner.get(file)?.split(".")[0] === "development";
      facts.edges = facts.edges.filter((edge) => !isTooling(edge.from));
      facts.http = facts.http.filter((call) => !isTooling(call.from));
    }
    const kept = path.join(map.dir, ".cache/kept.json");
    fs.writeFileSync(kept, JSON.stringify(facts));
    result = build(kept);
  }
  console.log(`${map.label}: ${result.ok ? "built" : "FAILED"}`);
  for (const line of [...(result.errors ?? []), ...(result.warnings ?? [])].filter((text) => map.id === "technical" || !/^\d+ described/u.test(text))) console.log(`  - ${line}`);
  if (!result.ok) process.exit(1);
}

// A link joins one box on the product map to one box on the technical map. The first link of a box is its main one.
// null marks supporting code that no single product capability owns.
const nodes = Object.fromEntries(MAPS.map(({ id }) => [id, new Map(graphs[id].nodes.map((n) => [n.id, n]))]));
const files = Object.fromEntries(MAPS.map(({ id }) => [id, new Set(graphs[id].files.map((f) => f.p))]));
const missing = links.flatMap(([p, t]) => [
  ...(p === null || nodes.product.has(p) ? [] : [`links.json: no product box "${p}"`]),
  ...(nodes.technical.has(t) ? [] : [`links.json: no technical box "${t}"`]),
]);
for (const [index, id] of [[0, "product"], [1, "technical"]])
  for (const node of nodes[id].values())
    if (node.kind !== "external" && node.kind !== "test" && !["development"].includes(node.id.split(".")[0]) && !links.some((l) => l[index] === node.id))
      missing.push(`links.json: ${id} box "${node.id}" has no link`);
for (const line of missing) console.log(`  - ${line}`);

const ui = read(path.join(here, "switch.js"));
for (const [index, map] of MAPS.entries()) {
  const other = MAPS[1 - index];
  const to = {};
  for (const link of links) {
    const target = nodes[other.id].get(link[1 - index]);
    if (target) (to[link[index]] ??= []).push({ id: target.id, label: target.label });
  }
  const page = path.join(site, `${map.id}.html`);
  run(path.join(map.dir, "serve.mjs"), "--export", page);
  const shared = [...files[map.id]].filter((p) => files[other.id].has(p));
  const data = { here: map.id, other: other.id, otherLabel: other.label, label: map.label, to, shared };
  // The viewer's own group headings, in the words of NAMING.md.
  const headings = [
    ["label: 'Apps people use', hint: 'what users and staff open'", "label: 'Apps', hint: ''"],
    ["label: 'Behind the scenes', hint: 'servers, background work, shared code'", `label: '${map.id === "product" ? "Capabilities" : "Programs"}', hint: ''`],
    ["label: 'Outside services', hint: 'other companies your app relies on'", "label: 'Outside services', hint: ''"],
    // Floorplan's own explanations of common words describe web apps ("request", "model"). They are wrong here.
    ["(() => {\n  const SC = window.Floorplan;\n  if (!SC) return;\n\n  // [display name", "(() => {\n  return;\n  const SC = window.Floorplan;\n  // [display name"],
    ["label: 'Developer tools', hint: 'scripts, tests, deployment'", "label: 'Development', hint: ''"],
  ];
  const html = headings
    .reduce((text, [from, to]) => {
      if (!text.includes(from)) throw new Error(`Floorplan changed its viewer. Update this text in build.mjs: ${from}`);
      return text.replace(from, to);
    }, read(page))
    .replace(/<title>[^<]*<\/title>/u, `<title>Life: ${map.label} map</title>`)
    .replace(/<\/body>(?![\s\S]*<\/body>)/u, () => `<script>window.LIFE_MAP_LINKS = ${scriptJson(data)};</script>\n<script>${scriptCode(ui)}</script>\n</body>`);
  fs.writeFileSync(page, withPolicy(html, "export"));
}
fs.writeFileSync(
  path.join(site, "index.html"),
  `<!doctype html><meta charset="utf-8"><title>Life: maps</title><meta http-equiv="refresh" content="0; url=product.html"><a href="product.html">Open the map</a>\n`
);
fs.writeFileSync(path.join(site, ".nojekyll"), "");
// Floorplan ignores its whole folder. Here only what it generates stays out of Git.
fs.rmSync(path.join(here, "product/.gitignore"), { force: true });
fs.writeFileSync(
  path.join(here, ".gitignore"),
  ["# Everything Floorplan generates. The sources of the maps are tracked.", ".cache/", ".notes/", "site/", "graph.json", "index.html", "page-safety.mjs", "query.mjs", "serve.mjs", "recent-work.json", "product/descriptions/", ""].join("\n")
);
console.log(`Open ${path.join(site, "index.html")}`);
