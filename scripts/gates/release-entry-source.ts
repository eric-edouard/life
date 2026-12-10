import { createHash } from "node:crypto";
import {
  type CodeNode,
  calledOf,
  codeNameOf,
  importedFileOf,
  nodeOf,
  nodesOf,
  parseCode,
} from "@life/server/src/test-data/architecture-gate";

export interface ReleaseSource {
  file: string;
  source: string;
}
export type ReleaseRoots = Record<string, string[]>;
const HOST = "apps/server/src/host/";
export const RELEASE_ROOTS: ReleaseRoots = {
  [`${HOST}cli.ts`]: ["main", "runCli", "buildProgram"],
  [`${HOST}status/app-answer.ts`]: ["appAnswer"],
  [`${HOST}setup/init.ts`]: ["init"],
  [`${HOST}gateway.ts`]: ["gateway"],
  [`${HOST}watcher/watch.ts`]: ["watch"],
  [`${HOST}processes/archive.ts`]: ["runArchive"],
  [`${HOST}night/nightly.ts`]: ["nightly"],
  [`${HOST}commands/chat-sync-command.ts`]: ["@run"],
  [`${HOST}processes/voice.ts`]: ["voiceStart", "voiceRun"],
  [`${HOST}windows/supervise.ts`]: ["superviseCommand"],
};
const MUTATION =
  /^(?:writeFile(?:Sync)?|appendFile(?:Sync)?|rename(?:Sync)?|rm(?:Sync)?|unlink(?:Sync)?|copyFile(?:Sync)?|cp(?:Sync)?|truncate(?:Sync)?|createWriteStream|writeJson|writeWhole|appendJsonl|cloneFileAtomically|removeAllBut|writeSecret|writePrivate|secretIn|exec|execSync|spawn|spawnSync|execve|writer)$/;
const SQL_WRITE =
  /\b(?:INSERT|UPDATE|DELETE|REPLACE|ALTER|CREATE|DROP)\b|\bPRAGMA\b[^;]*=/i;
const WRITE_MODE = /[wa+]/;
const LOCKED_COMPONENTS = new Set([
  "hold",
  "release",
  "locked",
  "nightLocked",
  "runStoreSteps",
  "recordState",
  "metered",
  "trackProcessingSteps",
]);

interface Binding {
  file: string;
  name: string;
}
interface ReleaseModule {
  declarations: Map<string, CodeNode>;
  imports: Map<string, Binding>;
  links: string[];
  locals?: Map<string, string>;
}
interface Walk {
  calls: Record<string, number>;
  known: Set<string>;
  modules: Map<string, ReleaseModule>;
  queue: Binding[];
  scopes: Map<string, ReleaseModule>;
  unresolved: string[];
  visited: Set<string>;
}
const PUBLIC_LOCK =
  /(?:core\/lock|store\/memory-lock|runs\/(?:run|schedule))(?:\.ts)?$/;
const unwrap = (raw: CodeNode) =>
  raw.type === "ExportNamedDeclaration" && raw.declaration
    ? (nodeOf(raw.declaration) as CodeNode)
    : raw;

