import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { LIFE_CODE_DIR } from "@life/server/src/core/paths";

import { swiftCodeOf } from "./gate-source.test";

// The iPhone app has no unit tests of its own, so what a wrong line there would cost him is checked in its source: a
// read behind a push that isn't sparing takes down the result of an answer he hasn't seen.
const sourceOf = (file: string) =>
  swiftCodeOf(
    readFileSync(join(LIFE_CODE_DIR, "apps/ios", file), "utf8")
  ).replaceAll(/^\s*\/\/.*$/gmu, "");

/** The body of `func name` up to its closing brace at `indent` spaces. Pure. */
function bodyOf(source: string, name: string, indent = 4) {
  const from = source.indexOf(`func ${name}`);
  expect(from, name).toBeGreaterThan(-1);
  return source.slice(from, source.indexOf(`\n${" ".repeat(indent)}}\n`, from));
}

const CARD_READ = /\brefresh(?:Items|ItemsChecked)?\(([^)]*)\)/gu;
const readsOf = (body: string) =>
  [...body.matchAll(CARD_READ)].map(([, args]) => args);

test("home-glance-sparing: every read of the cards behind a push spares the results he hasn't seen", () => {
  const pushed = bodyOf(
    sourceOf("Life/Root/LifeApp.swift"),
    "application(\n        _ application: UIApplication, didReceiveRemoteNotification"
  );
  const glance = sourceOf("Life/Connector/LifeStore+HomeGlance.swift");
  const reads = [
    ...readsOf(pushed),
    ...readsOf(bodyOf(glance, "refreshHomeGlance")),
    ...readsOf(bodyOf(glance, "laterFromHome")),
  ];
  expect(reads).toEqual([
    "sparingResults: true",
    "sparingResults: true",
    "sparingResults: true",
  ]);
  // Both pushes read through it: the new card's, and the computer's check-in.
  expect(pushed.match(/life\.refreshHomeGlance\(/gu)).toHaveLength(2);
  expect(readsOf("await life.refreshItems()")).toEqual([""]);
});

test("the check-in reads the glance beside the sync, and no read behind a push runs while he is in the app", () => {
  const pushed = bodyOf(
    sourceOf("Life/Root/LifeApp.swift"),
    "application(\n        _ application: UIApplication, didReceiveRemoteNotification"
  );
  expect(pushed).toMatch(
    /async let glance: Void = life\.refreshHomeGlance\([^\n]*\n\s*await sync\.pushed\(\)\n\s*await glance/u
  );
  expect(
    bodyOf(
      sourceOf("Life/Connector/LifeStore+HomeGlance.swift"),
      "refreshHomeGlance"
    )
  ).toMatch(/guard [^\n]*applicationState != \.active else \{ return \}/u);
});

test("a link never opens his next event nor starts listening from the widget: only his own tap does", () => {
  const widget = sourceOf("Widgets/HomeWidget.swift");
  expect(widget).toContain("Button(intent: TalkToLifeIntent())");
  expect(widget).not.toContain("screen=talk");
  expect(widget).toContain("OpenNextEventIntent(");
  expect(widget).not.toMatch(/maps\.apple\.com|calshow:/u);
});
