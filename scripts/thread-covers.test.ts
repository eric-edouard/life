import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Glob } from "bun";

// The thread is continuous (docs/design/philosophy.md, "The thread"): nothing draws over it except `OutsideThread`'s
// cases, presented from one file. A sheet, cover, alert, dialog, popover, inspector or file panel anywhere else under
// the iPhone app fails here, and so does a layer in the views that hold the thread beyond its fixed frame.

const APP = join(import.meta.dir, "../apps/lifelog/apps/ios/Lifelog");
const DOOR = "Root/OutsideThread.swift";
const PRESENTS =
  /\.(sheet|fullScreenCover|popover|alert|confirmationDialog|inspector|fileImporter|fileExporter)\s*\(/;
const LAYERS = /\.(overlay|safeAreaInset|safeAreaBar)\s*[({]/;
const NOTICES = /\bNotices\(\)/;
const HOLD_THE_THREAD = ["RootView.swift", "Thread/ThreadView.swift"];

const files = [...new Glob("**/*.swift").scanSync(APP)].sort();
const code = (file: string) =>
  readFileSync(join(APP, file), "utf8")
    .split("\n")
    .filter((line) => !line.trim().startsWith("//"));

test("only OutsideThread presents anything over the thread", () => {
  const presenting = files.filter((file) =>
    code(file).some((line) => PRESENTS.test(line))
  );
  expect(presenting).toEqual([DOOR]);
});

test("the views holding the thread layer only its fixed frame", () => {
  const layered = HOLD_THE_THREAD.flatMap((file) =>
    code(file)
      .filter((line) => LAYERS.test(line))
      .map((line) => `${file}: ${line.trim()}`)
  );
  // The top controls (the coral "!" the one fixed mark of Life out of reach), the field, the edge glow.
  expect(layered).toEqual([
    "RootView.swift: .overlay(alignment: .top) {",
    "RootView.swift: .safeAreaInset(edge: .bottom) {",
    "RootView.swift: .overlay { if aura.isOn { EdgeView(state: aura.state ?? edge, aura: aura.shown) } }",
  ]);
});

test("Life out of reach and back online are drawn only in the thread, in every layout (flow L6 sees each)", () => {
  const users = files.filter((file) =>
    code(file).some((line) => NOTICES.test(line))
  );
  expect(users).toEqual(["Thread/ThreadView.swift"]);
});
