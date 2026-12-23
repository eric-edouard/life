import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import {
  ActivityPage,
  ActivityText,
  ImportPreview,
  Overview,
  OverviewAction,
  OverviewControl,
  OverviewNode,
} from "./overview";

const DIR = join(import.meta.dir, "../../../../fixtures/overview");
const read = (name: string): unknown =>
  JSON.parse(readFileSync(join(DIR, name), "utf8"));
const LISTS = new Set([
  "activity-text.json",
  "activity.json",
  "import-previews.json",
]);
const overviews = readdirSync(DIR)
  .filter((n) => n.endsWith(".json") && !LISTS.has(n))
  .map((n) => [n, read(n)] as const);

test.each(overviews)(
  "%s is an answer the host may give, and its headline's node exists",
  (_name, json) => {
    const { computer, life, needsHim, sources } = Overview.parse(json);
    const nodes = [computer, ...sources, ...life];
    expect(new Set(nodes.map((n) => n.id)).size).toBe(nodes.length);
    const broken = nodes.filter((n) => n.health === "broken");
    expect(needsHim === null).toBe(broken.length === 0);
    expect(needsHim === null || broken.some((n) => n.id === needsHim)).toBe(
      true
    );
  }
);

test("the made-up answers hold every action and every health, so no app can miss one", () => {
  const nodes = overviews.flatMap(([, json]) => {
    const { computer, life, sources } = Overview.parse(json);
    return [computer, ...sources, ...life];
  });
  const controls = nodes.flatMap((n) => n.controls);
  expect(
    new Set(
      [
        ...nodes.flatMap((n) => n.action ?? []),
        ...controls.flatMap((c) => [...c.choices, ...(c.fix ? [c.fix] : [])]),
      ].map(({ does }) => does.kind)
    )
  ).toEqual(new Set(OverviewAction.options.map((o) => o.shape.kind.value)));
  expect(new Set(controls.map((c) => c.look))).toEqual(
    new Set(OverviewControl.shape.look.options)
  );
  expect(new Set(nodes.map((n) => n.health))).toEqual(
    new Set(OverviewNode.shape.health.options)
  );
});

test("the made-up activity and import answers have the wire's shape", () => {
  expect(
    ActivityPage.parse(read("activity.json")).lines.length
  ).toBeGreaterThan(5);
  expect(ActivityText.parse(read("activity-text.json")).more).toBeNull();
  expect(
    ImportPreview.array().parse(read("import-previews.json")).length
  ).toBeGreaterThan(3);
});
