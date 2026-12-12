// Use the installed Understand Anything parsers. Only tracked source files enter the map.
import { execFile } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { sha256Hex } from "../../apps/server/src/core/hash.ts";

const run = promisify(execFile);
const plugin = join(homedir(), ".understand-anything-plugin");
const json = async (path) => {
  const value = JSON.parse(await readFile(path, "utf8"));
  return { ...value };
};
const sourcePattern = /\.(?:[jt]sx?|swift|kt|py|mjs)$/u;
const previewLimit = 4;
const mediumFile = 90;
const longFile = 300;
const fileLimits = [mediumFile, longFile];
const mediumSymbol = 15;
const longSymbol = 70;
const symbolLimits = [mediumSymbol, longSymbol];
const maxMethods = 6;
const complexity = (n, [medium, large]) => {
  if (n > large) {
    return "complex";
  }
  return n > medium ? "moderate" : "simple";
};
const sourceFiles = async () => {
  const { stdout } = await run(
    "git",
    ["ls-files", "-z", "--", "apps", "packages", "scripts"],
    { maxBuffer: 8_000_000 }
  );
  return stdout
    .split("\0")
    .filter((p) => sourcePattern.test(p) && !p.endsWith(".min.js"));
};
const cache = ".ua/life-source.json";
const keyOf = async (tracked) => {
  const version = await readFile(join(plugin, "package.json"), "utf8");
  const hashes = await Promise.all(
    tracked.map(async (p) => `${p} ${sha256Hex(await readFile(p))}`)
  );
  return sha256Hex([version, ...hashes].join("\n"));
};
const executor = (dir) => {
  const execute = async (name, input, out) => {
    const { stderr } = await run(
      "node",
      [
        join(plugin, "skills/understand", `${name}.mjs`),
        input,
        join(dir, out),
        ...(name === "scan-project" ? ["--exclude-analysis-data"] : []),
      ],
      { maxBuffer: 8_000_000 }
    );
    if (stderr.includes("Warning:")) {
      throw new Error(stderr.split("\n")[0]);
    }
    const result = await json(join(dir, out));
    if (!result.scriptCompleted) {
      throw new Error(`${name} failed`);
    }
    return result;
  };
  return execute;
};
const extractInputs = async (dir, tracked, execute) => {
  const inventory = await execute(
    "scan-project",
    process.cwd(),
    "inventory.json"
  );
  const paths = new Set(tracked);
  const files = inventory.files.filter((f) => paths.has(f.path));
  const input = join(dir, "input.json");
  await writeFile(
    input,
    JSON.stringify({
      projectRoot: process.cwd(),
      files,
      batchFiles: files,
      batchImportData: {},
    })
  );
  return input;
};
const parseSources = async (dir, tracked, key) => {
  const execute = executor(dir);
  const input = await extractInputs(dir, tracked, execute);
  const [imports, structure] = await Promise.all([
    execute("extract-import-map", input, "imports.json"),
    execute("extract-structure", input, "structure.json"),
  ]);
  if (
    structure.filesUnreadable.length > 0 ||
    structure.analysisOutcomes.structure.failed
  ) {
    throw new Error("Incomplete source extraction");
  }
  const result = {
    key,
    results: structure.results,
    importMap: imports.importMap,
  };
  verifyTracked(tracked, result);
  return result;
};
const verifyTracked = (tracked, result) => {
  const analyzed = new Set(result.results.map((f) => f.path));
  const missed = tracked.filter((p) => !analyzed.has(p));
  if (missed.length > 0) {
    throw new Error(
      `Missing source files: ${missed.slice(0, previewLimit).join(", ")}`
    );
  }
};
const cached = async () => {
  try {
    return await json(cache);
  } catch (error) {
    if (error.code !== "ENOENT") {
      throw error;
    }
    return {};
  }
};
const extract = async () => {
  await mkdir(".ua", { recursive: true });
  const tracked = await sourceFiles();
  const key = await keyOf(tracked);
  const prior = await cached();
  if (prior.key === key) {
    return prior;
  }
  return refresh(tracked, key);
};
const refresh = async (tracked, key) => {
  const dir = await mkdtemp(".ua/life-scan-");
  try {
    const result = await parseSources(dir, tracked, key);
    await writeFile(join(dir, "cache"), JSON.stringify(result));
    await rename(join(dir, "cache"), cache);
    return result;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
};

const layers = [
  [
    "Phone & watch",
    "The thread, recording controls and background transfers on mobile devices.",
    /^apps\/(?:ios|android)\//u,
  ],
  [
    "Computer & relay",
    "The desktop app, helper processes and encrypted transport.",
    /^apps\/(?:mac|voice-quiet|web-relay|push-relay)\//u,
  ],
  [
    "Voice",
    "Receives audio, recognizes speakers and makes recorded words searchable.",
    /^(?:apps\/voice-|packages\/voice-db)/u,
  ],
  [
    "Agent desk",
    "Dispatches registered agents and resumes outstanding work.",
    /\/src\/desk/u,
  ],
  [
    "Connector & host",
    "Routes requests and runs scheduled work and approved actions.",
    /\/src\/host\//u,
  ],
  [
    "Decisions",
    "Checks that a question is current before applying an answer or attempting delivery.",
    /\/memory\/decisions\//u,
  ],
  [
    "Recall & correction",
    "Reads, verifies and corrects what Life remembers.",
    /\/memory\/(?:reads|search|pages|index|corrections|refs|asks)\//u,
  ],
  [
    "Memory",
    "Builds episodes, observations, people and matters from source evidence.",
    /\/memory\//u,
  ],
  [
    "Sources & services",
    "Reads source history and integrates external services.",
    /\/src\/(?:sources|models|payments|todo-list|web-search|apify)\//u,
  ],
  [
    "Records & contracts",
    "Defines stored records and messages exchanged across boundaries.",
    /\/src\/(?:records|wire|events)\//u,
  ],
  [
    "Shared foundations",
    "Time, settings, logging and storage primitives.",
    /\/src\/core\//u,
  ],
  [
    "Supporting tools",
    "Additional integrations, build and test helpers.",
    /.*/u,
  ],
];
const tour = [
  [
    "Connect a phone",
    "Pairing establishes which computer can answer the phone. Follow J008 to see why a failed replacement must preserve the existing connection.",
    "apps/ios/Kit/Sources/ServerAPI/Pairing.swift",
  ],
  [
    "Keep audio safe",
    "PageSink records incoming pages. J018 follows the recording through a disconnection.",
    "apps/ios/Kit/Sources/SourceStore/PageSink.swift",
  ],
  [
    "Move the recording",
    "The phone transfers saved material. Local persistence and server receipt are separate milestones.",
    "apps/ios/Kit/Sources/Upload/Uploader.swift",
  ],
  [
    "Receive audio",
    "Voice accepts the upload. Life reads Voice through its REST contract.",
    "apps/voice-server/src/cut/upload.ts",
  ],
  [
    "Reconstruct an event",
    "The memory pipeline groups source units into episodes for later review. See J027.",
    "apps/server/src/memory/episodes/episodes.ts",
  ],
  [
    "Check the evidence",
    "A search result is a starting point. J025 takes the owner back to the original words.",
    "apps/server/src/memory/search/search.ts",
  ],
  [
    "Act on a promise",
    "A task change passes through the configured list backend. J046 describes the limits of that authority.",
    "apps/server/src/host/acts/change-todo-item.ts",
  ],
  [
    "Review a reply",
    "For an outgoing draft, J001 requires checking the exact content and destination.",
    "apps/server/src/memory/decisions/draft-send.ts",
  ],
  [
    "Resolve uncertain delivery",
    "An interrupted send must not become a second attempt. Inspect this related regression check alongside J001.",
    "apps/server/src/memory/decisions/send-crash.test.ts",
  ],
];

const boundaries = [
  [
    "apps/ios/Kit/Sources/LifeTransport/LifeAPI.swift",
    "apps/server/src/host/http/tools/decision-tools.ts",
    "answer_decision via the connector",
  ],
  [
    "apps/ios/Kit/Sources/ServerAPI/ServerClient+Upload.swift",
    "apps/voice-server/src/routes/speech.ts",
    "PUT speech via the voice API",
  ],
  [
    "apps/server/src/sources/voice-server/voice-server-feed.ts",
    "apps/voice-server/src/routes/sync.ts",
    "GET /changes via the voice API",
  ],
  [
    "apps/android/app/src/main/kotlin/com/ericedouard/life/connector/LifeAPI.kt",
    "apps/server/src/host/http/tools/decision-tools.ts",
    "answer_decision via the connector",
  ],
  [
    "apps/mac/Sources/LifeAppCore/Supervisor.swift",
    "apps/server/src/host/gateway.ts",
    "Supervises the local gateway",
  ],
];
const focusOf = (evidence, importMap) => {
  const focus = new Set([...evidence.keys(), ...tour.map((t) => t[2])]);
  for (const [a, b] of boundaries) {
    focus.add(a);
    focus.add(b);
  }
  const used = new Map();
  for (const path of focus) {
    const deps = path.endsWith(".swift") ? [] : (importMap[path] ?? []);
    for (const dep of deps) {
      used.set(dep, (used.get(dep) ?? 0) + 1);
    }
  }
  return new Set([
    ...focus,
    ...[...used].filter(([, n]) => n >= 2).map(([path]) => path),
  ]);
};
const renderFiles = (graph, visible, { listed, evidence, importMap }) => {
  const byLayer = layers.map(([name, description], i) => ({
    id: `layer:${i}`,
    name,
    description,
    nodeIds: [],
  }));
  const edge = (source, target, type, description) => {
    graph.edges.push({
      source,
      target,
      type,
      description,
      direction: "forward",
      weight: 1,
    });
  };
  const context = { edge, graph, visible, importMap };
  fillLayers(context, byLayer, listed, evidence);
  for (const [a, b, description] of boundaries) {
    edge(`file:${a}`, `file:${b}`, "depends_on", description);
  }
  graph.layers = byLayer.filter((l) => l.nodeIds.length > 0);
};
const fillLayers = (context, byLayer, listed, evidence) => {
  for (const path of context.visible) {
    const f = listed.get(path);
    if (!(f || evidence.has(path))) {
      throw new Error(`Missing tour or import target ${path}`);
    }
    const layer = byLayer[layers.findIndex(([, , re]) => re.test(path))];
    const file = `file:${path}`;
    const references = evidence.get(path) ?? [];
    const tags = [layer.name, ...references.map((r) => r.id)];
    addFile(context, { path, f, references, tags });
    layer.nodeIds.push(file);
  }
};
const addFile = (
  { edge, graph, visible, importMap },
  { path, f, references, tags }
) => {
  const file = `file:${path}`;
  const size = f?.nonEmptyLines ?? 0;
  const names = (f?.exports ?? []).slice(0, previewLimit).map((o) => o.name);
  const summary = [
    tour.find((t) => t[2] === path)?.[1],
    ...references.map((r) => `${r.id} · ${r.role} · ${r.title}`),

    names.length > 0 ? `Exports ${names.join(", ")}` : path,
  ]
    .filter(Boolean)
    .join("\n");
  graph.nodes.push({
    id: file,
    name: basename(path),
    summary,
    type: "file",
    filePath: path,
    tags,
    complexity: complexity(size, fileLimits),
  });
  if (f) {
    attach({ graph, edge, path, file, tags }, f, visible, importMap);
  }
};
const attach = (ctx, f, visible, importMap) => {
  const deps = f.language === "swift" ? [] : (importMap[ctx.path] ?? []);
  for (const dep of deps) {
    if (visible.has(dep) && dep !== ctx.path) {
      ctx.edge(ctx.file, `file:${dep}`, "imports", "Resolved local import");
    }
  }
  addSymbols(ctx, f);
};
const addSymbols = (ctx, f) => {
  const dedup = new Set();
  const symbols = new Map();
  const lists = [
    ["function", f.functions ?? []],
    ["class", f.classes ?? []],
  ];
  for (const [type, items] of lists) {
    for (const s of items) {
      addSymbol(ctx, { f, type, s, symbols, dedup });
    }
  }
  const calls = f.callGraph ?? [];
  for (const call of calls) {
    addCall(ctx.edge, symbols, dedup, call);
  }
};
const addSymbol = (
  { graph, edge, file, path, tags },
  { f, type, s, symbols, dedup }
) => {
  const id = `${type}:${path}:${s.name}:${s.startLine}`;
  if (dedup.has(id)) {
    return;
  }
  dedup.add(id);
  symbols.set(s.name, symbols.has(s.name) ? undefined : id);
  const isExported = f.exports?.some(
    (e) => e.name === s.name && e.line === s.startLine
  );
  const lines = s.endLine - s.startLine + 1;
  graph.nodes.push({
    id,
    type,
    name: s.name,
    summary:
      basename(path) +
      " · " +
      (s.methods?.length
        ? `Methods ${s.methods.slice(0, maxMethods).join(", ")}`
        : `${s.name}(${(s.params ?? []).join(", ")})`),
    filePath: path,
    tags,
    lineRange: [s.startLine, s.endLine],
    complexity: complexity(lines, symbolLimits),
  });

  edge(
    file,
    id,
    isExported ? "exports" : "contains",
    isExported ? "Exported declaration" : "Local declaration"
  );
};
const addCall = (edge, symbols, dedup, call) => {
  const from = symbols.get(call.caller);
  const to = symbols.get(call.callee);
  if (
    from === undefined ||
    to === undefined ||
    from === to ||
    dedup.has(`${from}→${to}`)
  ) {
    return;
  }
  dedup.add(`${from}→${to}`);
  edge(from, to, "calls", `Possible local call at line ${call.lineNumber}`);
};
// Module imports alone are too broad. A type name must have a single defining
// file in that language. Label matches as references, never runtime calls.
const mobileType = /^[A-Z][A-Za-z0-9_]+$/u;
const mobileToken = /\b[A-Z][A-Za-z0-9_]+\b/gu;
const ignoreText = /\/\/[^\n]*|\/\*[\s\S]*?\*\/|"(?:[^"\\]|\\.)*"/gu;
const testPath = /\/(?:tests?|LifeE2E|[^/]+Tests)\//iu;
const typeKey = (file, name) =>
  `${file.path.split("/")[1]}:${file.language}:${name}`;