function collectDeclaration(
  file: string,
  n: CodeNode,
  module: ReleaseModule,
  known: Set<string>
) {
  if (n.type === "FunctionDeclaration") {
    module.declarations.set(codeNameOf(n.id), n);
  }
  if (n.type === "VariableDeclaration") {
    for (const entry of n.declarations as CodeNode[]) {
      module.declarations.set(codeNameOf(entry.id), entry);
    }
  }
  if (n.type === "ImportDeclaration" && n.importKind !== "type") {
    collectImports(file, n, module, known);
  }
  if (n.type === "ExportNamedDeclaration" && n.source) {
    const target =
      importedFileOf(file, codeNameOf(n.source), known) ?? codeNameOf(n.source);
    for (const item of n.specifiers as CodeNode[]) {
      module.imports.set(codeNameOf(item.exported), {
        file: target,
        name: codeNameOf(item.local),
      });
    }
  }
}
function collectImports(
  file: string,
  n: CodeNode,
  module: ReleaseModule,
  known: Set<string>
) {
  const spec = codeNameOf(n.source),
    target = importedFileOf(file, spec, known) ?? spec;
  if (target.startsWith(HOST)) {
    module.links.push(target);
  }
  for (const item of n.specifiers as CodeNode[]) {
    if (item.importKind !== "type") {
      module.imports.set(codeNameOf(item.local), {
        file: target,
        name: codeNameOf(item.imported) || "*",
      });
    }
  }
}
function moduleOf(
  { file, source }: ReleaseSource,
  known: Set<string>
): ReleaseModule {
  const parsed = parseCode(source, file),
    body = ((parsed[0]?.body as CodeNode[] | undefined) ?? []).map(unwrap);
  const module: ReleaseModule = {
    declarations: new Map(),
    imports: new Map(),
    links: [],
  };
  for (const node of body) {
    collectDeclaration(file, node, module, known);
  }
  const run = parsed.find(
    (n) =>
      n.type === "CallExpression" &&
      calledOf(n.callee) === "addSub" &&
      codeNameOf((n.arguments as CodeNode[])[1]) === "run"
  );
  const action = nodeOf((run?.arguments as CodeNode[] | undefined)?.[3]);
  if (action) {
    module.declarations.set("@run", action);
  }
  module.declarations.set("@module", {
    body: body.flatMap((n) => {
      if (n.type === "VariableDeclaration") {
        return (n.declarations as CodeNode[])
          .map((d) => initialCode(d.init))
          .filter(Boolean);
      }
      return [
        "ImportDeclaration",
        "FunctionDeclaration",
        "TSInterfaceDeclaration",
        "TSTypeAliasDeclaration",
        "ExportNamedDeclaration",
      ].includes(n.type)
        ? []
        : [initialCode(n)];
    }),
    type: "Program",
  });
  return module;
}

