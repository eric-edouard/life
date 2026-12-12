import { stdout as output } from "node:process";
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
  project,
  nodes: [],
  edges: [],
  layers: [],
  tour: [],
});
const domain = graph();
const knowledge = graph();
const data = [];
const files = new Set();
const ids = new Set();
const requireMap = (ok, where) => {
  if (!ok) {
    throw new Error(`Invalid product map: ${where}`);
  }
};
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
  const nodeIds = [];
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
    const [rule] = head.match(/^Life SHALL .+$/mu);
    const [, capability] = head.match(/^Capability: (?<capability>.+)/mu);
    const tags = [slug, capability];
    entities.add(capability);
    const flow = node(domain, `flow:${id}`, "flow", {
      name: title,
      summary: rule,
      filePath: spec,
      tags,
      domainMeta: {
        entryPoint: capability,
        businessRules: [rule],
      },
    });
    edge(domain, root, flow, { type: "contains_flow", label: capability });
    requireMap(cases.length, id);
    const examples = cases.map((part, i) => {
      const match = part.trim().match(scenarioPattern);
      requireMap(match, `${id} scenario ${i + 1}`);
      const { label, then } = match.groups;
      const step = node(domain, `step:${id}:${i + 1}`, "step", {
        name: `Case ${i + 1}: ${label}`,
        summary: then,
        filePath: spec,
        tags,
        domainMeta: { businessRules: [then] },
      });
      edge(domain, flow, step, {
        type: "flow_step",
        label: "Alternative scenario",
        weight: (i + 1) / 10,
      });
      return [label, then];
    });
    const doc = node(knowledge, `document:${id}`, "document", {
      name: `${id} ${title}`,
      summary: rule,
      filePath: spec,
      tags,
    });
    nodeIds.push(doc);
    links(note, side);
    const sources = links(note.match(/^Evidence: .+$/mu)?.[0] ?? "", side);
    const tests = links(note.match(/^Related tests: .+$/mu)?.[0] ?? "", side);
    requireMap(sources.length, `${id} has no source`);
    for (const path of [...sources, ...tests]) {
      const file = `file:${path}`;
      if (!files.has(file)) {
        files.add(
          node(knowledge, file, "file", {
            name: path.split("/").at(-1),
            summary: path,
            filePath: path,
            tags: [],
          })
        );
      }
      edge(knowledge, doc, file, {
        type: tests.includes(path) ? "tested_by" : "documents",
        label: "Related file",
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
    ]);
  }
  requireMap(
    notes.size === 0 && rows.length > 0,
    `${side} ${[...notes.keys()]}`
  );
  meta.entities = [...entities];
  data.push([name, rows]);
  knowledge.layers.push({
    id: `layer:${slug}`,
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
  edge(domain, `domain:${a}`, `domain:${b}`, {
    type: "cross_domain",
    label: reason,
  });
}
const outputs = Object.entries({
  ".ua/domain-graph.json": domain,
  ".ua/knowledge-graph.json": knowledge,
});
await Promise.all(
  [...targets].map(async ([path, location]) =>
    requireMap(await exists(path), location)
  )
);
await Promise.all(
  outputs.map(async ([path]) => {
    if (!(await exists(path))) {
      return;
    }
    const prior = JSON.parse(await read(path)).project;
    requireMap(
      prior?.description === description ||
        (prior?.gitCommitHash === firstMapCommit &&
          prior.description.startsWith("First-pass product map")),
      `unrelated graph at ${path}`
    );
  })
);
const html = (await read("scripts/gen/product-map.html"))
  .replace('"PRODUCT_DATA"', () =>
    JSON.stringify(data).replaceAll("<", "\\u003c")
  )
  .replace("REVISION", gitCommitHash);
await mkdir(".ua", { recursive: true });
await Promise.all(
  outputs.map(async ([path, g]) => {
    await writeFile(path, `${JSON.stringify(g, undefined, 2)}\n`);
  })
);
await writeFile(".ua/product-map.html", html);
output.write(
  `${ids.size} journeys, ${files.size} linked files. Open .ua/product-map.html\n`
);
