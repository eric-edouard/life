import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import lifeCatalog from "../../../lifelog/apps/ios/Kit/Sources/LifeConnector/Resources/life-catalog.json";
import { LIFE_CODE_DIR } from "../core/paths";
import { BLOCKS } from "./answer-blocks";
import {
  A2UI_COMPONENTS,
  A2UINode,
  BLOCKS_VERSION,
  bundledCatalog,
  type CatalogEntry,
  type Components,
  componentsProblem,
} from "./design-catalog";

const place = () => bundledCatalog.components.place as CatalogEntry;

test("the bundled A2UI catalog arranges answer blocks, and its params and example match the block", () => {
  expect(bundledCatalog.blocks).toBe(BLOCKS_VERSION);
  for (const name of Object.keys(bundledCatalog.components)) {
    expect(Object.hasOwn(BLOCKS, name)).toBe(true);
    const entry = bundledCatalog.components[name] as CatalogEntry;
    expect(entry.params).toBeDefined();
    expect(entry.example).toBeDefined();
    expect(entry.a2ui.some((node) => node.id === "root")).toBe(true);
  }
  const block = BLOCKS.place;
  expect(Object.keys(place().params).sort()).toEqual(
    Object.keys(block.body.shape).sort()
  );
  expect(place().example).toEqual(block.example);
});

test("life-catalog.json enforces semantic tokens only, no draft/send surface, and 100% Swift catalog parity", () => {
  const forbiddenProps = new Set([
    "background",
    "color",
    "colour",
    "fontSize",
    "fontWeight",
    "hex",
    "margin",
    "padding",
    "radius",
    "style",
  ]);
  expect(A2UI_COMPONENTS).not.toContain("Draft");
  expect(A2UI_COMPONENTS).not.toContain("Send");
  const swift = readFileSync(
    join(
      LIFE_CODE_DIR,
      "apps/lifelog/apps/ios/Lifelog/DesignSystem/Blocks/CatalogComponent.swift"
    ),
    "utf8"
  );
  for (const [name, def] of Object.entries(lifeCatalog.components)) {
    expect(swift).toContain(`"${name}"`);
    if ("properties" in def && def.properties) {
      for (const prop of Object.keys(def.properties)) {
        expect(forbiddenProps.has(prop)).toBe(false);
      }
    }
  }
});

test("a catalog is refused for undeclared paths, missing roots, dangling children, or unknown block kinds", () => {
  expect(componentsProblem({ place: place() })).toBeUndefined();
  const withA2UI = (a2ui: unknown): Components => ({
    place: { ...place(), a2ui: a2ui as CatalogEntry["a2ui"] },
  });
  expect(
    componentsProblem(
      withA2UI([
        { component: "Text", id: "root", text: { "@path": "/nowhere" } },
      ])
    )
  ).toContain("does not declare");
  expect(
    componentsProblem({ place: { ...place(), example: { address: "x" } } })
  ).toContain("no name");
  expect(
    componentsProblem(
      withA2UI([
        { component: "Text", id: "notRoot", text: { "@path": "/name" } },
      ])
    )
  ).toContain("no root");
  expect(
    componentsProblem(
      withA2UI([{ child: "missing", component: "Card", id: "root" }])
    )
  ).toContain("missing child");
  expect(componentsProblem({ settings: place() })).toBeUndefined();
  expect(componentsProblem({ nope: place() })).toContain("not an answer block");
});

test("A2UI nodes enforce the closed semantic roles, gaps, tones, icons and action allowlists", () => {
  expect(
    A2UINode.safeParse({
      component: "Text",
      id: "t",
      role: "huge",
      text: "x",
    }).success
  ).toBe(false);
  expect(
    A2UINode.safeParse({
      component: "Text",
      id: "t",
      role: "title",
      text: "x",
    }).success
  ).toBe(true);
  expect(
    A2UINode.safeParse({
      component: "Badge",
      id: "b",
      text: "Due",
      tone: "flag",
    }).success
  ).toBe(true);
  expect(
    A2UINode.safeParse({
      component: "Face",
      id: "f",
      initials: "EE",
      size: "row",
    }).success
  ).toBe(true);
  expect(
    A2UINode.safeParse({
      component: "Image",
      fit: "cover",
      id: "img",
      url: { "@path": "/photo" },
    }).success
  ).toBe(true);
  expect(
    A2UINode.safeParse({
      component: "Progress",
      id: "p",
      tone: "ai",
      value: 0.65,
    }).success
  ).toBe(true);
  expect(
    A2UINode.safeParse({
      action: { event: { context: { text: "FR76..." }, name: "copy_text" } },
      child: "t",
      component: "Button",
      id: "copyBtn",
      variant: "default",
    }).success
  ).toBe(true);
  expect(
    A2UINode.safeParse({
      children: ["t"],
      component: "Row",
      gap: "m",
      id: "r",
    }).success
  ).toBe(true);
  expect(A2UINode.safeParse({ component: "Draft", id: "d" }).success).toBe(
    false
  );
  expect(
    A2UINode.safeParse({ component: "Icon", id: "i", name: "mappin" }).success
  ).toBe(false);
  expect(
    A2UINode.safeParse({
      action: { event: { name: "call" } },
      child: "t",
      component: "Button",
      id: "b",
    }).success
  ).toBe(false);
  expect(
    A2UINode.safeParse({
      action: { event: { name: "open_maps" } },
      child: "t",
      component: "Button",
      id: "b",
      variant: "borderless",
    }).success
  ).toBe(true);
});
