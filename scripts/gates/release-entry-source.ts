import { sha256Hex } from "@life/server/src/core/hash";
import type { CodeNode } from "@life/server/src/test-data/architecture-gate";
import {
  calledOf,
  codeItemsOf,
  codeNameOf,
  importedFileOf,
  nodeOf,
  nodesOf,
  parseCode,
} from "@life/server/src/test-data/architecture-gate";
import type {
  Binding,
  ReleaseModule,
  ReleaseSource,
} from "./release-source-syntax";
import {
  dynamicBinding,
  HOST,
  isCallable,
  moduleOf,
} from "./release-source-syntax";

type ReleaseRoots = Record<string, string[]>;

const RELEASE_ROOTS: ReleaseRoots = {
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
  /^(?:writeFile(?:Sync)?|appendFile(?:Sync)?|rename(?:Sync)?|rm(?:Sync)?|unlink(?:Sync)?|copyFile(?:Sync)?|cp(?:Sync)?|truncate(?:Sync)?|createWriteStream|writeJson|writeWhole|appendJsonl|cloneFileAtomically|removeAllBut|writeSecret|writePrivate|secretIn|exec|execSync|spawn|spawnSync|execve|writer)$/u;
const SQL_WRITE =
  /\b(?:INSERT|UPDATE|DELETE|REPLACE|ALTER|CREATE|DROP)\b|\bPRAGMA\b[^;]*=/iu;
const WRITE_MODE = /[wa+]/u;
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
  /(?:core\/lock|store\/memory-lock|runs\/(?:run|schedule))(?:\.ts)?$/u;

/** Follow host bindings and registered closures, ending at named public component operations. */
const releaseMutationsOf = (
  files: ReleaseSource[],
  roots: ReleaseRoots = RELEASE_ROOTS
) => {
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
  while (walk.queue.length > 0) {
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
};
const visitBinding = (current: Binding, walk: Walk) => {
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
  for (const node of reachableNodes(root, false, true, current.name)) {
    visitNode(node, current, scope, walk);
  }
};
const visitNode = (
  node: CodeNode,
  current: Binding,
  module: ReleaseModule,
  walk: Walk
) => {
  if (node.type === "Identifier") {
    const name = codeNameOf(node);
    const binding = module.imports.get(name);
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
};
const dynamicImport = (node: CodeNode, current: Binding, walk: Walk) => {
  const spec = nodeOf(codeItemsOf(node.arguments)[0]);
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
};
const sqlOf = (
  node: CodeNode,
  name: string,
  {
    current,
    module,
    walk,
  }: { current: Binding; module: ReleaseModule; walk: Walk }
) => {
  if (!["run", "exec", "execute"].includes(name)) {
    return;
  }
  const callee = nodeOf(node.callee);
  const target = nodeOf(callee?.object);
  const object = codeNameOf(callee?.object);
  const statement =
    target?.type === "Identifier"
      ? nodeOf(module.declarations.get(codeNameOf(target))?.init)
      : target;
  const prepared = codeItemsOf(
    statement?.type === "CallExpression" &&
      ["query", "prepare"].includes(calledOf(statement.callee))
      ? statement.arguments
      : node.arguments
  );
  const [sqlTarget] = prepared;
  const sql = staticText(current.file, sqlTarget, walk.modules);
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
};
interface CallScope {
  current: Binding;
  module: ReleaseModule;
  walk: Walk;
}
const callFactsOf = (node: CodeNode, module: ReleaseModule, walk: Walk) => {
  const callee = nodeOf(node.callee);
  const spelled = calledOf(callee);
  const object = codeNameOf(callee?.object);
  const namespace = module.imports.get(object);
  const imported =
    module.imports.get(spelled) ??
    (namespace?.name === "*" ? { ...namespace, name: spelled } : undefined);
  const binding = imported ? resolvedBinding(imported, walk) : undefined;
  return { callee, spelled, object, binding, name: binding?.name ?? spelled };
};
const mutationOf = (
  node: CodeNode,
  call: ReturnType<typeof callFactsOf>,
  scope: CallScope
) => {
  const { current, walk } = scope;
  const { object, spelled, name, binding } = call;
  const dispatch = defaultCallback(object, spelled, scope);
  const sql = sqlOf(node, name, scope);
  return MUTATION.test(name) ||
    dispatch ||
    ["openWritable", "execOk"].includes(name) ||
    (["open", "openSync"].includes(name) &&
      WRITE_MODE.test(
        staticText(current.file, codeItemsOf(node.arguments)[1], walk.modules)
      )) ||
    (binding &&
      PUBLIC_LOCK.test(binding.file) &&
      LOCKED_COMPONENTS.has(name)) ||
    (object === "Bun" && ["write", "spawn", "spawnSync"].includes(name)) ||
    sql?.mutates
    ? { target: sql?.target }
    : undefined;
};
const recordMutation = (
  node: CodeNode,
  call: ReturnType<typeof callFactsOf>,
  scope: CallScope,
  sqlTarget: CodeNode | undefined
): void => {
  const { current, module, walk } = scope;
  const { callee, object, name, binding } = call;
  const qualified = `${current.file}:${current.name}`;
  const target =
    sqlTarget ??
    nodeOf(
      codeItemsOf(
        name === "writer" ? nodeOf(callee?.object)?.arguments : node.arguments
      )[0]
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
  const hash = sha256Hex(JSON.stringify(normalized)).slice(0, 16);
  const key = `${qualified}|${binding?.file ?? object}:${name}|${hash}`;
  walk.calls[key] = (walk.calls[key] ?? 0) + 1;
};

const visitCall = (
  node: CodeNode,
  current: Binding,
  module: ReleaseModule,
  walk: Walk
): void => {
  const call = callFactsOf(node, module, walk);
  const scope = { current, module, walk };
  if (call.callee?.type === "Import" || call.name === "require") {
    dynamicImport(node, current, walk);
  }
  if (["eval", "Function"].includes(call.name)) {
    walk.unresolved.push(
      `${current.file}:${current.name}:dynamic mutation dispatch`
    );
  }
  const mutation = mutationOf(node, call, scope);
  if (mutation) {
    recordMutation(node, call, scope, mutation.target);
  }
};

const resolvedBinding = (
  binding: Binding,
  walk: Walk,
  seen = new Set<string>()
): Binding => {
  const key = `${binding.file}:${binding.name}`;
  if (seen.has(key)) {
    return binding;
  }
  seen.add(key);
  const next = walk.modules.get(binding.file)?.imports.get(binding.name);
  return next ? resolvedBinding(next, walk, seen) : binding;
};

const defaultCallbackOf = (
  module: ReleaseModule,
  object: string,
  name: string
): CodeNode | undefined => {
  const value = nodeOf(module.declarations.get(object)?.init);
  if (value?.type !== "ObjectExpression") {
    return;
  }
  const property = codeItemsOf(value.properties).find(
    (p) => codeNameOf(p.key) === name
  );
  const callback = nodeOf(property?.value);
  if (
    !(
      callback &&
      ["FunctionExpression", "ArrowFunctionExpression"].includes(callback.type)
    )
  ) {
    return;
  }
  return callback;
};
const defaultCallback = (
  object: string,
  name: string,
  {
    current,
    module,
    walk,
  }: { current: Binding; module: ReleaseModule; walk: Walk }
) => {
  const callback = defaultCallbackOf(module, object, name);
  if (!callback) {
    return false;
  }
  const target = `${current.name}#${object}.${name}`;
  walk.modules.get(current.file)?.declarations.set(target, callback);
  walk.scopes.set(`${current.file}:${target}`, module);
  walk.queue.push({ file: current.file, name: target });
  return nodesOf(callback).some(
    (n) => n.type === "CallExpression" && MUTATION.test(calledOf(n.callee))
  );
};

/** The exact normal-writer call/target list may only lose entries or lower counts. */
const unmarkedReleaseCalls = (
  found: ReturnType<typeof releaseMutationsOf>,
  normal: Record<string, number>
) => [
  ...found.unresolved,
  ...Object.entries(found.calls)
    .filter(([key, count]) => count > (normal[key] ?? 0))
    .map(([key, count]) => `${key} (${count})`),
];

/** Check the actual runner, so its named checkpoint allowance cannot become an unguarded writer. */
const releaseRunnerProblems = (source: string) => {
  const nodes = parseCode(source);
  const run = nodes.find(
    (n) =>
      ["FunctionDeclaration", "VariableDeclarator"].includes(n.type) &&
      codeNameOf(n.id) === "runReleaseSteps"
  );
  const body = nodesOf(run);
  const calls = body.filter((n) => n.type === "CallExpression");
  const barrier = calls.find((n) => calledOf(n.callee) === "barrier");
  const authorized = calls.find((n) => calledOf(n.callee) === "authorized");
  const held = new Set(nodesOf(codeItemsOf(barrier?.arguments)[0]));
  // A read before the barrier only asks whether a step is pending; the barrier re-reads before any work.
  const protectedCalls = calls.filter((n) =>
    ["write", "run"].includes(calledOf(n.callee))
  );
  const isReadHeld = calls.some(
    (n) => calledOf(n.callee) === "read" && held.has(n)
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
    isReadHeld &&
    protectedCalls.length >= 2 &&
    protectedCalls.every((n) => held.has(n))
    ? []
    : ["release runner bypasses authority, lock or durable checkpoint"];
};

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

const collectDefaults = (
  scoped: CodeNode,
  module: ReleaseModule,
  declarations: Map<string, CodeNode>
): void => {
  for (const param of codeItemsOf(scoped.params)) {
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
};
interface LocalScope {
  declarations: Map<string, CodeNode>;
  imports: Map<string, Binding>;
  locals: Map<string, string>;
  walk: Walk;
}
const registerLocal = (
  current: Binding,
  node: CodeNode,
  { walk, declarations, imports, locals }: LocalScope
): void => {
  const name = codeNameOf(node.id);
  const imported = dynamicBinding(current.file, node.init, walk.known);
  if (imported) {
    imports.set(name, imported);
  }
  locals.set(name, `${current.name}#${name}`);
  declarations.set(name, node);
  if (isCallable(node)) {
    walk.modules
      .get(current.file)
      ?.declarations.set(`${current.name}#${name}`, node);
  }
};
const collectLocals = (
  current: Binding,
  scoped: CodeNode,
  scope: LocalScope
): void => {
  const declarations = nodesOf(scoped).filter(
    (node) =>
      node !== scoped &&
      ["FunctionDeclaration", "VariableDeclarator"].includes(node.type) &&
      codeNameOf(node.id)
  );
  for (const node of declarations) {
    registerLocal(current, node, scope);
  }
};

const scopeOf = (
  current: Binding,
  declaration: CodeNode,
  module: ReleaseModule,
  walk: Walk
): ReleaseModule => {
  const declarations = new Map(module.declarations);
  const locals = new Map(module.locals);
  const imports = new Map(module.imports);
  const scoped = nodeOf(declaration.init) ?? declaration;
  collectDefaults(scoped, module, declarations);
  collectLocals(current, scoped, { walk, declarations, imports, locals });
  const scope = { ...module, declarations, imports, locals };
  for (const target of locals.values()) {
    walk.scopes.set(`${current.file}:${target}`, scope);
  }
  return scope;
};
/** Registrations retain their callback as data. Only startup calls and declared background callbacks execute. */
const reachableNodes = (
  value: unknown,
  callbacks = false,
  entry = false,
  bindingName = ""
): CodeNode[] => {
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
      ["supervisedJob", "styleRefresher"].includes(
        codeNameOf(node.id) || bindingName
      );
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
  return [
    node,
    ...Object.entries(node).flatMap(([key, child]) =>
      reachableChild(node, key, child, callChildren)
    ),
  ];
};
const reachableChild = (
  node: CodeNode,
  key: string,
  child: unknown,
  callChildren: boolean
): CodeNode[] => {
  const method = node.type === "CallExpression" ? calledOf(node.callee) : "";
  const registration = ["sharedWrite", "connectorTool"].includes(method);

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
      return codeItemsOf(child).flatMap((arg) => {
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
};

const staticText = (
  file: string,
  value: unknown,
  modules: Walk["modules"],
  seen = new Set<string>()
): string => {
  let currentFile = file;
  let node = nodeOf(value);
  while (node?.type === "Identifier") {
    const name = codeNameOf(node);
    const key = `${currentFile}:${name}`;
    if (seen.has(key)) {
      return "";
    }
    seen.add(key);
    const module = modules.get(currentFile);
    const binding = module?.imports.get(name);
    currentFile = binding?.file ?? currentFile;
    node = binding
      ? { name: binding.name, type: "Identifier" }
      : nodeOf(module?.declarations.get(name)?.init);
  }
  return literalTextOf(node);
};
const literalTextOf = (node: CodeNode | undefined): string => {
  if (node?.type === "StringLiteral") {
    return codeNameOf(node);
  }
  return node?.type === "TemplateLiteral"
    ? codeItemsOf(node.quasis)
        .map((q) => (q.value as { cooked: string }).cooked)
        .join("?")
    : "";
};

export {
  RELEASE_ROOTS,
  releaseMutationsOf,
  releaseRunnerProblems,
  unmarkedReleaseCalls,
};
