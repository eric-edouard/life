#!/usr/bin/env node
// Builds Life's three maps, Product, Technical and How it works, from the sources in this folder, then joins them.
// Run it from the repo root: node floorplan/build.mjs. With --look it only redraws the maps from the last build. It needs Node 20.11 and the Floorplan plugin.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { architectureOf, GROUPS, mainPathOf, problemsOf, readPages, resolveCodePath } from "./how.mjs";
import { css, frontOf, iconsOf, lookOf } from "./look.mjs";
import { placesOf } from "./place.mjs";
import { viewerChanges } from "./viewer.mjs";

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

const onlyLook = process.argv.includes("--look");
const pages = readPages();
const MAPS = [
  { id: "product", label: "Product", dir: path.join(here, "product") },
  { id: "technical", label: "Technical", dir: here },
  { id: "how", label: "How it works", dir: path.join(here, "how/map") },
];
const links = json(path.join(here, "links.json"));
const { withPolicy, scriptJson, scriptCode } = await import(pathToFileURL(path.join(skill, "assets/page-safety.mjs")));

fs.mkdirSync(site, { recursive: true });
const scan = path.join(here, ".cache/scan.json");
if (!onlyLook) script("scan", "--out", scan);
fs.mkdirSync(path.join(here, "how/map"), { recursive: true });
fs.writeFileSync(path.join(here, "how/map/architecture.json"), JSON.stringify(architectureOf(pages)));
const graphs = {};
for (const map of MAPS) {
  if (onlyLook) {
    graphs[map.id] = json(path.join(map.dir, "graph.json"));
    continue;
  }
  fs.mkdirSync(path.join(map.dir, ".cache"), { recursive: true });
  if (map.id === "product") {
    fs.rmSync(path.join(map.dir, "descriptions"), { recursive: true, force: true });
    if (fs.existsSync(path.join(here, "descriptions")))
      fs.cpSync(path.join(here, "descriptions"), path.join(map.dir, "descriptions"), { recursive: true });
  }
  const build = (facts) => {
    const result = JSON.parse(script("build", "--out", map.dir, "--scan", facts, "--json"));
    graphs[map.id] = result.ok ? json(path.join(map.dir, "graph.json")) : undefined;
    return result;
  };
  const noImports = (facts) => {
    for (const list of ["edges", "extEdges", "externals", "routes", "http", "hosts"]) facts[list] = [];
    return facts;
  };
  const kept = path.join(map.dir, ".cache/kept.json");
  // How it works draws steps, not files: its steps link to the files on the technical map.
  if (map.id === "how") fs.writeFileSync(kept, JSON.stringify({ ...noImports(json(scan)), files: [] }));
  let result = build(map.id === "how" ? kept : scan);
  if (result.ok && map.id !== "how") {
    // The first build shows which box owns each file. The second one keeps only what this map is about:
    // the product map shows written connections and files that a capability owns; the technical map leaves out
    // what tests and tools import, so they never stand in front of the product.
    const owner = new Map(graphs[map.id].files.map((file) => [file.p, file.n]));
    const facts = json(scan);
    if (map.id === "product") {
      facts.files = facts.files.filter((file) => owner.has(file.path) && owner.get(file.path) !== "unassigned");
      noImports(facts);
    } else {
      const isTooling = (file) => owner.get(file)?.split(".")[0] === "development";
      facts.edges = facts.edges.filter((edge) => !isTooling(edge.from));
      facts.http = facts.http.filter((call) => !isTooling(call.from));
    }
    fs.writeFileSync(kept, JSON.stringify(facts));
    result = build(kept);
  }
  console.log(`${map.label}: ${result.ok ? "built" : "FAILED"}`);
  for (const line of [...(result.errors ?? []), ...(result.warnings ?? [])].filter((text) => map.id === "technical" || !/^\d+ described/u.test(text))) console.log(`  - ${line}`);
  if (!result.ok) process.exit(1);
}

