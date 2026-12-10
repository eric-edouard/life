import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { repoFiles } from "@life/server/src/core/git";
import { LIFE_CODE_DIR } from "@life/server/src/core/paths";
import { swiftCodeOf } from "./gates/gate-source.test";

// The phone's screens draw with the design system (`DesignSystem/`, `LifeUI/`, `Shared/Palette.swift`, `Shared/Metrics.swift`):
// a type step, a palette colour, a Metrics value, a component. Each rule counts what a screen draws by hand. CAPS holds
// each file's count per rule; a file not listed may have none. A cap only goes down: lower it as a screen moves onto
// the system, never raise it.
const IOS = "apps/voice/apps/ios";
const APP = `${IOS}/Life`;
const NOTIFICATION_CONTENT = `${IOS}/NotificationContent`;
// The system is scanned with full styling rules below; only token owners and debug fixtures are exempt.
const SYSTEM_DIRS = [`${APP}/DesignSystem/`, `${IOS}/LifeUI/`];
const EXEMPT_DIRS = [`${APP}/Fixtures/`];
const TOKEN_FILES = new Set([
  "Palette.swift",
  "Metrics.swift",
  "Typography.swift",
  "Motion.swift",
  "Brand.swift",
]);
const EXTRA_DIRS = [
  `${IOS}/Widgets`,
  `${IOS}/Watch`,
  `${IOS}/NotificationService`,
  "apps/mac/Sources",
];
// The two drawings that paint the pendant (AGENTS.md's colour exception) and the previews.
const EXEMPT_FILES = [
  "HALLens.swift",
  "LightGuide.swift",
  "PendantPreviews.swift",
];

