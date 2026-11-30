// Source-only comparison of the mirrored library and Swift view's inputs and named states.
// Private environment dependencies and computed properties are implementation, not inputs.
import { expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { LIFE_CODE_DIR } from "@life/server/src/core/paths";
import { repoFiles } from "@life/server/src/core/proc";

const SYSTEM = "docs/design/system";
const APP = "apps/lifelog/apps/ios/Lifelog";
const EXCEPTIONS = "docs/design/prop-differences.json";
const COMMA = /\s*,\s*/;
const RENDER = /export function render\(\s*(?:\{([^)]*)\}\s*\)|(\w+))/;
const COMPUTED = /^[^=]*\{/;
const EDGE_STATES = /const CLASS = \{([^}]+)\}/;
const PHASE_STATES = /const small = \{([\s\S]*?)\}\[phase\]/;
const COMPONENT = /^[A-Z]/;
const OBJECT_HELPER =
  /^export const (\w+) = \((\w+)\) => (?:\{\n[\s\S]*?^\};|[^\n]*)/gm;
const HEADER = /^(?:\/\/[^\n]*\n)+/;
const INPUTS = /^\/\/ Inputs: (.+)$/m;
const STATES = /^\/\/ States: (.+)$/m;
const read = (path: string) => readFileSync(join(LIFE_CODE_DIR, path), "utf8");
const camel = (name: string) =>
  name.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase());

// Same input, different spelling. A different data shape or missing input is a difference, not an alias.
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
function designInputs(source: string, shared = "") {
  const parameter = RENDER.exec(source);
  if (!parameter) {
    throw new Error("Unknown render signature");
  }
  if (parameter[1]) {
    return fields(parameter[1]);
  }
  const object = parameter[2] ?? "";
  const accessesOf = (code: string, name: string) =>
    [...code.matchAll(new RegExp(`\\b${name}\\s*\\??\\.(\\w+)`, "g"))].map(
      (m) => m[1] ?? ""
    );
  const accesses = accessesOf(source, object);
  const destructures = [
    ...source.matchAll(new RegExp(`\\{([^{}]+)\\}\\s*=\\s*${object}\\b`, "g")),
  ].flatMap((m) => fields(m[1] ?? ""));
  const helpers = [...source.matchAll(/const (\w+) = \(\{([^}]+)\}\) =>/g)]
    .filter((m) => source.includes(`${m[1]}(${object})`))
    .flatMap((m) => fields(m[2] ?? ""));
  const forwarded = [...shared.matchAll(OBJECT_HELPER)]
    .filter((m) => source.includes(`${m[1]}(${object})`))
    .flatMap((m) => accessesOf(m[0], m[2] ?? ""));
  // ItemsBlock accepts either a wire array or a rows object.
  return accesses.includes("map")
    ? [object, ...accesses.filter((field) => field !== "map")]
    : [...accesses, ...destructures, ...helpers, ...forwarded];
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
      /^ {4}(?:(?:@State|@Binding|@ViewBuilder) )?(?:(private) )?(?:let|var) (\w+)\s*([^\n]*)/gm
    ),
  ]
    .filter((m) => !(m[1] || COMPUTED.test(m[3] ?? "")))
    .map((m) => m[2] ?? "");
  const initializers = [
    ...view.matchAll(/^ {4}init[?!]?\(([\s\S]*?)\)\s*(?:throws\s*)?\{/gm),
  ];
  // An explicit initializer defines the caller contract, not its backing storage.
  return initializers.length
    ? initializers.flatMap((m) =>
        [...(m[1] ?? "").matchAll(/(?:^|,)\s*(?:\w+\s+)?(\w+)\s*:/g)].map(
          (p) => p[1] ?? ""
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
const ENUM_CASE = /(?:^|\n)\s*case\s+([a-zA-Z]\w*[^\n]*)/g;

function enumBody(source: string, name: string) {
  return new RegExp(
    `\\benum ${name}\\b[^\\n{]*\\{([\\s\\S]*?)(?:^\\s{0,4}\\}|\\})`,
    "m"
  ).exec(source)?.[1];
}

function swiftStates(source: string, view: string, states: string[]) {
  // A drawn state can be derived; only a caller-supplied enum contributes input payloads.
  const inputs = new Set(swiftInputs(view));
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
    const body = enumBody(shared ? read(shared) : source, name);
    if (body === undefined) {
      // A scalar state (e.g. a Bool) has its input name, not cases. Unknown enum types must be located.
      expect({
        known: ["Bool", "Double", "Int", "String"].includes(name),
        name,
        property,
      }).toEqual({ known: true, name, property });
      return [];
    }
    return [...body.matchAll(ENUM_CASE)].flatMap((entry) => {
      const declaration = entry[1] ?? "";
      const payload = [...declaration.matchAll(/\b(\w+)\s*:/g)].map(
        (p) => p[1] ?? ""
      );
      const cases = names(declaration.replace(/\([^)]*\)/g, "")).map(
        (state) => `${property}.${state.trim()}`
      );
      return inputs.has(property) ? [...cases, ...payload] : cases;
    });
  });
}

