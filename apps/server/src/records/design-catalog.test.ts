import { expect, test } from "bun:test";
import { BLOCKS } from "./answer-blocks";
import {
  BLOCKS_VERSION,
  bundledCatalog,
  type CatalogEntry,
  type Components,
  componentsProblem,
  Node,
} from "./design-catalog";

const place = () => bundledCatalog.components.place as CatalogEntry;

test("the bundled catalog arranges answer blocks, and its params and example are the block's own", () => {
  expect(bundledCatalog.blocks).toBe(BLOCKS_VERSION);
  for (const name of Object.keys(bundledCatalog.components)) {
    expect(Object.hasOwn(BLOCKS, name)).toBe(true);
    const entry = bundledCatalog.components[name] as CatalogEntry;
    expect(entry.params).toBeDefined();
    expect(entry.example).toBeDefined();
  }
  // `place` is the answer block's own: the same fields, the same made-up example.
  const block = BLOCKS.place;
  expect(Object.keys(place().params).sort()).toEqual(
    Object.keys(block.body.shape).sort()
  );
  expect(place().example).toEqual(block.example);
});

test("a catalog is refused for a block it cannot draw, a slot it does not declare, or two drafts", () => {
  const ok = { place: place() };
  expect(componentsProblem(ok)).toBeUndefined();
  const withTree = (tree: unknown): Components => ({
    place: { ...place(), tree: tree as CatalogEntry["tree"] },
  });
  expect(
    componentsProblem(withTree({ block: "text", text: "$nowhere" }))
  ).toContain("does not declare");
  expect(
    componentsProblem({ place: { ...place(), example: { address: "x" } } })
  ).toContain("no name");
  expect(
    componentsProblem({
      place: {
        ...place(),
        tree: {
          block: "stack",
          children: [
            { block: "draft" },
            { block: "draft" },
            { block: "text", text: "$name" },
            { block: "text", text: "$address" },
          ],
        },
      },
    })
  ).toContain("sends one thing");
  expect(componentsProblem({ settings: place() })).toBeUndefined();
  expect(componentsProblem({ nope: place() })).toContain("not an answer block");
});

test("a block's options are a closed list, and the draft is locked", () => {
  expect(
    Node.safeParse({ block: "text", style: "huge", text: "x" }).success
  ).toBe(false);
  expect(Node.safeParse({ block: "text", text: "x" }).success).toBe(true);
  expect(Node.safeParse({ block: "draft" }).success).toBe(true);
  expect(Node.safeParse({ block: "draft", text: "x" }).success).toBe(false);
  expect(Node.safeParse({ block: "icon", symbol: "mappin" }).success).toBe(
    false
  );
  expect(Node.safeParse({ block: "icon", symbol: "pin" }).success).toBe(true);
  expect(
    Node.safeParse({ block: "card", children: [], tap: "open_maps" }).success
  ).toBe(false);
  expect(
    Node.safeParse({
      block: "card",
      children: [{ block: "draft" }],
      tap: "call",
    }).success
  ).toBe(false);
});
