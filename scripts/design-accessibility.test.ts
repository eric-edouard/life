import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { LIFE_CODE_DIR } from "@life/server/src/core/paths";
import { repoFiles } from "@life/server/src/core/proc";
import { swiftCodeOf } from "./gate-source.test";

const native = (file: string, folder = "Life/DesignSystem") =>
  readFileSync(
    join(LIFE_CODE_DIR, "apps/voice/apps/ios", folder, `${file}.swift`),
    "utf8"
  );

test("phrase and chat arrows have named actions", () => {
  const phrase = native("PhraseBlock");
  for (const part of [
    "control(.speak, UICopy.say)",
    "control(.full, UICopy.show)",
    ".accessibilityLabel(label)",
  ]) {
    expect(phrase).toContain(part);
  }
  expect(native("DraftBlock", "LifeUI")).toContain(
    ".accessibilityLabel(UICopy.openChat("
  );
});

test("switches and selections expose their values, and folding exposes expansion", () => {
  expect(native("ThreadComponents")).toContain(
    'isOpen ? "Expanded" : "Collapsed"'
  );
  // A row's switch is the system's Toggle, which exposes its title, value and switch trait itself.
  expect(native("Pieces")).toContain(
    "Toggle(title, isOn: Binding(get: { isOn }, set: set))"
  );
  expect(native("SettingsControls")).toContain(
    ".accessibilityAddTraits(isChosen ? .isSelected : [])"
  );
  expect(native("AskParts")).toContain(".disabled(picked != nil)");
  expect(native("AskParts")).toContain(
    ".accessibilityAddTraits(picked == party.ref ? .isSelected : [])"
  );
});

test("the minimum hit area is 44; large answer groups stack and labels wrap", () => {
  expect(
    readFileSync(
      join(LIFE_CODE_DIR, "apps/voice/apps/ios/Shared/Metrics.swift"),
      "utf8"
    )
  ).toContain("static let tapTarget: CGFloat = 44");
  expect(native("AskComponents")).toContain(
    "isStacked: size.isAccessibilitySize"
  );
  expect(native("QuestionBlock")).toContain(
    "isStacked: size.isAccessibilitySize"
  );
  expect(native("Pieces")).toContain(
    "lineLimit(typeSize.isAccessibilitySize ? nil"
  );
  expect(native("PhraseBlock")).toContain(
    "minWidth: Metrics.tapTarget, minHeight: Metrics.tapTarget"
  );
});

// The phone's screens, read statically for what fails a person at large text, with Reduce Motion or with VoiceOver.
// Each rule counts per file; `screen-rules-caps.json` holds today's counts, which only go down (a new screen file
// starts at none). A count needs live VoiceOver to judge; this is its proxy.
const phoneScreens = [
  "Life",
  "LifeUI",
  "Watch",
  "Widgets",
  "NotificationContent",
].map((dir) => `apps/voice/apps/ios/${dir}`);
const notAScreen = /\/(?:Catalog|E2E|Fixtures)\/|Previews?\.swift$/;
const followedBy = (code: string, at: RegExp, missing: RegExp, lines = 3) => {
  const rows = code.split("\n");
  return rows.filter(
    (row, i) =>
      at.test(row) && !missing.test(rows.slice(i, i + lines + 1).join("\n"))
  ).length;
};
const onTap = /\.onTapGesture\b/;
const buttonTrait = /\.isButton\b/;
const progress = /\bProgressView\(/;
const progressLabel = /accessibilityLabel|accessibilityHidden/;
export const screenRulesOf = (swift: string) => {
  const code = swiftCodeOf(swift);
  const counts: Record<string, number> = {
    // `.motion`, which Reduce Motion turns off; a raw `.animation` ignores it.
    animation: code.match(/\.animation\(/g)?.length ?? 0,
    // A fixed height clips its words at large text sizes (`minHeight` grows).
    fixedHeight: code.match(/frame\([^)]*\bheight: *\d/g)?.length ?? 0,
    // A button that stops taking taps while busy stays activatable under VoiceOver.
    hitTesting: code.match(/allowsHitTesting\((?!false\))/g)?.length ?? 0,
    // One line, cut at large text, unless guarded (`lineLimit(size.isAccessibilitySize ? nil : 1)`).
    lineLimit: code.match(/\.lineLimit\(1\)/g)?.length ?? 0,
    // A spinner VoiceOver reads with no words.
    progress: followedBy(code, progress, progressLabel, 2),
    // A tap VoiceOver can't find as a button.
    tap: followedBy(code, onTap, buttonTrait),
  };
  return Object.fromEntries(Object.entries(counts).filter(([, n]) => n > 0));
};

test("screen rules: fixed heights, one-line text, raw animation, unlabelled taps and spinners only shrink", () => {
  expect(
    screenRulesOf(`
      y.onTapGesture { go() }
          .accessibilityAddTraits(.isButton)
      ProgressView().accessibilityLabel("Sending")
      Button {} label: {}.allowsHitTesting(!isBusy)
      Rectangle().allowsHitTesting(false)
      x.onTapGesture { go() }
      x.animation(.default, value: y)
      Text(a).frame(height: 44).lineLimit(1)
      Text(b).frame(minHeight: 44).lineLimit(size.isAccessibilitySize ? nil : 1)
      // Text(c).lineLimit(1)
      ProgressView()
    `)
  ).toEqual({
    animation: 1,
    fixedHeight: 1,
    hitTesting: 1,
    lineLimit: 1,
    progress: 1,
    tap: 1,
  });
  const counts = Object.fromEntries(
    repoFiles(LIFE_CODE_DIR, phoneScreens, [".swift"])
      .filter((file) => !notAScreen.test(file))
      .map(
        (file) =>
          [
            file.slice("apps/voice/apps/ios/".length),
            screenRulesOf(readFileSync(join(LIFE_CODE_DIR, file), "utf8")),
          ] as const
      )
      .filter(([, c]) => Object.keys(c).length > 0)
  );
  const caps = JSON.parse(
    readFileSync(join(LIFE_CODE_DIR, "scripts/screen-rules-caps.json"), "utf8")
  );
  expect(counts).toEqual(caps);
});
