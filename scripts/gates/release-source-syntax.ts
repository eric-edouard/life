import type { CodeNode } from "@life/server/src/test-data/architecture-gate";
import {
  calledOf,
  codeItemsOf,
  codeNameOf,
  importedFileOf,
  nodeOf,
  parseCode,
} from "@life/server/src/test-data/architecture-gate";

interface ReleaseSource {
  file: string;
  source: string;
}

const HOST = "apps/server/src/host/";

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

const unwrap = (raw: CodeNode): CodeNode =>
  raw.type === "ExportNamedDeclaration"
    ? (nodeOf(raw.declaration) ?? raw)
    : raw;

const collectDeclaration = (
  file: string,
  n: CodeNode,
  module: ReleaseModule,
  known: Set<string>
) => {
  if (n.type === "FunctionDeclaration") {
    module.declarations.set(codeNameOf(n.id), n);
  } else if (n.type === "VariableDeclaration") {
    for (const entry of codeItemsOf(n.declarations)) {
      module.declarations.set(codeNameOf(entry.id), entry);
    }
  }
  if (n.type === "ImportDeclaration" && n.importKind !== "type") {
    collectImports(file, n, module, known);
  }
  collectExports(file, n, module, known);
};

const collectExports = (
  file: string,
  n: CodeNode,
  module: ReleaseModule,
  known: Set<string>
): void => {
  if (n.type === "ExportNamedDeclaration" && n.source) {
    const target =
      importedFileOf(file, codeNameOf(n.source), known) ?? codeNameOf(n.source);
    for (const item of codeItemsOf(n.specifiers)) {
      module.imports.set(codeNameOf(item.exported), {
        file: target,
        name: codeNameOf(item.local),
      });
    }
  }
};

const collectImports = (
  file: string,
  n: CodeNode,
  module: ReleaseModule,
  known: Set<string>
) => {
  const spec = codeNameOf(n.source);
  const target = importedFileOf(file, spec, known) ?? spec;
  if (target.startsWith(HOST)) {
    module.links.push(target);
  }
  for (const item of codeItemsOf(n.specifiers)) {
    if (item.importKind !== "type") {
      module.imports.set(codeNameOf(item.local), {
        file: target,
        name: codeNameOf(item.imported) || "*",
      });
    }
  }
};

const moduleOf = (
  { file, source }: ReleaseSource,
  known: Set<string>
): ReleaseModule => {
  const parsed = parseCode(source, file);
  const body = codeItemsOf(parsed[0]?.body).map(unwrap);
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
      codeNameOf(codeItemsOf(n.arguments)[1]) === "run"
  );
  const action = nodeOf(codeItemsOf(run?.arguments)[3]);
  if (action) {
    module.declarations.set("@run", action);
  }
  module.declarations.set("@module", {
    body: body.flatMap((n) => {
      if (n.type === "VariableDeclaration") {
        return codeItemsOf(n.declarations)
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
};

const isCallable = (node: CodeNode | undefined) =>
  node?.type === "FunctionDeclaration" ||
  ["ArrowFunctionExpression", "FunctionExpression"].includes(
    nodeOf(node?.init)?.type ?? ""
  );

const dynamicBinding = (
  file: string,
  value: unknown,
  known: Set<string>
): Binding | undefined => {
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
  const spec = nodeOf(codeItemsOf(call.arguments)[0]);
  if (spec?.type !== "StringLiteral") {
    return;
  }
  return {
    file: importedFileOf(file, codeNameOf(spec), known) ?? codeNameOf(spec),
    name: "*",
  };
};

const initialCode = (value: unknown): unknown => {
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
};

export type { Binding, ReleaseModule, ReleaseSource };
export { dynamicBinding, HOST, isCallable, moduleOf };
