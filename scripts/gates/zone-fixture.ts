import {
  codeNameOf,
  importedFileOf,
  nodeOf,
  parseCode,
  readGateCode,
} from "@life/server/src/test-data/architecture-gate";

export function importsOf(source: string, file: string) {
  return parseCode(source, file).flatMap((node) => {
    if (IMPORT_NODE.test(node.type) && node.source) {
      return [codeNameOf(node.source)];
    }
    if (node.type === "ImportExpression") {
      return [codeNameOf(node.source)];
    }
    if (node.type === "TSImportType") {
      return [codeNameOf(node.argument)];
    }
    if (
      node.type === "CallExpression" &&
      (nodeOf(node.callee)?.type === "Import" ||
        codeNameOf(node.callee) === "require")
    ) {
      return [codeNameOf((node.arguments as unknown[])[0])];
    }
    return [];
  });
}
export function cyclesOf(edges: Map<string, string[]>) {
  const indices = new Map<string, number>();
  const low = new Map<string, number>();
  const stack: string[] = [];
  const active = new Set<string>();
  const cycles: string[][] = [];
  let index = 0;
  const visit = (file: string) => {
    indices.set(file, index);
    low.set(file, index);
    index += 1;
    stack.push(file);
    active.add(file);
    for (const to of edges.get(file) ?? []) {
      if (!indices.has(to)) {
        visit(to);
        low.set(file, Math.min(low.get(file) as number, low.get(to) as number));
      } else if (active.has(to)) {
        low.set(
          file,
          Math.min(low.get(file) as number, indices.get(to) as number)
        );
      }
    }
    if (low.get(file) !== indices.get(file)) {
      return;
    }
    const component: string[] = [];
    let member: string;
    do {
      member = stack.pop() as string;
      active.delete(member);
      component.push(member);
    } while (member !== file);
    if (component.length > 1 || edges.get(file)?.includes(file)) {
      const inComponent = new Set(component);
      cycles.push(
        component
          .flatMap((from) =>
            (edges.get(from) ?? [])
              .filter((to) => inComponent.has(to))
              .map((to) => `${from} -> ${to}`)
          )
          .toSorted()
      );
    }
  };
  for (const file of edges.keys()) {
    if (!indices.has(file)) {
      visit(file);
    }
  }
  return cycles.toSorted((a, b) => (a[0] ?? "").localeCompare(b[0] ?? ""));
}
export function cyclesIn(dirs: string[]) {
  const code = readGateCode(dirs);
  const known = new Set(code.map(({ file }) => file));
  return cyclesOf(
    new Map(
      code.map(({ file, source }) => [
        file,
        importsOf(source, file).flatMap(
          (spec) => importedFileOf(file, spec, known) ?? []
        ),
      ])
    )
  );
}
const IMPORT_NODE =
  /^(ImportDeclaration|ExportNamedDeclaration|ExportAllDeclaration)$/;