const typeIndex = (results) => {
  const names = new Map();
  for (const file of results) {
    const classes = file.classes ?? [];
    const declarations = classes.filter((c) => mobileType.test(c.name));
    for (const { name } of declarations) {
      const key = typeKey(file, name);
      names.set(key, names.has(key) ? undefined : file.path);
    }
  }
  return names;
};
const referencesOf = async (file, names) => {
  const found = new Map();
  const text = (await readFile(file.path, "utf8")).replace(ignoreText, " ");
  const tokens = text.match(mobileToken) ?? [];
  for (const name of tokens) {
    const target = names.get(typeKey(file, name));
    if (
      target &&
      target !== file.path &&
      (!testPath.test(target) || testPath.test(file.path))
    ) {
      found.set(target, name);
    }
  }
  return [file.path, found];
};
const mobileLinks = async (results, visible, graph) => {
  const names = typeIndex(results);
  const files = results.filter(
    (f) => f.language === "swift" || f.language === "kotlin"
  );
  const refs = await Promise.all(files.map((f) => referencesOf(f, names)));
  const initial = new Set(visible);
  for (const [path, targets] of refs) {
    const related = [...targets].filter(
      ([t]) => initial.has(path) && initial.has(t)
    );
    for (const [target, name] of related) {
      connectMobile(graph, visible, { path, target, name });
    }
  }
};
const connectMobile = (graph, visible, { path, target, name }) => {
  visible.add(path);
  visible.add(target);
  graph.edges.push({
    source: `file:${path}`,
    target: `file:${target}`,
    type: "related",
    direction: "forward",
    weight: 0.5,
    description: `Inferred type reference · ${name}`,
  });
};

export const buildArchitecture = async (graph, evidence, full) => {
  const { results, importMap } = await extract();
  const { validateGraph } = await import(
    pathToFileURL(join(plugin, "packages/core/dist/schema.js")).href
  );
  const listed = new Map(results.map((f) => [f.path, f]));
  const visible = full
    ? new Set([...listed.keys(), ...evidence.keys()])
    : focusOf(evidence, importMap);
  await mobileLinks(results, visible, graph);
  renderFiles(graph, visible, { listed, evidence, importMap });
  graph.tour = tour.map(([title, description, path], i) => ({
    order: i + 1,
    title,
    description,
    nodeIds: [`file:${path}`],
  }));
  graph.project.description =
    "Life · " +
    (full ? "Source inventory" : "Journey files and shared dependencies") +
    ". Complexity reflects line count. Calls are inferred within files.";
  return validateGraph;
};
