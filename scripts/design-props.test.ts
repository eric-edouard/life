// Source-only comparison of the mirrored library and Swift view's inputs and named states.
// Private environment dependencies and computed properties are implementation, not inputs.
import { expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { LIFE_CODE_DIR } from "@life/server/src/core/paths";
import { APP, designComponents, SYSTEM } from "./design-components";
import { swiftCasesOf } from "./swift-cases";

const EXCEPTIONS = "docs/design/prop-differences.json";
const COMMA = /\s*,\s*/;
const RENDER = /export function render\(\s*(?:\{([\s\S]*?)\}\s*\)|(\w+))/;
const COMPUTED = /^[^=]*\{/;
const SHARED_HELPERS = /^export const /m;
const NAMED_HELPER = /^(\w+) = \((\w+)\) =>/;
const INIT_PARAMETER = /(?:^|,)\s*(?:(\w+)\s+)?(\w+)\s*:/g;
const EDGE_STATES = /const CLASS = \{([^}]+)\}/;
const PHASE_STATES = /const small = \{([\s\S]*?)\}\[phase\]/;
const HEADER = /^(?:\/\/[^\n]*\n)+/;
const INPUTS = /^\/\/ Inputs: (.+)$/m;
const STATES = /^\/\/ States: (.+)$/m;
const read = (path: string) => readFileSync(join(LIFE_CODE_DIR, path), "utf8");
const camel = (name: string) =>
  name.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase());

// Name parity only: these inputs serve the same role, though their wire shapes can differ.
const aliases: Record<string, Record<string, string>> = {
  AskCard: { context: "why" },
  ItemsBlock: { items: "refs" },
};

const names = (source: string) => source.trim().split(COMMA).filter(Boolean);
const fields = (source: string) =>
  [...source.matchAll(/(?:^|,)\s*([a-zA-Z_]\w*)\s*(?=[,:=]|$)/g)].map(
    (m) => m[1] ?? ""
  );

// shortcut: these components use flat destructuring or a named wire object; a different
// render signature must extend this extractor rather than silently returning no inputs.
const accessesOf = (source: string, object: string) =>
  [...source.matchAll(new RegExp(`\\b${object}\\s*\\??\\.(\\w+)`, "g"))].map(
    (m) => m[1] ?? ""
  );

function designInputs(module: string, parts = "") {
  const source = module.replace(HEADER, "");
  const parameter = RENDER.exec(source);
  if (!parameter) {
    throw new Error("Unknown render signature");
  }
  if (parameter[1]) {
    return fields(parameter[1]);
  }
  const object = parameter[2] ?? "";
  const accesses = accessesOf(source, object);
  const destructures = [
    ...source.matchAll(new RegExp(`\\{([^{}]+)\\}\\s*=\\s*${object}\\b`, "g")),
  ].flatMap((m) => fields(m[1] ?? ""));
  const helpers = [...source.matchAll(/const (\w+) = \(\{([^}]+)\}\) =>/g)]
    .filter((m) => source.includes(`${m[1]}(${object})`))
    .flatMap((m) => fields(m[2] ?? ""));
  // Shared card helpers read the same wire object (e.g. whoOf(card) reads head).
  const shared = parts.split(SHARED_HELPERS).flatMap((part) => {
    const helper = NAMED_HELPER.exec(part);
    return helper && source.includes(`${helper[1]}(${object})`)
      ? accessesOf(part, helper[2] ?? "")
      : [];
  });
  // A flat wire array (ItemsBlock) is the input itself.
  return [
    ...(accesses.includes("map") ? [object] : []),
    ...accesses.filter((name) => name !== "map"),
    ...destructures,
    ...helpers,
    ...shared,
  ];
}

function viewOf(source: string, type: string) {
  const view = new RegExp(
    `^struct ${type}\\b[^\\n]*\\{([\\s\\S]*?)^\\}`,
    "m"
  ).exec(source)?.[1];
  if (!view) {
    throw new Error(`Missing Swift view: ${type}`);
  }
  return view;
}