/** Follow host bindings and registered closures, ending at named public component operations. */
export function releaseMutationsOf(
  files: ReleaseSource[],
  roots: ReleaseRoots = RELEASE_ROOTS
) {
  const known = new Set(files.map((f) => f.file));
  const walk: Walk = {
    calls: {},
    known,
    modules: new Map(files.map((f) => [f.file, moduleOf(f, known)])),
    queue: Object.entries(roots).flatMap(([file, names]) =>
      names.map((name) => ({ file, name }))
    ),
    scopes: new Map(),
    unresolved: [],
    visited: new Set(),
  };
  while (walk.queue.length) {
    const current = walk.queue.pop();
    if (current) {
      visitBinding(current, walk);
    }
  }
  return {
    calls: walk.calls,
    unresolved: walk.unresolved,
    visited: [...walk.visited],
  };
}
function visitBinding(current: Binding, walk: Walk) {
  const qualified = `${current.file}:${current.name}`;
  if (walk.visited.has(qualified)) {
    return;
  }
  walk.visited.add(qualified);
  const module = walk.modules.get(current.file);
  if (!module) {
    return;
  }
  if (current.name === "@module") {
    walk.queue.push(...module.links.map((file) => ({ file, name: "@module" })));
  } else {
    walk.queue.push({ file: current.file, name: "@module" });
  }
  const imported = module.imports.get(current.name);
  if (imported?.file.startsWith(HOST) && walk.modules.has(imported.file)) {
    walk.queue.push(imported);
    return;
  }
  const declaration = module.declarations.get(current.name);
  if (!declaration) {
    return;
  }
  const scope = scopeOf(
    current,
    declaration,
    walk.scopes.get(qualified) ?? module,
    walk
  );
  const root =
    declaration.type === "VariableDeclarator" && isCallable(declaration)
      ? declaration.init
      : declaration;
  for (const node of reachableNodes(root, false, true)) {
    visitNode(node, current, scope, walk);
  }
}
function visitNode(
  node: CodeNode,
  current: Binding,
  module: ReleaseModule,
  walk: Walk
) {
  if (node.type === "Identifier") {
    const name = codeNameOf(node),
      binding = module.imports.get(name);
    if (
      name !== "runCli" &&
      name !== "buildProgram" &&
      module.declarations.has(name) &&
      (!module.locals?.has(name) || isCallable(module.declarations.get(name)))
    ) {
      walk.queue.push({
        file: current.file,
        name: module.locals?.get(name) ?? name,
      });
    }
    if (binding?.file.startsWith(HOST) && walk.modules.has(binding.file)) {
      walk.queue.push(binding);
    }
  }
  if (["CallExpression", "OptionalCallExpression"].includes(node.type)) {
    visitCall(node, current, module, walk);
  }
}
function dynamicImport(node: CodeNode, current: Binding, walk: Walk) {
  const spec = nodeOf((node.arguments as CodeNode[])[0]);
  if (spec?.type !== "StringLiteral") {
    walk.unresolved.push(`${current.file}:${current.name}:dynamic import`);
    return;
  }
  const target = importedFileOf(current.file, codeNameOf(spec), walk.known);
  if (target?.startsWith(HOST)) {
    for (const name of walk.modules.get(target)?.declarations.keys() ?? []) {
      walk.queue.push({ file: target, name });
    }
  }
}
function sqlOf(
  node: CodeNode,
  name: string,
  current: Binding,
  module: ReleaseModule,
  walk: Walk
) {
  if (!["run", "exec", "execute"].includes(name)) {
    return;
  }
  const callee = nodeOf(node.callee),
    target = nodeOf(callee?.object),
    object = codeNameOf(callee?.object);
  const statement =
    target?.type === "Identifier"
      ? nodeOf(module.declarations.get(codeNameOf(target))?.init)
      : target;
  const prepared = (
    statement?.type === "CallExpression" &&
    ["query", "prepare"].includes(calledOf(statement.callee))
      ? statement.arguments
      : node.arguments
  ) as CodeNode[];
  const [sqlTarget] = prepared,
    sql = staticText(current.file, sqlTarget, walk.modules);
  if (
    (object === "db" ||
      (statement?.type === "CallExpression" &&
        ["query", "prepare"].includes(calledOf(statement.callee)))) &&
    !sql
  ) {
    walk.unresolved.push(
      `${current.file}:${current.name}:unclassified writable SQL`
    );
  }
  return { mutates: SQL_WRITE.test(sql), target: sqlTarget };
}
function visitCall(
  node: CodeNode,
  current: Binding,
  module: ReleaseModule,
  walk: Walk
) {
  const callee = nodeOf(node.callee),
    spelled = calledOf(callee),
    object = codeNameOf(callee?.object);
  const namespace = module.imports.get(object);
  const imported =
    module.imports.get(spelled) ??
    (namespace?.name === "*" ? { ...namespace, name: spelled } : undefined);
  const binding = imported ? resolvedBinding(imported, walk) : undefined;
  const name = binding?.name ?? spelled,
    qualified = `${current.file}:${current.name}`;
  const dispatch = defaultCallback(current, object, spelled, module, walk);
  if (callee?.type === "Import" || name === "require") {
    dynamicImport(node, current, walk);
  }
  if (["eval", "Function"].includes(name)) {
    walk.unresolved.push(`${qualified}:dynamic mutation dispatch`);
  }
  const sql = sqlOf(node, name, current, module, walk);
  const primitive =
    MUTATION.test(name) ||
    dispatch ||
    ["openWritable", "execOk"].includes(name);
  const writableOpen =
    ["open", "openSync"].includes(name) &&
    WRITE_MODE.test(
      staticText(current.file, (node.arguments as CodeNode[])[1], walk.modules)
    );
  const component = Boolean(
    binding && PUBLIC_LOCK.test(binding.file) && LOCKED_COMPONENTS.has(name)
  );
  const bun =
    object === "Bun" && ["write", "spawn", "spawnSync"].includes(name);
  if (!(primitive || component || bun || writableOpen || sql?.mutates)) {
    return;
  }
  const target =
    sql?.target ??
    nodeOf(
      (
        (name === "writer"
          ? nodeOf(callee?.object)?.arguments
          : node.arguments) as CodeNode[] | undefined
      )?.[0]
    );
  const targetNode =
    target?.type === "Identifier"
      ? (module.declarations.get(codeNameOf(target))?.init ?? target)
      : target;
  const normalized = [
    staticText(current.file, targetNode, walk.modules),
    nodesOf(targetNode).map((x) => [
      x.type,
      codeNameOf(x),
      ...(x.type === "TemplateElement" ? [x.value] : []),
    ]),
  ];
  const hash = createHash("sha256")
    .update(JSON.stringify(normalized))
    .digest("hex")
    .slice(0, 16);
  const key = `${qualified}|${binding?.file ?? object}:${name}|${hash}`;
  walk.calls[key] = (walk.calls[key] ?? 0) + 1;
}

