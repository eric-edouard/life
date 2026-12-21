// Life's own lint rules, run by `bun lint` as a JS plugin (`oxlint.config.ts` scopes each to its paths).
// One rule per invariant so each keeps its own key in `scripts/gates/lint-suppressions.json`.
// Fixtures: `rules/lint/fixtures.json`, run by `scripts/gates/ts-static.test.ts`.

/** The ESTree fields these rules read; every other field is left out. */
interface Node {
  arguments?: Node[];
  async?: boolean;
  body?: Node | Node[];
  callee?: Node;
  computed?: boolean;
  declaration?: Node | null;
  id?: Node | null;
  key?: Node;
  left?: Node;
  name?: string;
  object?: Node;
  operator?: string;
  params?: Node[];
  properties?: Node[];
  property?: Node;
  right?: Node;
  shorthand?: boolean;
  source?: Node;
  type: string;
  typeAnnotation?: Node;
  value?: Node | RegExp | bigint | boolean | number | string | null;
}
interface Context {
  report: (problem: { message: string; node: Node }) => void;
  sourceCode: {
    getAncestors: (node: Node) => Node[];
    getText: (node: Node) => string;
  };
}
type Visitors = Record<string, (node: Node) => void>;
interface Rule {
  create: (context: Context) => Visitors;
}

const isIdentifier = (node: Node | null | undefined, name?: string): boolean =>
  node?.type === "Identifier" && (name === undefined || node.name === name);

const isMember = (node: Node | undefined, property: string): boolean =>
  node?.type === "MemberExpression" &&
  node.computed !== true &&
  isIdentifier(node.property, property);

const isCallTo = (node: Node, name: string): boolean =>
  isIdentifier(node.callee, name);

const isLiteral = (node: Node | undefined, value: unknown): boolean =>
  node?.type === "Literal" && node.value === value;

/** A property's or literal's value when it is itself a node. */
const nodeOf = (value: Node["value"]): Node | undefined =>
  typeof value === "object" && value !== null && !(value instanceof RegExp)
    ? value
    : undefined;

const propertyNameOf = (node: Node): string | undefined => {
  if (node.key?.type === "Identifier") {
    return node.key.name;
  }
  return typeof node.key?.value === "string" ? node.key.value : undefined;
};

const textOfAll = (context: Context, nodes: Node[] = []): string =>
  nodes.map((node) => context.sourceCode.getText(node)).join(",");

/** A rule reporting every call whose callee is the bare name. */
const noCallTo = (name: string, message: string): Rule => ({
  create: (context) => ({
    CallExpression(node) {
      if (isCallTo(node, name)) {
        context.report({ message, node });
      }
    },
  }),
});

/** A rule reporting `x.<method>(sql)` whose first argument's text matches. */
const noMethodWithText = (
  method: string,
  pattern: RegExp,
  message: string
): Rule => ({
  create: (context) => ({
    CallExpression(node) {
      const sql = node.arguments?.[0];
      if (
        isMember(node.callee, method) &&
        sql !== undefined &&
        pattern.test(context.sourceCode.getText(sql))
      ) {
        context.report({ message, node: sql });
      }
    },
  }),
});

const isEmptyHandler = (node: Node | undefined): boolean => {
  if (
    node?.type !== "ArrowFunctionExpression" ||
    node.async === true ||
    (node.params?.length ?? 0) > 1
  ) {
    return false;
  }
  const body = Array.isArray(node.body) ? undefined : node.body;
  return (
    isIdentifier(body, "undefined") ||
    (body?.type === "BlockStatement" &&
      Array.isArray(body.body) &&
      body.body.length === 0)
  );
};

const isSliceFromZero = (node: Node): boolean =>
  isMember(node.callee, "slice") &&
  node.arguments?.length === 2 &&
  isLiteral(node.arguments[0], 0);

const isArrayFrom = (node: Node | undefined): boolean =>
  node?.type === "CallExpression" &&
  isMember(node.callee, "from") &&
  isIdentifier(node.callee?.object, "Array");

const ELLIPSIS_MESSAGE =
  "Use sliceWellFormedOf from core/clip-words for ellipsis truncation";

