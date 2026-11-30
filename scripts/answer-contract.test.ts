import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { NEED_KINDS, Need, needsShownOf } from "@life/server/src/memory/needs";
import {
  BLOCKS,
  type BlockKind,
  parseBlock,
} from "@life/server/src/records/answer-blocks";
import {
  componentLinkOf,
  previewPropsOf,
  propsOf,
} from "../apps/design/src/shown-kind";
import notDesigned from "../docs/design/not-designed-yet.json";
import { answerViews, checkShownKind, readShownKindPages } from "./shown-kinds";

const GUIDE_INTERPOLATION = /\$\{BLOCK_GUIDE\}/;
const SWIFT_CATALOG = /public static let catalog = (\d+)/;
const NEED_BRANCH = /^ {4}case "(\w+)":/gm;
const BAD_HTML = /undefined|\[object Object\]/;
const APPEARANCE_CHOICES = /appear: \["Appearance", \[([^\]]+)\]\]/;
const NATIVE_APPEARANCE = /case auto =[^\n]+/;
const ANSWER_LINK =
  /case \("answer block", _\):\s+if let props = link.props, let block = LifeBlock\(kind: link.kind, json: props\)\s*\{\s+AnswerView\(parts: \[\.block\(block\)\]/;
const QUOTED = /"([^"]+)"/g;
const NATIVE_DEFAULTS = /static let all = \[([^\]]+)\]/;
const DESIGN_DEFAULTS = /const ALL = \[([^\]]+)\]/;
const NATIVE_KNOWN = /static let known = all \+ \[([^\]]+)\]/;
const DESIGN_SETTINGS = /const SETTINGS = \{([^}]+)\}/;
const LINK_CAP = /maxProps = (\d+) \* 1024/;
const read = (path: string) => readFileSync(path, "utf8");
const ios = "apps/lifelog/apps/ios/";
const app = `${ios}Lifelog/`;
const decoder = read(
  `${ios}Kit/Sources/LifeConnector/Thread/AnswerBlocks.swift`
);
const linkView = read(`${app}DesignSystem/ComponentLinkView.swift`);
const library = require("../docs/design/system/index.js") as Partial<
  Record<string, (props: unknown) => string>
>;
const pages = readShownKindPages();
const answerPages = pages.filter((p) => p.kind.startsWith("answer block: "));
const local = ["profile"];
const keys = Object.keys(BLOCKS);
const catalog = Number(
  /const CATALOG = (\d+)/.exec(
    read("apps/server/src/records/answer-blocks.ts")
  )?.[1]
);

test("registry, model guide wiring, Swift decoder, version and dispatch agree", () => {
  const branches = [
    ...decoder.matchAll(
      /^ {8}case "(\w+)":([\s\S]*?)(?=^ {8}(?:case |default:))/gm
    ),
  ];
  const cases = branches.map((m) => m[1]);
  for (const [, kind, branch] of branches) {
    expect(branch).toContain(
      `self = .${kind === "which_person" ? "whichPerson" : kind}(`
    );
  }
  expect(cases.sort()).toEqual([...keys, ...local].sort());
  expect(Object.keys(answerViews).sort()).toEqual([...keys, ...local].sort());
  expect(Number(SWIFT_CATALOG.exec(decoder)?.[1])).toBe(catalog);
  expect(catalog).toBeGreaterThan(0);
  const brief = read("apps/server/src/desk/main-session.ts");
  expect(brief).toContain("const BLOCK_GUIDE = Object.entries(BLOCKS)");
  expect(brief).toMatch(GUIDE_INTERPOLATION);
  for (const [kind, spec] of Object.entries(BLOCKS)) {
    const json = JSON.stringify(spec.example);
    expect(parseBlock({ json, kind }, catalog)).toEqual({
      body: spec.example,
      kind: kind as BlockKind,
    });
    expect(parseBlock({ json, kind }, spec.since - 1)).toEqual({
      error: "kind",
    });
  }
});

test("answer catalog points at the real Swift branch, library renderer and valid input", () => {
  expect(
    answerPages.map((p) => p.kind.slice("answer block: ".length)).sort()
  ).toEqual(keys.sort());
  for (const page of answerPages) {
    const kind = page.kind.slice("answer block: ".length);
    const view = answerViews[kind];
    expect(page.drawn).toBe(true);
    expect(checkShownKind(page.kind, page.example)).toEqual({
      issues: [],
      ok: true,
    });
    if (page.entry.component) {
      expect(page.entry.component).toBe(view);
      expect(typeof library[page.entry.component]).toBe("function");
    } else {
      expect(notDesigned[view as keyof typeof notDesigned]).toBeDefined();
    }
  }
  expect(linkView).toMatch(ANSWER_LINK);
  expect(read(`${app}Thread/AnswerView.swift`)).toContain(
    "case .block(let block): BlockView(block: block, actions: actions)"
  );
});

