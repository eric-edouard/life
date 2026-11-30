import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { LIFE_CODE_DIR } from "@life/server/src/core/paths";

const { HTMLRewriter: HtmlReader } = globalThis as typeof globalThis & {
  HTMLRewriter: typeof HTMLRewriter;
};

const tapTarget = /static let tapTarget: CGFloat = (\d+)/;
const hitArea =
  /:where\(button,a\[href\]\)::before\{[^}]*width:max\(100%,var\(--tap-target\)\);height:max\(100%,var\(--tap-target\)\)/;
const largeGroups =
  /\[data-large-text\] :is\(\.answers\.xyn,\.two,\.xsgm\)\{[^}]*flex-direction:column/;
const largeLabels =
  /\[data-large-text\][^{]+\{[^}]*height:auto;[^}]*white-space:normal/;
const system = join(LIFE_CODE_DIR, "docs/design/system");
const {
  DraftBlock,
  ItemRow,
  LiveSettingsBlock,
  PhraseBlock,
  QuestionBlock,
  TableBlock,
  WhichPersonBlock,
} = await import(join(system, "index.js"));
const native = (file: string) =>
  readFileSync(
    join(
      LIFE_CODE_DIR,
      "apps/lifelog/apps/ios/Lifelog/DesignSystem",
      `${file}.swift`
    ),
    "utf8"
  );

function controls(html: string) {
  const seen: {
    role: string;
    name: string;
    state: string | null;
    disabled: boolean;
  }[] = [];
  let name = "";
  new HtmlReader()
    .on("button,a[href],[role=button]", {
      element(el) {
        const label = el.getAttribute("aria-label");
        name = "";
        const control = {
          disabled: el.hasAttribute("disabled"),
          name: "",
          role:
            el.getAttribute("role") ?? (el.tagName === "a" ? "link" : "button"),
          state:
            el.getAttribute("aria-expanded") ??
            el.getAttribute("aria-checked") ??
            el.getAttribute("aria-pressed"),
        };
        seen.push(control);
        el.onEndTag(() => {
          control.name = (label ?? name).trim();
        });
      },
      text(chunk) {
        name += chunk.text;
      },
    })
    .transform(html);
  for (const control of seen) {
    expect(control.name).not.toBe("");
  }
  return seen;
}

test("phrase and chat arrows have named actions on both surfaces", () => {
  expect(
    controls(PhraseBlock({ lang: "fr", mine: "Yes", text: "Oui" })).map((c) => [
      c.role,
      c.name,
    ])
  ).toEqual([
    ["button", "Say it"],
    ["button", "Show it"],
  ]);
  const draft = { channel: "mail", to: "Example" };
  expect(controls(DraftBlock(draft))).toEqual([]);
  expect(
    controls(
      DraftBlock({ ...draft, openUrl: "mailto:example@example.invalid" })
    ).map((c) => [c.role, c.name])
  ).toEqual([["link", "Open in Mail"]]);
  const phrase = native("PhraseBlock");
  for (const part of [
    "control(.speak, UICopy.say)",
    "voice.speak(phrase)",
    "control(.full, UICopy.show)",
    ".accessibilityLabel(label)",
  ]) {
    expect(phrase).toContain(part);
  }
  expect(native("DraftBlock")).toContain(
    ".accessibilityLabel(UICopy.openChat("
  );
});

test("switches and selections expose their values, and folding exposes expansion", () => {
  for (const value of [false, true]) {
    const [toggle] = controls(
      LiveSettingsBlock({ rows: [{ title: "Sample", value }] })
    );
    expect(toggle).toMatchObject({
      name: "Sample",
      role: "switch",
      state: String(value),
    });
    const [row] = controls(
      ItemRow({ card: { title: "Sample" }, isOpen: value, state: "needs_you" })
    );
    expect(row).toMatchObject({ role: "button", state: String(value) });
  }
  expect(
    controls(
      LiveSettingsBlock({
        rows: [{ title: "Mode", value: 1, values: ["One", "Two"] }],
      })
    ).map((c) => c.state)
  ).toEqual(["false", "true"]);
  const people = [
    { name: "One", ref: "one" },
    { name: "Two", ref: "two" },
  ];
  expect(
    controls(WhichPersonBlock({ people, picked: "two" })).map((c) => [
      c.disabled,
      c.state,
    ])
  ).toEqual([
    [true, "false"],
    [true, "true"],
  ]);
  expect(native("ThreadComponents")).toContain(
    'isOpen ? "Expanded" : "Collapsed"'
  );
  expect(native("Pieces")).toContain(
    '.accessibilityValue(isOn ? "On" : "Off")'
  );
  expect(native("Pieces")).toContain(".accessibilityAddTraits(.isToggle)");
  expect(native("AskComponents")).toContain(
    ".accessibilityAddTraits(choice == selection ? .isSelected : [])"
  );
  expect(native("AskParts")).toContain(".disabled(picked != nil)");
  expect(native("AskParts")).toContain(
    ".accessibilityAddTraits(picked == party.ref ? .isSelected : [])"
  );
});

test("questions preserve answer text and tables expose column headers", () => {
  const long = "An answer taking enough words to wrap onto more than one line";
  expect(
    controls(QuestionBlock({ answers: ["No", long], recommended: long })).map(
      (c) => c.name
    )
  ).toEqual(["No", long]);
  const headers: string[] = [];
  new HtmlReader()
    .on("table tr th", {
      text(c) {
        if (c.text) {
          headers.push(c.text);
        }
      },
    })
    .transform(
      TableBlock({ columns: ["Unit", "Count"], rows: [["Sample", "2"]] })
    );
  expect(headers).toEqual(["Unit", "Count"]);
});

test("the minimum hit area matches Swift; large answer groups stack and labels wrap", () => {
  const css = readFileSync(join(system, "system.css"), "utf8");
  const metrics = readFileSync(
    join(LIFE_CODE_DIR, "apps/lifelog/apps/ios/Shared/Metrics.swift"),
    "utf8"
  );
  const target = tapTarget.exec(metrics)?.[1];
  expect(target).toBe("44");
  expect(css).toContain(`--tap-target:${target}px`);
  expect(css).toMatch(hitArea);
  expect(css).toMatch(largeGroups);
  expect(css).toMatch(largeLabels);
  for (const name of ["QuestionBlock", "AskComponents"]) {
    expect(native(name)).toContain("size.isAccessibilitySize ? 1 : 2");
  }
  expect(native("Pieces")).toContain(
    "lineLimit(typeSize.isAccessibilitySize ? nil"
  );
  for (const name of ["ThreadComponents", "PhraseBlock"]) {
    expect(native(name)).toContain(
      "minWidth: Metrics.tapTarget, minHeight: Metrics.tapTarget"
    );
  }
});
