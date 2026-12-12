import { stdout as output } from "node:process";
import { sha256Hex } from "../../apps/server/src/core/hash.ts";
import { buildArchitecture } from "./life-architecture.mjs";
// Run from the repository root. The two views share the same OpenSpec IDs.

import { execFile } from "node:child_process";
import { access, mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { dirname, relative, resolve } from "node:path";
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
const { stdout } = await promisify(execFile)("git", [
  "log",
  "-1",
  "--format=%H%n%cI",
]);
const [gitCommitHash, analyzedAt] = stdout.trim().split("\n");
const scenarioPattern =
  /^(?<label>.+)\n\n- \*\*WHEN\*\* .+\n- \*\*THEN\*\* (?<then>.+)$/u;
const firstMapRevision = 0xbfcfede984e099fb9a8015f67c4c36139f341e59n;
const hexadecimal = 16;
const firstMapCommit = firstMapRevision.toString(hexadecimal);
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
  project: { ...project },
  nodes: [],
  edges: [],
  layers: [],
  tour: [],
});
const domain = graph();
const knowledge = graph();
const data = [];
const files = new Map();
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
const edge = (g, source, target, { type, label, weight = 1 }) => {
  g.edges.push({
    source,
    target,
    type,
    direction: "forward",
    weight,
    description: label,
  });
};
const node = (g, id, type, { name, summary, filePath, tags, domainMeta }) => {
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
};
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
  const [, , , , purpose] = intro.split("\n");
  const notes = new Map();
  const rows = [];
  const entities = new Set();

  const blocks = notesText.split(/^## /mu).slice(1);
  for (const block of blocks) {
    const [id] = block.split("\n");
    requireMap(!notes.has(id), `${side} ${id}`);
    notes.set(id, block);
  }
  const root = node(domain, `domain:${slug}`, "domain", {
    name,
    summary: purpose,
    filePath: spec,
    tags: [slug],
    domainMeta: { entities: [] },
  });
  const meta = domain.nodes.at(-1).domainMeta;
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
    const tags = [slug, capability, id];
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
    entities.add(capability);
    links(note, side);
    const sources = links(note.match(/^Evidence: .+$/mu)?.[0] ?? "", side);
    const tests = links(note.match(/^Related tests: .+$/mu)?.[0] ?? "", side);
    requireMap(sources.length, `${id} has no source`);
    const methods =
      note.match(/^iOS examples: (?<names>.+)$/mu)?.[1].match(/test\w+/gu) ??
      [];
    const flow = node(domain, `flow:${id}`, "flow", {
      name: `${key} · ${title}`,
      summary: rule,
      filePath: spec,
      tags,
      domainMeta: {
        implementationFiles: sources,
        testFiles: tests,
        examples: methods,
        evidencePath: `${side}#${id.toLowerCase()}`,
        entryPoint: steps[0],
        businessRules: [
          rule,
          ...examples.map(([when, then]) => `${when}. ${then}`),
        ],
      },
    });
    edge(domain, root, flow, { type: "contains_flow", label: capability });
    requireMap(cases.length, id);
    for (const [i, label] of steps.entries()) {
      const step = node(domain, `step:${id}:${i + 1}`, "step", {
        name: label,
        summary: steps[i + 1] ? `Next · ${steps[i + 1]}` : rule,
        filePath: spec,
        domainMeta: {
          entryPoint: label,
          businessRules: [rule],
          journeyId: id,
          journeyEvidence: `${side}#${id.toLowerCase()}`,
          nextStep: steps[i + 1],
        },
        tags,
      });
      edge(domain, flow, step, {
        type: "flow_step",
        label: `Step ${i + 1}`,
        weight: (i + 1) / 10,
      });
    }
    for (const path of [...sources, ...tests]) {
      if (!files.has(path)) {
        files.set(path, []);
      }
      files.get(path).push({
        id,
        title,
        role: tests.includes(path) ? "Related test" : "Implementation",
      });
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
  meta.entities = [...entities];
  data.push([name, rows]);
}
requireMap(routes.size === 0, `unmatched paths ${[...routes.keys()]}`);
for (const [a, b, reason] of [
  ["access", "decisions", "Ask by phone"],
  ["access", "capture", "Choose sources"],
  ["capture", "messaging", "Find a thread"],
  ["memory", "decisions", "Ask about a result"],
  ["messaging", "commitments", "Resume on reply"],
  ["capture", "memory", "Find recorded words"],
  ["memory", "commitments", "Record a task"],
  ["decisions", "messaging", "Approve a reply"],
  ["recovery", "capture", "Restore audio"],
]) {
  edge(domain, `domain:${a}`, `domain:${b}`, {
    type: "cross_domain",
    label: reason,
  });
}
domain.tour = ["J018", "J025", "J046", "J038", "J042", "J001"].map((key, i) => {
  const id = `flow:LIFE-${key}`;
  const flow = domain.nodes.find((n) => n.id === id);
  return {
    order: i + 1,
    title: flow.name,
    description: flow.summary,
    nodeIds: [id],
  };
});
const outputs = Object.entries({
  ".ua/domain-graph.json": domain,
  ".ua/knowledge-graph.json": knowledge,
});
await Promise.all(
  [...targets].map(async ([path, location]) =>
    requireMap(await exists(path), location)
  )
);

const marker = ".ua/life-graphs.json";
const owned = (await exists(marker)) ? JSON.parse(await read(marker)) : {};
await Promise.all(
  outputs.map(async ([path]) => {
    if (!(await exists(path))) {
      return;
    }
    const text = await read(path);
    const prior = JSON.parse(text).project;
    requireMap(
      owned[path]
        ? owned[path] === sha256Hex(text)
        : prior?.description === description ||
            (prior?.gitCommitHash === firstMapCommit &&
              prior.description.startsWith("First-pass product map")),
      `unrelated graph at ${path}`
    );
  })
);
const validateGraph = await buildArchitecture(
  knowledge,
  files,
  process.argv.includes("--full")
);
for (const [path, g] of outputs) {
  const v = validateGraph(g);
  requireMap(
    v.success && v.issues.length === 0,
    `${path} ${JSON.stringify(v.issues.slice(0, 2))}`
  );
  const keys = new Set(g.nodes.map((n) => n.id));
  requireMap(
    keys.size === g.nodes.length &&
      g.edges.every((e) => keys.has(e.source) && keys.has(e.target)),
    `${path} references`
  );
}
const layerNames = Object.fromEntries(
  knowledge.nodes
    .filter((n) => n.type === "file")
    .map((n) => [n.filePath, n.tags[0]])
);
const layersByPath = Object.fromEntries(
  [...files.keys()].map((path) => [path, layerNames[path]])
);
const componentData = knowledge.layers.map(
  ({ name, description: purpose, nodeIds }) => [name, purpose, nodeIds.length]
);
const html = (await read("scripts/gen/product-map.html"))
  .replace('"PRODUCT_DATA"', () =>
    JSON.stringify(data).replaceAll("<", "\\u003c")
  )
  .replace('"LAYER_DATA"', () =>
    JSON.stringify(layersByPath).replaceAll("<", "\\u003c")
  )
  .replace('"COMPONENT_DATA"', () => JSON.stringify(componentData))
  .replace("REVISION", gitCommitHash);
await mkdir(".ua", { recursive: true });
await Promise.all(
  outputs.map(async ([path, g]) => {
    const text = `${JSON.stringify(g)}\n`;
    owned[path] = sha256Hex(text);
    await writeFile(path, text);
  })
);
await writeFile(marker, JSON.stringify(owned));
await writeFile(".ua/product-map.html", html);
output.write(
  `${ids.size} journeys, ${files.size} linked files. Open .ua/product-map.html\n`
);