test("In code passes the same adapted card to both surfaces for every need with a sample", () => {
  for (const page of pages.filter(
    (p) => p.kind.startsWith("need kind:") && p.example !== undefined
  )) {
    expect(checkShownKind(page.kind, page.example).ok).toBe(true);
    const [wire] = needsShownOf([Need.parse(page.example)]);
    expect(page.wireExample).toEqual(wire);
    expect(checkShownKind(page.kind, page.example)).toMatchObject({
      ok: true,
      wireValue: wire,
    });
    const props = propsOf(page.kind, wire);
    expect(props).toMatchObject({
      draft: null,
      needs: [wire],
      ref: "dec_preview",
    });
    expect(wire?.line.length).toBeGreaterThan(0);
    expect(
      JSON.parse(
        new URL(componentLinkOf(page.kind, { props })).searchParams.get(
          "props"
        ) ?? "null"
      )
    ).toEqual(props);
  }
  const edited = checkShownKind("need kind: text", {
    kind: "text",
    text: "Edited reference",
  });
  expect(edited).toMatchObject({
    ok: true,
    wireValue: { line: "Edited reference" },
  });
  expect(checkShownKind("need kind: text", { kind: "text" }).ok).toBe(false);
  const source = read("apps/design/src/pages/in-code.tsx");
  expect(source).toContain("previewPropsOf(page.kind, wireValue)");
  expect(source).toContain("value={propsOf(page.kind, wireValue)}");
  expect(linkView).toContain('("need kind", _):');
  expect(linkView).toContain("ItemRow(");
  expect(read(`${app}Items/ItemRow.swift`)).toContain("return AskCard(");
});

test("every shown component has a registered renderer, valid sample and production route", () => {
  const routes: Record<string, [string, string]> = {
    "check group": ["AskCard", "Items/ItemRow.swift"],
    "decision line": ["SentLine", "Items/ItemRow.swift"],
    "edge state": ["EdgeView", "RootView.swift"],
    "item state": ["ItemRow", "Items/ItemsBlock.swift"],
    "main-session line": ["StepsLine", "Thread/ThreadView.swift"],
    "need kind": ["AskCard", "Items/ItemRow.swift"],
  };
  for (const page of pages) {
    const { component } = page.entry;
    if (!component) {
      continue;
    }
    expect(page.example).not.toBeUndefined();
    expect(checkShownKind(page.kind, page.example).ok).toBe(true);
    expect(typeof library[component]).toBe("function");
    const [list] = page.kind.split(": ");
    if (list !== "answer block") {
      const route = routes[list ?? ""];
      expect(route?.[0]).toBe(component);
      expect(read(app + route?.[1])).toContain(`${component}(`);
      expect(linkView).toContain(`("${list}", `);
      if (list === "edge state") {
        const state = page.kind.slice("edge state: ".length);
        expect(linkView).toContain(`"${state}": .${state}`);
      }
    }
    const props = propsOf(page.kind, page.wireExample ?? page.example);
    const link = new URL(componentLinkOf(page.kind, { props }));
    expect(decodeURIComponent(link.pathname.slice(1))).toBe(page.kind);
    expect(JSON.parse(link.searchParams.get("props") ?? "null")).toEqual(props);
    // The HTML sample is the wire input with only the shared preview adaptation.
    expect(
      library[component]?.(
        previewPropsOf(page.kind, page.wireExample ?? page.example)
      )
    ).not.toMatch(BAD_HTML);
  }
});