function resolvedBinding(
  binding: Binding,
  walk: Walk,
  seen = new Set<string>()
): Binding {
  const key = `${binding.file}:${binding.name}`;
  if (seen.has(key)) {
    return binding;
  }
  seen.add(key);
  const next = walk.modules.get(binding.file)?.imports.get(binding.name);
  return next ? resolvedBinding(next, walk, seen) : binding;
}

function defaultCallback(
  current: Binding,
  object: string,
  name: string,
  module: ReleaseModule,
  walk: Walk
) {
  const value = nodeOf(module.declarations.get(object)?.init);
  if (value?.type !== "ObjectExpression") {
    return false;
  }
  const property = (value.properties as CodeNode[]).find(
    (p) => codeNameOf(p.key) === name
  );
  const callback = nodeOf(property?.value);
  if (
    !(
      callback &&
      ["FunctionExpression", "ArrowFunctionExpression"].includes(callback.type)
    )
  ) {
    return false;
  }
  const target = `${current.name}#${object}.${name}`;
  walk.modules.get(current.file)?.declarations.set(target, callback);
  walk.scopes.set(`${current.file}:${target}`, module);
  walk.queue.push({ file: current.file, name: target });
  return nodesOf(callback).some(
    (n) => n.type === "CallExpression" && MUTATION.test(calledOf(n.callee))
  );
}

/** The exact normal-writer call/target list may only lose entries or lower counts. */
export function unmarkedReleaseCalls(
  found: ReturnType<typeof releaseMutationsOf>,
  normal: Record<string, number>
) {
  return [
    ...found.unresolved,
    ...Object.entries(found.calls)
      .filter(([key, count]) => count > (normal[key] ?? 0))
      .map(([key, count]) => `${key} (${count})`),
  ];
}

/** Check the actual runner, so its named checkpoint allowance cannot become an unguarded writer. */
export function releaseRunnerProblems(source: string) {
  const nodes = parseCode(source);
  const run = nodes.find(
    (n) =>
      n.type === "FunctionDeclaration" && codeNameOf(n.id) === "runReleaseSteps"
  );
  const body = nodesOf(run);
  const calls = body.filter((n) => n.type === "CallExpression");
  const barrier = calls.find((n) => calledOf(n.callee) === "barrier");
  const authorized = calls.find((n) => calledOf(n.callee) === "authorized");
  const held = new Set(
    nodesOf((barrier?.arguments as CodeNode[] | undefined)?.[0])
  );
  const protectedCalls = calls.filter((n) =>
    ["read", "write", "run"].includes(calledOf(n.callee))
  );
  return barrier &&
    authorized &&
    Number(authorized.start) < Number(barrier.start) &&
    body.some(
      (n) => n.type === "Identifier" && codeNameOf(n) === "IS_COMPILED_HELPER"
    ) &&
    body.some(
      (n) => n.type === "CallExpression" && calledOf(n.callee) === "isOwnLife"
    ) &&
    protectedCalls.length >= 3 &&
    protectedCalls.every((n) => held.has(n))
    ? []
    : ["release runner bypasses authority, lock or durable checkpoint"];
}