// The existing JS state forms: comparisons, switch cases, and the state-keyed lookup tables.
function designStates(source: string, type: string) {
  const property = type === "SentLine" ? "phase" : "state";
  const comparisons = [...source.matchAll(/\bstate\s*===\s*"([\w]+)"/g)];
  const cases = [...source.matchAll(/case "([\w]+)":/g)];
  const table = type === "EdgeView" ? EDGE_STATES : PHASE_STATES;
  const keys = [
    ...(table.exec(source)?.[1] ?? "").matchAll(/(?:^|,|\n)\s*(\w+):/g),
  ];
  const used =
    type === "ItemRow" ? [...comparisons, ...cases] : [...comparisons, ...keys];
  return used.map((m) => `${property}.${m[1]}`);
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
    designInputs(
      "export function render({ hooks = {}, title, isOpen = false }) {}"
    )
  ).toEqual(["hooks", "title", "isOpen"]);
  expect(
    designInputs(
      "const detail = ({ extra }) => extra; export function render(props) { return detail(props) + props.title; }"
    )
  ).toEqual(["title", "extra"]);
  expect(
    swiftInputs(
      viewOf(
        `struct Example: View {
    let title: String
    let backing: String
    @State private var isOpen = false
    @Environment(Thing.self) private var thing
    init(title: String, extra: Bool) {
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
    swiftInputs(`
    let title: String
    @Binding var choice: String
    @State private var isOpen = false
    private var words = ""
    var computed: String { title }
    @Environment(Thing.self) private var thing
`)
  ).toEqual(["title", "choice"]);
  expect(
    designInputs(
      "export function render(card) { return whoOf(card) + card.title; }",
      "export const whoOf = (value) => value?.head?.name;\nexport const other = (value) => value.unused;"
    )
  ).toEqual(["title", "head"]);
  const stateView = `
    enum Phase { case ready, active(progress: Double) }
    private var phase: Phase { .ready }
`;
  expect(swiftInputs(stateView)).toEqual([]);
  expect(swiftStates(stateView, stateView, ["phase.ready"])).toEqual([
    "phase.ready",
    "phase.active",
  ]);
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

test("library and Swift inputs and named states match, except the exact known differences", () => {
  const shared = read(`${SYSTEM}/parts.js`);
  const differences = repoFiles(LIFE_CODE_DIR, [SYSTEM], [".js"])
    .filter((f) => COMPONENT.test(basename(f)))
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
      const documented = names(header.match(INPUTS)?.[1] ?? "");
      const inputs = [...new Set(designInputs(source, shared))].sort();
      expect({ inputs, type }).toEqual({ inputs: documented.sort(), type });
      const states = names(header.match(STATES)?.[1] ?? "");
      expect({
        type,
        undocumentedStates: designStates(source, type).filter(
          (n) => !states.includes(n)
        ),
      }).toEqual({ type, undocumentedStates: [] });
      const swiftSource = read(swift);
      const view = viewOf(swiftSource, type);
      return differencesOf(
        type,
        [...inputs, ...states],
        [...swiftInputs(view), ...swiftStates(swiftSource, view, states)]
      ).map((difference) => `${relative}:${difference}`);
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