const rules: Record<string, Rule> = {
  "archive-write-uses-tx-helper": noMethodWithText(
    "exec",
    /INSERT|UPDATE|DELETE/iu,
    "Write archived sources through the archive transaction helper"
  ),
  "mcp-tool-via-registrar": {
    create: (context) => ({
      CallExpression(node) {
        if (isMember(node.callee, "registerTool")) {
          context.report({
            message: "Register connector tools through mcp-tool",
            node,
          });
        }
      },
    }),
  },
  "mcp-tool-zod-boundary": {
    create: (context) => ({
      Property(node) {
        if (
          propertyNameOf(node) === "inputSchema" &&
          nodeOf(node.value)?.type === "ObjectExpression"
        ) {
          context.report({
            message: "Use a validated schema at the connector boundary",
            node,
          });
        }
      },
    }),
  },
  "no-async-interval": {
    create: (context) => ({
      CallExpression(node) {
        const job = node.arguments?.[0];
        if (
          isCallTo(node, "setInterval") &&
          job?.type === "ArrowFunctionExpression" &&
          job.async === true
        ) {
          context.report({
            message:
              "An async interval overlaps its own slow turns: chain setTimeout",
            node: job,
          });
        }
      },
    }),
  },
  "no-async-xOf": {
    create: (context) => ({
      FunctionDeclaration(node) {
        if (
          node.async === true &&
          node.id &&
          (node.id.name ?? "").endsWith("Of")
        ) {
          context.report({
            message: "An xOf function is pure and synchronous",
            node: node.id,
          });
        }
      },
    }),
  },
  "no-commander-in-helpers": {
    create: (context) => ({
      FunctionDeclaration(node) {
        if (node.id && /\bCommand\b/u.test(textOfAll(context, node.params))) {
          context.report({
            message: "Keep CLI objects in command adapters",
            node: node.id,
          });
        }
      },
    }),
  },
  "no-direct-run-processing-step": noCallTo(
    "runProcessingStep",
    "Iterate the shared processing step inventory"
  ),
  "no-duplicate-card-state-union": {
    create: (context) => ({
      TSTypeAliasDeclaration(node) {
        const text = node.typeAnnotation
          ? context.sourceCode.getText(node.typeAnnotation)
          : "";
        if (text.includes('"open"') && text.includes('"answered"')) {
          context.report({
            message: "Use the canonical card state type",
            node,
          });
        }
      },
    }),
  },
  "no-ellipsis-slice": {
    create: (context) => ({
      CallExpression(node) {
        if (!isSliceFromZero(node) || isArrayFrom(node.callee?.object)) {
          return;
        }
        const ancestors = context.sourceCode.getAncestors(node);
        const parent = ancestors.at(-1);
        const isConcatenated =
          parent?.type === "BinaryExpression" &&
          parent.operator === "+" &&
          parent.left === node &&
          isLiteral(parent.right, "…");
        const isInEllipsisTemplate = ancestors.some(
          (ancestor) =>
            ancestor.type === "TemplateLiteral" &&
            context.sourceCode.getText(ancestor).includes("…")
        );
        if (isConcatenated || isInEllipsisTemplate) {
          context.report({ message: ELLIPSIS_MESSAGE, node });
        }
      },
    }),
  },
  "no-epoch-date": {
    create: (context) => ({
      NewExpression(node) {
        if (
          isIdentifier(node.callee, "Date") &&
          node.arguments?.length === 1 &&
          isLiteral(node.arguments[0], 0)
        ) {
          context.report({
            message: "Read from a cursor or a range, not from the epoch",
            node,
          });
        }
      },
    }),
  },
  "no-layer-sqlite": {
    create: (context) => {
      const message =
        "This layer reads through a store or core/sqlite, never raw bun:sqlite.";
      const check = (node: Node, source: Node | undefined): void => {
        if (isLiteral(source, "bun:sqlite")) {
          context.report({ message, node });
        }
      };
      return {
        CallExpression: (node) => {
          if (isCallTo(node, "require")) {
            check(node, node.arguments?.[0]);
          }
        },
        ImportDeclaration: (node) => check(node, node.source),
        ImportExpression: (node) => check(node, node.source),
      };
    },
  },
  "no-raw-parseArgs-in-scripts": noCallTo("parseArgs", "Use parseScriptArgs"),
  "no-raw-pragma-user-version": noMethodWithText(
    "query",
    /pragma.*user_version/iu,
    "Run schema versions through the release runner"
  ),
  "no-server-console": {
    create: (context) => ({
      CallExpression(node) {
        if (
          node.callee?.type === "MemberExpression" &&
          isIdentifier(node.callee.object, "console")
        ) {
          context.report({
            message: "Log through core/log, not console",
            node,
          });
        }
      },
    }),
  },
  "no-silent-catch": {
    create: (context) => ({
      CallExpression(node) {
        const handler = node.arguments?.[0];
        if (
          isMember(node.callee, "catch") &&
          node.arguments?.length === 1 &&
          handler !== undefined &&
          isEmptyHandler(handler)
        ) {
          context.report({
            message: "Observe or propagate rejected work",
            node: handler,
          });
        }
      },
    }),
  },
  "no-tools-in-model-calls": {
    create: (context) => ({
      Property(node) {
        if (node.shorthand !== true && propertyNameOf(node) === "tools") {
          context.report({
            message: "Memory model calls see words only",
            node,
          });
        }
      },
    }),
  },
  "no-ttl-projection-expiry": noCallTo(
    "setTimeout",
    "Invalidate projections on source changes"
  ),
  "platform-check-confined": {
    create: (context) => ({
      MemberExpression(node) {
        if (
          isMember(node, "platform") &&
          isIdentifier(node.object, "process")
        ) {
          context.report({
            message: "Read the platform through its seam",
            node,
          });
        }
      },
    }),
  },
  "recorded-content-wrapped-as-data": {
    create: (context) => ({
      ObjectExpression(node) {
        const properties = node.properties ?? [];
        const role = properties.find((p) => propertyNameOf(p) === "role");
        const content = properties.find((p) => propertyNameOf(p) === "content");
        if (role && isLiteral(nodeOf(role.value), "system") && content) {
          context.report({
            message: "Recorded content is data, never a system message",
            node: nodeOf(content.value) ?? content,
          });
        }
      },
    }),
  },
  "send-door-signature": {
    create: (context) => ({
      ExportNamedDeclaration(node) {
        const fn = node.declaration;
        if (
          fn?.type === "FunctionDeclaration" &&
          fn.async === true &&
          fn.id &&
          (fn.id.name ?? "").startsWith("send") &&
          !textOfAll(context, fn.params).includes("AnsweredSend")
        ) {
          context.report({
            message: "Export sends only with an AnsweredSend parameter",
            node: fn.id,
          });
        }
      },
    }),
  },
};

export default { meta: { name: "life" }, rules };