const CALLBACKS = new Set([
  "then",
  "catch",
  "finally",
  "map",
  "flatMap",
  "filter",
  "find",
  "forEach",
  "setTimeout",
  "setInterval",
  "locked",
  "nightLocked",
  "inBackupTurn",
  "inBridgeTurn",
  "barrier",
  "onFileChange",
  "supervisedJob",
  "defineStep",
  "on",
  "once",
]);
const REQUESTS = new Set([
  "get",
  "post",
  "put",
  "delete",
  "patch",
  "all",
  "action",
  "registerTool",
  "addSub",
  "add",
]);
const TABLES = new Set([
  "PROCESSING_STEPS",
  "WATCH_JOBS",
  "WATCH_JOB_DEFINITIONS",
  "VOICE_LAUNCHES",
  "MAC_HOST",
  "WINDOWS_HOST",
]);
const isCallable = (node: CodeNode | undefined) =>
  node?.type === "FunctionDeclaration" ||
  ["ArrowFunctionExpression", "FunctionExpression"].includes(
    nodeOf(node?.init)?.type ?? ""
  );
function dynamicBinding(
  file: string,
  value: unknown,
  known: Set<string>
): Binding | undefined {
  const init = nodeOf(value);
  const call = init?.type === "AwaitExpression" ? nodeOf(init.argument) : init;
  if (
    call?.type !== "CallExpression" ||
    !(
      nodeOf(call.callee)?.type === "Import" ||
      calledOf(call.callee) === "require"
    )
  ) {
    return;
  }
  const spec = nodeOf((call.arguments as CodeNode[])[0]);
  if (spec?.type !== "StringLiteral") {
    return;
  }
  return {
    file: importedFileOf(file, codeNameOf(spec), known) ?? codeNameOf(spec),
    name: "*",
  };
}
function scopeOf(
  current: Binding,
  declaration: CodeNode,
  module: ReleaseModule,
  walk: Walk
): ReleaseModule {
  const declarations = new Map(module.declarations),
    locals = new Map(module.locals),
    imports = new Map(module.imports);
  for (const param of (declaration.params as CodeNode[] | undefined) ?? []) {
    if (
      param.type === "AssignmentPattern" &&
      nodeOf(param.right)?.type === "ObjectExpression"
    ) {
      declarations.set(codeNameOf(param.left), {
        init: param.right,
        type: "VariableDeclarator",
      });
      module.declarations.set(codeNameOf(param.left), {
        init: param.right,
        type: "VariableDeclarator",
      });
    }
  }
  for (const node of nodesOf(declaration)) {
    if (node === declaration) {
      continue;
    }
    if (!["FunctionDeclaration", "VariableDeclarator"].includes(node.type)) {
      continue;
    }
    const name = codeNameOf(node.id);
    const imported = dynamicBinding(current.file, node.init, walk.known);
    if (name && imported) {
      imports.set(name, imported);
    }
    if (!name) {
      continue;
    }
    locals.set(name, `${current.name}#${name}`);
    declarations.set(name, node);
    if (isCallable(node)) {
      walk.modules
        .get(current.file)
        ?.declarations.set(`${current.name}#${name}`, node);
    }
  }
  const scope = { ...module, declarations, imports, locals };
  for (const target of locals.values()) {
    walk.scopes.set(`${current.file}:${target}`, scope);
  }
  return scope;
}
/** Registrations retain their callback as data. Only startup calls and declared background callbacks execute. */
function reachableNodes(
  value: unknown,
  callbacks = false,
  entry = false
): CodeNode[] {
  if (Array.isArray(value)) {
    return value.flatMap((v) => reachableNodes(v, callbacks));
  }
  const node = nodeOf(value);
  if (!node) {
    return [];
  }
  if (
    node.type.startsWith("TS") &&
    ![
      "TSAsExpression",
      "TSSatisfiesExpression",
      "TSNonNullExpression",
    ].includes(node.type)
  ) {
    return [];
  }
  if (
    [
      "FunctionDeclaration",
      "ArrowFunctionExpression",
      "FunctionExpression",
      "ObjectMethod",
    ].includes(node.type)
  ) {
    const factory =
      entry &&
      ["supervisedJob", "styleRefresher"].includes(codeNameOf(node.id));
    return entry || callbacks
      ? [
          node,
          ...reachableNodes(node.params),
          ...reachableNodes(node.body, factory),
        ]
      : [];
  }
  if (node.type === "VariableDeclarator" && isCallable(node)) {
    return [];
  }
  const callChildren =
    callbacks ||
    (entry &&
      node.type === "VariableDeclarator" &&
      TABLES.has(codeNameOf(node.id)));
  const method = node.type === "CallExpression" ? calledOf(node.callee) : "";
  const registration = ["sharedWrite", "connectorTool"].includes(method);
  return [
    node,
    ...Object.entries(node).flatMap(([key, child]) => {
      if (
        [
          "loc",
          "extra",
          "comments",
          "leadingComments",
          "trailingComments",
          "innerComments",
          "id",
          "key",
        ].includes(key)
      ) {
        return [];
      }
      if (key === "arguments" && node.type === "CallExpression") {
        if (REQUESTS.has(method) || registration) {
          return (child as unknown[]).flatMap((arg) => {
            const n = nodeOf(arg);
            return ["ArrowFunctionExpression", "FunctionExpression"].includes(
              n?.type ?? ""
            )
              ? []
              : reachableNodes(arg, false);
          });
        }
        return reachableNodes(child, CALLBACKS.has(method));
      }
      if (key === "callee" && node.type === "CallExpression") {
        return reachableNodes(child, false, true);
      }
      return reachableNodes(child, callChildren);
    }),
  ];
}