// A link joins one box on the product map to one box on the technical map. The first link of a box is its main one.
// null marks supporting code that no single product capability owns. Each page of How it works names the boxes it explains.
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
missing.push(...pages.flatMap((page) => problemsOf(page, nodes)));
const looks = Object.fromEntries(MAPS.map(({ id }) => [id, lookOf(id, [...nodes[id].keys()].filter((box) => box !== "unassigned"), GROUPS, pages)]));
missing.push(...Object.values(looks).flatMap((look) => look.missing));
const icons = iconsOf(Object.values(looks).flatMap((look) => Object.values(look.boxes).map(([icon]) => icon)), root);
for (const line of missing) console.log(`  - ${line}`);

// to[from map][to map][box] = the boxes that match it.
const to = Object.fromEntries(MAPS.map(({ id }) => [id, Object.fromEntries(MAPS.map((other) => [other.id, {}]))]));
const join = (a, idA, b, idB) => {
  const target = nodes[b].get(idB);
  if (target && nodes[a].has(idA)) (to[a][b][idA] ??= []).push({ id: idB, label: target.label });
};
const joinBoth = (a, idA, b, idB) => { join(a, idA, b, idB); join(b, idB, a, idA); };
for (const [p, t] of links) joinBoth("product", p, "technical", t);
const steps = {};
for (const page of pages) {
  for (const map of ["product", "technical"]) for (const id of page[map] ?? []) joinBoth("how", page.id, map, id);
  for (const step of page.steps)
    steps[`${page.id}.${step.id}`] = {
      ...(step.see ? { see: { id: step.see, label: nodes.how.get(step.see)?.label ?? step.see } } : {}),
      code: (step.code ?? []).map((raw) => {
        const file = resolveCodePath(raw);
        return { path: file, onMap: files.technical.has(file) };
      }),
    };
}

const places = Object.assign({}, ...pages.map(placesOf));
const order = Object.fromEntries(pages.flatMap((page) => [...new Set(mainPathOf(page))].map((step, index) => [`${page.id}.${step}`, index + 1])));
const thick = pages.flatMap((page) => mainPathOf(page).map((step, index, all) => index && `${page.id}.${all[index - 1]}>${page.id}.${step}`).filter(Boolean));
const ui = read(path.join(here, "switch.js"));
const commit = execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim();
for (const map of MAPS) {
  const page = path.join(site, `${map.id}.html`);
  run(path.join(map.dir, "serve.mjs"), "--export", page);
  const shared = map.id === "how" ? [] : [...files.product].filter((p) => files.technical.has(p));
  const data = {
    here: map.id, maps: MAPS.map(({ id, label }) => ({ id, label })), to: to[map.id], shared,
    ...(map.id === "how" ? { steps, source: `https://github.com/eric-edouard/life/blob/${commit}/` } : {}),
  };
  const { boxes } = looks[map.id];
  const drawn = Object.fromEntries(Object.values(boxes).map(([icon]) => [icon, icons[icon]]));
  const html = viewerChanges(map.id, { boxes, icons: drawn, front: frontOf(map.id, GROUPS), places: map.id === "how" ? places : {}, order: map.id === "how" ? order : {}, thick: map.id === "how" ? thick : [] })
    .reduce((text, [from, to]) => {
      if (!text.includes(from)) throw new Error(`Floorplan changed its viewer. Update this text in viewer.mjs: ${from}`);
      return text.replace(from, () => to);
    }, read(page))
    .replace("</head>", () => `<style>${css()}</style>\n</head>`)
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
  ["# Everything Floorplan generates. The sources of the maps are tracked.", ".cache/", ".notes/", "site/", "graph.json", "index.html", "page-safety.mjs", "query.mjs", "serve.mjs", "recent-work.json", "product/descriptions/", "how/map/", ""].join("\n")
);
console.log(`Open ${path.join(site, "index.html")}`);
