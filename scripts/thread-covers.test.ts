import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Glob } from "bun";

// The thread is continuous (docs/design/philosophy.md, "The thread"): nothing draws over it except `OutsideThread`'s
// cases, presented from one file. A sheet, cover, alert, dialog, popover, inspector or file panel anywhere else under
// the iPhone app fails here, and so does a layer in the views that hold the thread beyond its fixed frame.
// The thread is only turns: ThreadView's scroll content draws the turn list (his turns, Life's brought asks, the
// notices) and the opening screen, nothing beside them, and the opening's waiting list only while no conversation is on
// it. A row added outside the turn list (like that list once kept under the setup conversation) fails here.

const APP = join(import.meta.dir, "../apps/voice/apps/ios/Life");
const DOOR = "Root/OutsideThread.swift";
const PRESENTS =
  /\.(sheet|fullScreenCover|popover|alert|confirmationDialog|inspector|fileImporter|fileExporter)\s*\(/;
const LAYERS = /\.(overlay|safeAreaInset|safeAreaBar)\s*[({]/;
const NOTICES = /\bNotices\(\)/;
/** A line that only closes, continues or binds: no child of the block. */
const NOT_A_CHILD = /^[}.]|^let /;
const OPENS = /{/g;
const CLOSES = /}/g;
const INTERVIEW_VISIBILITY =
  /case \.interview\(let words\):\s*if isLatest && onboarding\.next == \.setupInterview \{\s*lifeSays\(words\)\s*\.onScrollVisibilityChange/;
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

test("every OutsideThread case has a live caller", () => {
  const doorSource = code(DOOR).join("\n");
  const enumBody =
    doorSource
      .split("enum OutsideThread {")[1]
      ?.split("struct Confirmation")[0] ?? "";
  const cases = [
    ...enumBody.matchAll(/^\s*case\s+([A-Za-z_]\w*(?:\s*,\s*[A-Za-z_]\w*)*)/gm),
  ].flatMap((m) =>
    (m[1] ?? "")
      .split(",")
      .map((part) => part.trim())
      .filter(Boolean)
  );
  expect(cases.length).toBeGreaterThan(0);
  const allCode = files.map((f) => code(f).join("\n")).join("\n");
  for (const name of cases) {
    expect(
      allCode,
      `OutsideThread.${name} must have a .open(.${name} caller`
    ).toMatch(new RegExp(`\\.open\\(\\s*\\.${name}\\b`));
  }
});

test("the views holding the thread layer only its fixed frame", () => {
  const layered = HOLD_THE_THREAD.flatMap((file) =>
    code(file)
      .filter((line) => LAYERS.test(line))
      .map((line) => `${file}: ${line.trim()}`)
  );
  // The thread's top controls, bottom ask field, and edge glow (unpaired state renders its own onboarding stage).
  expect(layered).toEqual([
    "RootView.swift: .overlay { if aura.isOn { halo } }",
    "Thread/ThreadView.swift: .safeAreaBar(edge: .top, spacing: 0) { top() }",
    "Thread/ThreadView.swift: .safeAreaBar(edge: .bottom, spacing: 0) { field() }",
  ]);
});

test("Life out of reach and back online are drawn only in the thread (flow L6 sees both)", () => {
  const users = files.filter((file) =>
    code(file).some((line) => NOTICES.test(line))
  );
  expect(users).toEqual(["Thread/ThreadView.swift"]);
});

/** The direct children of the block opened by the first line equal to `start` after the line equal to `after`. */
const children = (file: string, after: string, start: string) => {
  const lines = code(file);
  const from = lines.findIndex(
    (line, i) =>
      line.trim() === start && lines.slice(0, i).some((l) => l.trim() === after)
  );
  const found: string[] = [];
  let depth = 0;
  for (const line of lines.slice(from)) {
    const text = line.trim();
    if (depth === 1 && text && !NOT_A_CHILD.test(text)) {
      found.push(text);
    }
    depth +=
      (line.match(OPENS) ?? []).length - (line.match(CLOSES) ?? []).length;
    if (depth === 0) {
      break;
    }
  }
  return found;
};

test("the thread is only turns: its scroll content draws the turn list and the opening, nothing beside them", () => {
  const thread = "Thread/ThreadView.swift";
  expect(
    children(
      thread,
      "private var threaded: some View {",
      'VStack(alignment: .leading, spacing: catalog.number("thread.itemGap")) {'
    )
  ).toEqual([
    // Chrome: the pill that brings an earlier day.
    "if opening.earlierDay(of: dates, calendar: calendar) != nil {",
    "ForEach(Array(history.enumerated()), id: \\.element.id) { i, row in",
    "if opening.at != nil {",
    "ForEach(Array(sitting.enumerated()), id: \\.element.id) { i, row in",
    "broughtRows(after: sitting.last?.entry.at ?? opening.at, upTo: nil)",
    "ForEach(broughtFocus, id: \\.self) { ref in",
    "Notices()",
  ]);
  // The opening: the greeting, the setup conversation, and what waits on him only with no conversation on it.
  expect(
    children(
      thread,
      "struct ThreadView<Top: View, Field: View>: View {",
      "@ViewBuilder private var openingRows: some View {"
    )
  ).toEqual([
    'Text("Hi").font(.greeting).foregroundStyle(Palette.fg).id(Self.greeting)',
    "if onboarding.record.isBegun {",
    "waitingRows",
  ]);
});

test("setup interview visibility belongs to its current question, not Later", () => {
  const setup = code("Onboarding/OnboardingView.swift").join("\n");
  expect(setup).toMatch(INTERVIEW_VISIBILITY);
  expect(setup.match(/\.onScrollVisibilityChange/g)).toHaveLength(1);
});

test("navigating to another voice cannot leave the field naming the previous one", () => {
  const store = code("Life/LifeStore.swift").join("\n");
  expect(store).toContain(
    "if let naming, ask(naming)?.check?.pushId != pushId { self.naming = nil }\n        thread.scroll.go(.pendingFocus)"
  );
  expect(store).toContain(
    "if naming != ref { naming = nil }\n        thread.scroll.go(.focus(ref))"
  );
  const voices = code("Items/VoicesRow.swift").join("\n");
  expect(voices).toContain(
    ".onChange(of: check.ref) { previous, _ in\n            clip = 0\n            if life.naming == previous { life.naming = nil }"
  );
});
