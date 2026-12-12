// Run from the repository root. The two views share the same OpenSpec IDs.
import {
  existsSync,
  readFileSync,
  readdirSync,
  writeFileSync,
  mkdirSync,
} from "node:fs";
import { resolve, relative, dirname } from "node:path";
import { execFileSync } from "node:child_process";

const read = (path) => readFileSync(path, "utf8");
const [gitCommitHash, analyzedAt] = execFileSync(
  "git",
  ["log", "-1", "--format=%H%n%cI"],
  { encoding: "utf8" },
)
  .trim()
  .split("\n");
const description =
  "Life product map from OpenSpec. Related checks do not establish a passing journey.";
const project = {
  name: "Life",
  languages: ["Swift", "TypeScript", "Kotlin", "Python"],
  frameworks: ["SwiftUI", "Jetpack Compose", "Bun"],
  description,
  gitCommitHash,
  analyzedAt,
};
const graph = () => ({
  version: "1.0.0",
  project,
  nodes: [],
  edges: [],
  layers: [],
  tour: [],
});
const domain = graph(),
  knowledge = graph(),
  data = [],
  files = new Set(),
  ids = new Set();
function requireMap(ok, where) {
  if (!ok) throw Error("Invalid product map: " + where);
}
function edge(g, source, target, type, description, weight = 1) {
  g.edges.push({
    source,
    target,
    type,
    direction: "forward",
    weight,
    description,
  });
}
function node(g, id, type, name, summary, filePath, tags, domainMeta) {
  g.nodes.push({
    id,
    type,
    name,
    summary,
    filePath,
    tags,
    complexity: "moderate",
    domainMeta,
  });
  return id;
}
function links(row, file) {
  return Array.from(row.matchAll(/\]\(([^)]+)\)/g), ([, href]) => {
    const path = relative(".", resolve(dirname(file), href.split("#")[0]));
    requireMap(!path.startsWith("..") && existsSync(path), file + " → " + href);
    return path;
  });
}
const slugs = [
  "access",
  "capture",
  "memory",
  "decisions",
  "messaging",
  "commitments",
  "recovery",
];
for (const entry of readdirSync("openspec/specs"))
  requireMap(slugs.includes(entry), entry);