function staticText(
  file: string,
  value: unknown,
  modules: Map<
    string,
    {
      declarations: Map<string, CodeNode>;
      imports: Map<string, { file: string; name: string }>;
    }
  >,
  seen = new Set<string>()
): string {
  const node = nodeOf(value);
  if (!node) {
    return "";
  }
  if (node.type === "StringLiteral") {
    return codeNameOf(node);
  }
  if (node.type === "TemplateLiteral") {
    return (node.quasis as CodeNode[])
      .map((q) => String((q.value as { cooked: string }).cooked))
      .join("?");
  }
  if (node.type === "Identifier") {
    const name = codeNameOf(node),
      key = `${file}:${name}`;
    if (seen.has(key)) {
      return "";
    }
    seen.add(key);
    const module = modules.get(file),
      binding = module?.imports.get(name);
    if (binding) {
      return staticText(
        binding.file,
        { name: binding.name, type: "Identifier" },
        modules,
        seen
      );
    }
    return staticText(
      file,
      module?.declarations.get(name)?.init,
      modules,
      seen
    );
  }
  return "";
}

function initialCode(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(initialCode);
  }
  const node = nodeOf(value);
  if (!node) {
    return value;
  }
  if (
    [
      "FunctionDeclaration",
      "FunctionExpression",
      "ArrowFunctionExpression",
      "ObjectMethod",
    ].includes(node.type)
  ) {
    return { type: "EmptyStatement" };
  }
  return Object.fromEntries(
    Object.entries(node).map(([key, child]) => [
      key,
      [
        "loc",
        "extra",
        "comments",
        "leadingComments",
        "trailingComments",
      ].includes(key)
        ? undefined
        : initialCode(child),
    ])
  );
}