const settingsGaps = () => {
  const gaps: string[] = [];
  const settings = read("docs/design/system/Settings/LiveSettingsBlock.js");
  const nativeSettings = read(`${app}Settings/LiveSettingsBlock.swift`);
  const quoted = (s: string) =>
    [...s.matchAll(QUOTED)].map((m) => m[1] as string);
  const nativeDefaults = quoted(
    NATIVE_DEFAULTS.exec(nativeSettings)?.[1] ?? ""
  );
  const designDefaults = quoted(DESIGN_DEFAULTS.exec(settings)?.[1] ?? "");
  const nativeKnown = [
    ...nativeDefaults,
    ...quoted(NATIVE_KNOWN.exec(nativeSettings)?.[1] ?? ""),
  ];
  const designKnown = [
    ...(settings.match(DESIGN_SETTINGS)?.[1] ?? "").matchAll(/^ {2}(\w+):/gm),
  ].map((m) => m[1] as string);
  for (const key of nativeKnown.filter((k) => !designKnown.includes(k))) {
    gaps.push(`settings:swift-only:${key}`);
  }
  for (const key of designKnown.filter((k) => !nativeKnown.includes(k))) {
    gaps.push(`settings:library-only:${key}`);
  }
  expect(nativeDefaults.filter((k) => designDefaults.includes(k))).toEqual(
    designDefaults.filter((k) => nativeDefaults.includes(k))
  );
  expect(quoted(APPEARANCE_CHOICES.exec(settings)?.[1] ?? "")).toEqual(
    quoted(
      NATIVE_APPEARANCE.exec(read(`${app}Settings/AppearanceRow.swift`))?.[0] ??
        ""
    )
  );
  if (nativeDefaults.join() !== designDefaults.join()) {
    gaps.push("settings:defaults");
  }
  return gaps;
};

test("unsettled answer and catalog gaps are exact and may only shrink", () => {
  const gaps = settingsGaps();
  const add = (when: unknown, key: string) => {
    if (when) {
      gaps.push(key);
    }
  };

  add(
    answerPages.find(
      (p) => p.kind === "answer block: pictures" && !p.entry.component
    ),
    "pictures:library"
  );
  add(
    BLOCKS.pictures.guide.includes("file refs") &&
      read(`${app}Items/ItemsBlock.swift`).includes("life.parties.byRef[ref]"),
    "pictures:file-ref-meaning"
  );
  add(
    answerPages
      .find((p) => p.kind === "answer block: which_person")
      ?.entry.states?.some((s) => s.planned),
    "which_person:planned-scene"
  );
  add(
    read("docs/design/system/DesignSystem/DocumentBlock.js").includes(
      "kind.charAt"
    ) && !read(`${app}Thread/BlockViews.swift`).includes("kind: doc.kind"),
    "document:kind-and-paper"
  );
  add(
    read("docs/design/system/DesignSystem/DraftBlock.js").includes(
      'file.split("/")'
    ) &&
      read("apps/lifelog/fixtures/wire/life/read_inbox.json").includes(
        '"file": {'
      ),
    "draft:file-object"
  );
  add(
    linkView.includes("AnswerView(parts: [.block(block)]") &&
      read(`${app}Items/ItemsBlock.swift`).includes("life.ask($0)"),
    "items:debug-live-ref"
  );
  const maxTable = {
    columns: ["A", "B", "C", "D"],
    from: "life:obs_000000000001",
    rows: Array.from({ length: 40 }, () => new Array(4).fill("x".repeat(200))),
  };
  expect(BLOCKS.table.body.safeParse(maxTable).success).toBe(true);
  const cap =
    Number(
      LINK_CAP.exec(
        read(`${ios}Kit/Sources/LifeConnector/ComponentLink.swift`)
      )?.[1]
    ) * 1024;
  add(
    new TextEncoder().encode(JSON.stringify(maxTable)).length > cap,
    "link:table-over-props-cap"
  );
  const designNeeds = [
    ...read("docs/design/system/DesignSystem/AskCard.js").matchAll(NEED_BRANCH),
  ].map((m) => m[1]);
  for (const kind of NEED_KINDS.filter((key) => !designNeeds.includes(key))) {
    gaps.push(`needs:generic:${kind}`);
  }
  for (const page of pages.filter((p) => p.entry.component && !p.drawn)) {
    gaps.push(`coverage:${page.kind}`);
  }
  const file = "docs/design/answer-contract-exceptions.json";
  const exceptions = JSON.parse(read(file)) as Record<string, string>;
  expect(gaps.sort()).toEqual(Object.keys(exceptions).sort());
  expect(Object.values(exceptions).every(Boolean)).toBe(true);
  const base = Bun.spawnSync(["git", "show", `origin/main:${file}`]);
  if (base.success) {
    const previous = JSON.parse(base.stdout.toString()) as Record<
      string,
      string
    >;
    expect(Object.keys(exceptions).filter((key) => !(key in previous))).toEqual(
      []
    );
  }
});