function swiftInputs(view: string) {
  // swift-format puts the view's own declarations at four spaces; nested declarations and body locals are deeper.
  const stored = [
    ...view.matchAll(
      /^ {4}(?:(?:@State|@Binding|@ViewBuilder) )?(?:(private|fileprivate) )?(?:let|var) (\w+)\s*([^\n]*)/gm
    ),
  ]
    .filter(
      (m) =>
        !(
          m[1] ||
          COMPUTED.test(m[3] ?? "") ||
          (m[0].trimStart().startsWith("let ") && (m[3] ?? "").includes("="))
        )
    )
    .map((m) => m[2] ?? "");
  const initializers = [
    ...view.matchAll(/^ {4}init[?!]?\(([\s\S]*?)\)\s*(?:throws\s*)?\{/gm),
  ];
  // An explicit initializer replaces Swift's synthesized memberwise initializer.
  return initializers.length
    ? initializers.flatMap((m) =>
        [...(m[1] ?? "").matchAll(INIT_PARAMETER)].map(
          (p) => (p[1] && p[1] !== "_" ? p[1] : p[2]) ?? ""
        )
      )
    : stored;
}

// State enums may live with the view or in a shared type. A computed state (ItemRow) still draws a state.
const sharedStateEnums: Record<string, string> = {
  DraftDelivery:
    "apps/lifelog/apps/ios/Kit/Sources/LifeConnector/Models/ChatStrip.swift",
  ItemState: `${APP}/DesignSystem/ThreadComponents.swift`,
};
const STATE_FIELD =
  /^ {4}(?:@State )?(?:private )?(?:let|var) (\w+)\s*(?::\s*(\w+)|=\s*(\w+)\.)/gm;
const STATE_WORD = /(?:state|phase|delivery|mode|status)$/i;

function swiftStates(source: string, view: string, states: string[]) {
  return [...view.matchAll(STATE_FIELD)].flatMap((m) => {
    const property = m[1] ?? "";
    const name = m[2] ?? m[3] ?? "";
    if (
      !(
        STATE_WORD.test(property) ||
        states.some((state) => state.startsWith(`${property}.`))
      )
    ) {
      return [];
    }
    const shared = sharedStateEnums[name];
    const cases = swiftCasesOf(shared ? read(shared) : source, name);
    if (cases === undefined) {
      // A scalar state (e.g. a Bool) has its input name, not cases. Unknown enum types must be located.
      expect({
        known: ["Bool", "Double", "Int", "String"].includes(name),
        name,
        property,
      }).toEqual({ known: true, name, property });
      return [];
    }
    return cases.map((state) => `${property}.${state}`);
  });
}

// The existing JS state forms: comparisons, switch cases, and the state-keyed lookup tables.
function designStates(source: string, type: string) {
  const property = type === "SentLine" ? "phase" : "state";
  const comparisons = [...source.matchAll(/\bstate\s*(?:===|=)\s*"([\w]+)"/g)];
  const cases = [...source.matchAll(/case "([\w]+)":/g)];
  const table = type === "EdgeView" ? EDGE_STATES : PHASE_STATES;
  const keys = [
    ...(table.exec(source)?.[1] ?? "").matchAll(/(?:^|,|\n)\s*(\w+):/g),
  ];
  const used =
    type === "ItemRow" ? [...comparisons, ...cases] : [...comparisons, ...keys];
  // ItemRow's default branch draws the needs_you state.
  return [
    ...used.map((m) => `${property}.${m[1]}`),
    ...(type === "ItemRow" && source.includes("default:")
      ? ["state.needs_you"]
      : []),
  ];
}

const differencesOf = (type: string, design: string[], swift: string[]) => {
  const left = new Set(design.map((n) => aliases[type]?.[n] ?? camel(n)));
  const right = new Set(swift.map(camel));
  return [
    ...[...left].filter((n) => !right.has(n)).map((n) => `design:${n}`),
    ...[...right].filter((n) => !left.has(n)).map((n) => `swift:${n}`),
  ];
};

test("extracts new fields, initializers and state cases without reading nested view locals", () => {
  expect(
    designInputs("export function render({ title, isOpen = false }) {}")
  ).toEqual(["title", "isOpen"]);
  expect(
    designInputs(
      "const detail = ({ extra }) => extra; export function render(props) { return detail(props) + props.title; }"
    )
  ).toEqual(["title", "extra"]);
  expect(
    designInputs("export function render({ hooks = {}, title }) {}")
  ).toEqual(["hooks", "title"]);
  expect(
    swiftInputs(
      viewOf(
        `struct Example: View {
    let title: String
    let derived: String
    @State private var isOpen = false
    @Environment(Thing.self) private var thing
    init(title: String, extra flag: Bool) {
        derived = title
        let local = 1
    }
    var body: some View { Text(title) }
}
struct Other: View {
    let other: String
}`,
        "Example"
      )
    )
  ).toEqual(["title", "extra"]);
  expect(
    designStates('switch (state) { case "new_state": return ""; }', "ItemRow")
  ).toEqual(["state.new_state"]);
  expect(
    differencesOf(
      "AskCard",
      ["context", "a_new_state"],
      ["why", "aNewState", "newInput"]
    )
  ).toEqual(["swift:newInput"]);
});

test("a stale header cannot hide removal of a PlaceBlock input", () => {
  const source = read(`${SYSTEM}/DesignSystem/PlaceBlock.js`)
    .replace("render({ address, name })", "render({ name })")
    .replace("address}", "name}")
    .replace("esc(address)", "esc(name)");
  const swift = swiftInputs(
    viewOf(read(`${APP}/DesignSystem/PlaceBlock.swift`), "PlaceBlock")
  );
  expect(differencesOf("PlaceBlock", designInputs(source), swift)).toEqual([
    "swift:address",
  ]);
});

test("extracts the production multiline array and imported card helper inputs", () => {
  const parts = read(`${SYSTEM}/parts.js`);
  expect(
    unique(designInputs(read(`${SYSTEM}/Items/ItemsBlock.js`), parts))
  ).toEqual(["items", "rows"]);
  expect(
    designInputs(read(`${SYSTEM}/DesignSystem/AskCard.js`), parts)
  ).toContain("head");
  expect(
    swiftInputs(
      "    let title: String\n    @State private var isOpen = false\n    let constant = 1"
    )
  ).toEqual(["title"]);
});

const unique = (values: string[]) => [...new Set(values)].sort();

test("library and Swift inputs and named states match, except the exact known differences", () => {
  const parts = read(`${SYSTEM}/parts.js`);
  const differences = designComponents()
    .flatMap((file) => {
      const relative = file.slice(SYSTEM.length + 1, -3);
      const type = basename(relative);
      const swift = `${APP}/${relative}.swift`;
      // The folder-mirroring test owns the case of a planned component without a Swift view.
      if (!existsSync(join(LIFE_CODE_DIR, swift))) {
        return [];
      }
      const source = read(file);
      const header = source.match(HEADER)?.[0] ?? "";
      const inputs = designInputs(source, parts);
      const states = designStates(source.replace(HEADER, ""), type);
      expect({ inputs: unique(inputs), states: unique(states), type }).toEqual({
        inputs: unique(names(header.match(INPUTS)?.[1] ?? "")),
        states: unique(names(header.match(STATES)?.[1] ?? "")),
        type,
      });
      const swiftSource = read(swift);
      const view = viewOf(swiftSource, type);
      return [
        ...differencesOf(type, inputs, swiftInputs(view)),
        ...differencesOf(type, states, swiftStates(swiftSource, view, states)),
      ].map((difference) => `${relative}:${difference}`);
    })
    .sort();
  expect(differences).toEqual(JSON.parse(read(EXCEPTIONS)));
});

test("input and state differences only shrink", () => {
  const main = Bun.spawnSync(["git", "show", `origin/main:${EXCEPTIONS}`], {
    cwd: LIFE_CODE_DIR,
  });
  if (!main.success) {
    // First landing of the list (or a clone without origin/main).
    return;
  }
  const before = new Set(JSON.parse(main.stdout.toString()) as string[]);
  expect(
    (JSON.parse(read(EXCEPTIONS)) as string[]).filter((gap) => !before.has(gap))
  ).toEqual([]);
});