const NUMBER = String.raw`-?\d+(?:\.\d+)?`;
const RULES: Record<string, RegExp> = {
  // `Motion.animate`, which changes at once under Reduce Motion, never a raw `withAnimation`.
  animation: /\bwithAnimation\b/g,
  blockRadius: /cornerRadius:\s*Metrics\.Radius\.block\s*\)/g,
  capsule: /Capsule\(\)|in: \.capsule/g,
  colour: /\bColor\(/g,
  font: /\.font\(\.system\(/g,
  height: new RegExp(String.raw`frame\([^)]*[Hh]eight: *${NUMBER}`, "g"),
  opacity: /\.opacity\(0\./g,
  padding: new RegExp(String.raw`\.padding\((?:[^)]*,\s*)?${NUMBER}\s*\)`, "g"),
  radius: new RegExp(`cornerRadius: *${NUMBER}`, "g"),
  sleep: /Task\.sleep\(\s*for:\s*\.milliseconds\(\s*\d+(?:_\d+)*\s*\)\s*\)/g,
  // The design's `Spinner`, never the system's bars.
  spinner: /ProgressView\(/g,
  // An agent shows its program's mark (`RuntimeName.mark`), never a star.
  star: /"sparkles?"/g,
  width: new RegExp(String.raw`frame\([^)]*[Ww]idth: *${NUMBER}`, "g"),
};

const CAPS: Record<string, Record<string, number>> = {
  "apps/mac/Sources/LifeApp/MenuBar.swift": {
    height: 2,
    padding: 4,
    radius: 1,
    width: 2,
  },
  "apps/mac/Sources/LifeApp/MessagesAutomationTile.swift": {
    height: 1,
    padding: 2,
    width: 2,
  },
  "apps/mac/Sources/LifeApp/NetworkSignInView.swift": {
    padding: 5,
  },
  "apps/mac/Sources/LifeApp/QR.swift": {
    height: 1,
    padding: 1,
    width: 1,
  },
  "apps/mac/Sources/LifeApp/SetupAddress.swift": {
    capsule: 1,
    font: 1,
    height: 4,
    padding: 7,
    width: 2,
  },
  "apps/mac/Sources/LifeApp/SetupParts.swift": {
    animation: 1,
    capsule: 5,
    font: 2,
    height: 17,
    opacity: 1,
    padding: 25,
    radius: 3,
    width: 13,
  },
  "apps/mac/Sources/LifeApp/SetupSteps/MessagingStep.swift": {
    padding: 2,
  },
  "apps/mac/Sources/LifeApp/SetupSteps/PhoneStep.swift": {
    padding: 3,
  },
  "apps/mac/Sources/LifeApp/SetupSteps/SetupView.swift": {
    height: 1,
  },
  "apps/mac/Sources/LifeAppCore/WebAddressPicker.swift": {
    sleep: 1,
  },
  "Dictation/DictationField.swift": {
    capsule: 1,
    font: 1,
    height: 4,
    opacity: 2,
    width: 3,
  },
  "E2E/E2ELife.swift": {
    sleep: 1,
  },
  "Field/AskField.swift": {
    sleep: 1,
  },
  "Items/VoicesRow.swift": {
    blockRadius: 1,
  },
  "Messaging/ChatComposer.swift": {
    sleep: 1,
  },
  "Messaging/ChatPage.swift": {
    sleep: 2,
  },
  "Messaging/MessagingComponents.swift": {
    capsule: 10,
    opacity: 1,
  },
  "NotificationService/NotificationService.swift": {
    sleep: 1,
  },
  "Onboarding/DevPairBody.swift": {
    blockRadius: 1,
  },
  "Onboarding/OnboardingBlocks.swift": {
    blockRadius: 6,
    capsule: 2,
    height: 8,
    opacity: 1,
    radius: 1,
    width: 7,
  },
  "Onboarding/OnboardingFlowPrimitives.swift": {
    blockRadius: 4,
    capsule: 4,
    height: 9,
    opacity: 3,
    radius: 3,
    width: 8,
  },
  "Onboarding/OnboardingFlowView.swift": {
    sleep: 10,
  },
  "Onboarding/OnboardingFlowView+Pair.swift": {
    blockRadius: 1,
    sleep: 3,
  },
  "Onboarding/OnboardingView.swift": {
    sleep: 2,
  },
  "Pendant/CaptureStore.swift": {
    sleep: 2,
  },
  "Pendant/Permissions.swift": {
    sleep: 1,
  },
  "Root/CompactTabBar.swift": {
    capsule: 2,
  },
  "Root/DevVariantPicker.swift": {
    height: 1,
    width: 1,
  },
  "Root/LaunchSplashView.swift": {
    colour: 1,
    sleep: 3,
  },
  "Root/RootView.swift": {
    sleep: 1,
  },
  "Settings/PairingCard.swift": {
    blockRadius: 1,
  },
  "Watch/App/LifeWatchApp.swift": {
    font: 2,
    height: 2,
    opacity: 2,
    sleep: 1,
    spinner: 1,
    width: 1,
  },
  "Watch/App/PhoneLink.swift": {
    sleep: 1,
  },
  "Watch/Shared/FaceIntents.swift": {
    sleep: 1,
  },
  "Watch/Widgets/RecordingComplication.swift": {
    font: 1,
  },
  "Widgets/RecordingWidget.swift": {
    font: 4,
    padding: 1,
  },
};

// The system's own files draw with names too: a motion is a `Motion` value, a padding a `Spacing` step. Each file's
// remaining numbers (a chat bubble's geometry, the dictation field's) are capped here and only go down.
const SYSTEM_RULES: Record<string, RegExp> = {
  ...RULES,
  ease: /\.easeOut\(|\.easeIn\(|\.easeInOut\(/g,
  spring: /\.spring\(|\.interactiveSpring\(/g,
};
const SYSTEM_CAPS: Record<string, Record<string, number>> = {
  "Life/DesignSystem/AskComponents.swift": {
    sleep: 1,
  },
  "Life/DesignSystem/AskComposer.swift": {
    height: 4,
    width: 2,
  },
  "Life/DesignSystem/AskParts.swift": {
    blockRadius: 1,
    capsule: 1,
  },
  "Life/DesignSystem/Catalog/Catalog.swift": {
    capsule: 1,
    height: 2,
    width: 1,
  },
  "Life/DesignSystem/Catalog/CatalogAdditionalSamples.swift": {
    height: 5,
  },
  "Life/DesignSystem/Catalog/CatalogMessagingSamples.swift": {
    blockRadius: 1,
  },
  "Life/DesignSystem/ChatMedia.swift": {
    capsule: 1,
    font: 1,
  },
  "Life/DesignSystem/ChatMessageParts.swift": {
    capsule: 1,
  },
  "Life/DesignSystem/CheckLines.swift": {
    width: 1,
  },
  "Life/DesignSystem/CountBadge.swift": {
    capsule: 1,
  },
  "Life/DesignSystem/DocumentBlock.swift": {
    blockRadius: 1,
  },
  "Life/DesignSystem/Field.swift": {
    capsule: 1,
    height: 1,
  },
  "Life/DesignSystem/LinkCard.swift": {
    blockRadius: 1,
    colour: 2,
  },
  "Life/DesignSystem/MatterComponents.swift": {
    blockRadius: 4,
    capsule: 4,
    height: 1,
    width: 2,
  },
  "Life/DesignSystem/PageShell.swift": {
    capsule: 1,
  },
  "Life/DesignSystem/PlaceBlock.swift": {
    blockRadius: 1,
  },
  "Life/DesignSystem/QuietChip.swift": {
    capsule: 1,
  },
  "Life/DesignSystem/ReactionBar.swift": {
    capsule: 1,
  },
  "Life/DesignSystem/ReadAlong.swift": {
    height: 1,
    width: 1,
  },
  "Life/DesignSystem/Row.swift": {
    font: 2,
    width: 1,
  },
  "Life/DesignSystem/RowButton.swift": {
    padding: 1,
    width: 1,
  },
  "Life/DesignSystem/RowGroup.swift": {
    blockRadius: 1,
  },
  "Life/DesignSystem/RowValue.swift": {
    font: 1,
    height: 1,
  },
  "Life/DesignSystem/SettingsControls.swift": {
    capsule: 5,
  },
  "Life/DesignSystem/Spinner.swift": {
    padding: 1,
  },
  "Life/DesignSystem/StateDot.swift": {
    opacity: 1,
  },
  "Life/DesignSystem/StateGlyph.swift": {
    font: 3,
    height: 2,
    width: 2,
  },
  "Life/DesignSystem/SuggestionChips.swift": {
    capsule: 1,
    opacity: 1,
  },
  "Life/DesignSystem/ThreadComponents.swift": {
    blockRadius: 2,
    opacity: 1,
  },
  "Life/DesignSystem/TintPill.swift": {
    capsule: 1,
    height: 1,
  },
  "Life/DesignSystem/View+groupedRow.swift": {
    blockRadius: 1,
    padding: 1,
  },
  "Life/DesignSystem/VoiceNoteBubble.swift": {
    capsule: 2,
    height: 2,
    width: 1,
  },
  "LifeUI/CardBlocks.swift": {
    blockRadius: 1,
    capsule: 1,
    height: 2,
    width: 3,
  },
  "LifeUI/DraftBlock.swift": {
    blockRadius: 1,
    capsule: 1,
    height: 1,
    opacity: 2,
    padding: 7,
    width: 3,
  },
  "LifeUI/Face.swift": {
    font: 1,
  },
  "LifeUI/Glass.swift": {
    blockRadius: 1,
    capsule: 1,
  },
  "LifeUI/LifeWords.swift": {
    capsule: 1,
    colour: 1,
    width: 1,
  },
  "LifeUI/MessageBubble.swift": {
    colour: 2,
    padding: 2,
  },
};

const swiftPathOf = (path: string) => {
  if (path.startsWith(`${APP}/`)) {
    return path.slice(APP.length + 1);
  }
  if (path.startsWith(`${IOS}/`)) {
    return path.slice(IOS.length + 1);
  }
  return path;
};
const countsOf = (text: string, rules: Record<string, RegExp> = RULES) => {
  const code = swiftCodeOf(text);
  return Object.fromEntries(
    Object.entries(rules)
      .map(
        ([rule, pattern]) => [rule, code.match(pattern)?.length ?? 0] as const
      )
      .filter(([, n]) => n !== 0)
  );
};

test("a rule counts numbers drawn by hand, never a Metrics value", () => {
  expect(
    countsOf(
      ".padding(.top, 8) .padding(12) .padding(.top, Metrics.Gap.s2) .padding(Metrics.gutter)"
    )
  ).toEqual({
    padding: 2,
  });
});

test("screens draw with the design system: each file's hand-drawn styling is at its cap", () => {
  for (const dir of EXTRA_DIRS) {
    expect(repoFiles(LIFE_CODE_DIR, [dir], [".swift"]).length).toBeGreaterThan(
      0
    );
  }
  const screens = repoFiles(
    LIFE_CODE_DIR,
    [APP, NOTIFICATION_CONTENT, ...EXTRA_DIRS],
    [".swift"]
  ).filter(
    (path) =>
      !(
        EXEMPT_DIRS.some((d) => path.startsWith(d)) ||
        SYSTEM_DIRS.some((d) => path.startsWith(d)) ||
        TOKEN_FILES.has(basename(path)) ||
        EXEMPT_FILES.includes(basename(path))
      )
  );
  const counts = Object.fromEntries(
    screens
      .map(
        (path) =>
          [
            swiftPathOf(path),
            countsOf(readFileSync(join(LIFE_CODE_DIR, path), "utf8")),
          ] as const
      )
      .filter(([, c]) => Object.keys(c).length > 0)
  );
  expect(counts).toEqual(CAPS);
});

test("the design system's own files keep motions in Motion and paddings on the grid, within their caps", () => {
  const files = repoFiles(LIFE_CODE_DIR, SYSTEM_DIRS, [".swift"]).filter(
    (path) => !TOKEN_FILES.has(basename(path))
  );
  const counts = Object.fromEntries(
    files
      .map(
        (path) =>
          [
            path.slice(IOS.length + 1),
            countsOf(
              readFileSync(join(LIFE_CODE_DIR, path), "utf8"),
              SYSTEM_RULES
            ),
          ] as const
      )
      .filter(([, c]) => Object.keys(c).length > 0)
  );
  expect(counts).toEqual(SYSTEM_CAPS);
});

test("gates-ii-ratchets: Swift rules count literal sleeps and block radii without counting comments", () => {
  expect(
    countsOf(`Task.sleep(for: .milliseconds(300))
    cornerRadius: Metrics.Radius.block)
    // Task.sleep(for: .milliseconds(500))
    .padding(Metrics.Gap.s2)`)
  ).toEqual({ blockRadius: 1, sleep: 1 });
});