for (const slug of slugs) {
  const spec = "openspec/specs/" + slug + "/spec.md",
    side = spec.replace("spec.md", "evidence.md");
  const [intro, ...requirements] = read(spec).split(/^### Requirement: /m);
  const name = intro.match(/^# (.+) Specification/m)[1],
    purpose = intro.split("\n")[4];
  const notes = new Map(),
    rows = [],
    entities = new Set(),
    nodeIds = [];
  for (const block of read(side).split(/^## /m).slice(1)) {
    const id = block.split("\n")[0];
    requireMap(!notes.has(id), side + " " + id);
    notes.set(id, block);
  }
  const root = node(
    domain,
    "domain:" + slug,
    "domain",
    name,
    purpose,
    spec,
    [slug],
    { entities: [] },
  );
  const meta = domain.nodes.at(-1).domainMeta;
  for (const block of requirements) {
    const [head, ...cases] = block.trim().split(/^#### Scenario: /m);
    const [, id, title] = head.match(/^(LIFE-J\d{3}) (.+)/) ?? [];
    const note = notes.get(id);
    requireMap(
      note &&
        note.split("\n")[2] === title &&
        !ids.has(id) &&
        head.includes("(evidence.md#" + id.toLowerCase() + ")"),
      spec + " " + head.split("\n")[0],
    );
    ids.add(id);
    notes.delete(id);
    const rule = head.match(/^Life SHALL .+$/m)[0],
      capability = head.match(/^Capability: (.+)/m)[1],
      tags = [slug, capability];
    entities.add(capability);
    const flow = node(domain, "flow:" + id, "flow", title, rule, spec, tags, {
      entryPoint: capability,
      businessRules: [rule],
    });
    edge(domain, root, flow, "contains_flow", capability);
    requireMap(cases.length, id);
    const examples = cases.map((part, i) => {
      const match = part
        .trim()
        .match(/^(.+)\n\n- \*\*WHEN\*\* (.+)\n- \*\*THEN\*\* (.+)$/);
      requireMap(match, id + " scenario " + (i + 1));
      const [, label, when, then] = match;
      const step = node(
        domain,
        "step:" + id + ":" + (i + 1),
        "step",
        "Case " + (i + 1) + ": " + label,
        then,
        spec,
        tags,
        { businessRules: [then] },
      );
      edge(
        domain,
        flow,
        step,
        "flow_step",
        "Alternative scenario",
        (i + 1) / 10,
      );
      return [label, then];
    });
    const doc = node(
      knowledge,
      "document:" + id,
      "document",
      id + " " + title,
      rule,
      spec,
      tags,
    );
    nodeIds.push(doc);
    links(note, side);
    const sources = links(note.match(/^Evidence: .+$/m)?.[0] ?? "", side),
      tests = links(note.match(/^Related tests: .+$/m)?.[0] ?? "", side);
    requireMap(sources.length, id + " has no source");
    for (const path of [...sources, ...tests]) {
      const file = "file:" + path;
      if (!files.has(file)) {
        files.add(
          node(knowledge, file, "file", path.split("/").at(-1), path, path, []),
        );
      }
      edge(
        knowledge,
        doc,
        file,
        tests.includes(path) ? "tested_by" : "documents",
        "Related file",
      );
    }
    const history = note.match(/^Historical run: .+$/m)?.[0];
    rows.push([
      Number(id.slice(6)),
      capability,
      title,
      examples,
      rule,
      sources,
      tests,
      history?.replace(/\[([^\]]+)\]\([^)]+\)/, "$1").replaceAll("`", ""),
      side + "#" + id.toLowerCase(),
    ]);
  }
  requireMap(!notes.size && rows.length, side + " " + [...notes.keys()]);
  meta.entities = [...entities];
  data.push([name, rows]);
  knowledge.layers.push({
    id: "layer:" + slug,
    name,
    description: purpose,
    nodeIds,
  });
}
knowledge.layers.push({
  id: "layer:evidence",
  name: "Evidence",
  description: "Implementation and related checks",
  nodeIds: [...files],
});
for (const [a, b, reason] of [
  ["access", "decisions", "Pair a phone to ask Life"],
  ["capture", "memory", "Check the original words"],
  ["memory", "commitments", "Turn a promise into a task"],
  ["decisions", "messaging", "Approve a draft"],
  ["recovery", "capture", "Recover a recording"],
]) {
  edge(domain, "domain:" + a, "domain:" + b, "cross_domain", reason);
}
const outputs = [
  [".ua/domain-graph.json", domain],
  [".ua/knowledge-graph.json", knowledge],
];
for (const [path] of outputs) {
  if (!existsSync(path)) continue;
  const prior = JSON.parse(read(path)).project;
  requireMap(
    prior?.description === description ||
      (prior?.gitCommitHash === "bfcfede984e099fb9a8015f67c4c36139f341e59" &&
        prior.description.startsWith("First-pass product map")),
    "unrelated graph at " + path,
  );
}
const html = read("scripts/gen/product-map.html")
  .replace('"PRODUCT_DATA"', () =>
    JSON.stringify(data).replaceAll("<", "\\u003c"),
  )
  .replace("REVISION", gitCommitHash);
mkdirSync(".ua", { recursive: true });
for (const [path, g] of outputs)
  writeFileSync(path, JSON.stringify(g, null, 2) + "\n");
writeFileSync(".ua/product-map.html", html);
console.log(
  ids.size +
    " journeys, " +
    files.size +
    " linked files. Open .ua/product-map.html",
);
