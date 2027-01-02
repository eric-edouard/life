import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { types } from "node:util";

import { repoFiles } from "@life/server/src/core/git";
import { LIFE_CODE_DIR } from "@life/server/src/core/paths";

import { swiftCodeOf } from "./gate-source.test";

const listedTest = test.skipIf((process.env.LIFE_LISTED ?? "") === "");

const NON_PRIVATE_VIEW =
  /^(?:(?:public|internal|final)\s+)?(?:struct|class|enum)\s+\w+[^\n{]*:\s*[^\n{]*\bView\b/gm;
const FEATURE_FIXTURES = /\/(?:Catalog|Fixtures)\/|Previews?\.swift$/;
const ISSUE_LINK = /github\.com\/eric-edouard\/life\/issues\/\d+$/;
const DATED_RECORD = /^\d{4}-\d{2}-\d{2}$/;

// The phone's screens draw with the design system (`DesignSystem/`, `LifeUI/`, `Shared/Palette.swift`, `Shared/Metrics.swift`):
// a type step, a palette colour, a Metrics value, a component. Each rule counts what a screen draws by hand. CAPS holds
// each file's count per rule; a file not listed may have none. A cap only goes down: lower it as a screen moves onto
// the system, never raise it.
const IOS = "apps/ios";
const APP = `${IOS}/Life`;
const NOTIFICATION_CONTENT = `${IOS}/NotificationContent`;
// The system is scanned with full styling rules below; only token owners are exempt.
const SYSTEM_DIRS = [`${APP}/DesignSystem/`, `${IOS}/LifeUI/`];
const TOKEN_FILES = new Set([
  "Palette.swift",
  "Metrics.swift",
  "Typography.swift",
  "Motion.swift",
  "Brand.swift",
]);
const EXTRA_DIRS = [
  `${IOS}/Shared`,
  `${IOS}/Widgets`,
  `${IOS}/Watch`,
  `${IOS}/NotificationService`,
  "apps/mac/Sources",
];
// The drawing that paints the pendant (AGENTS.md's colour exception) and the previews.
const EXEMPT_FILES = new Set(["LightGuide.swift", "PendantPreviews.swift"]);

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
  spacing:
    /(?:horizontalSpacing|verticalSpacing|spacing):\s*(?!0\b)-?\d+(?:\.\d+)?/g,
  // The design's `Spinner`, never the system's bars.
  spinner: /ProgressView\(/g,
  // An agent shows its program's mark, never a star.
  star: /"sparkles?"/g,
  width: new RegExp(String.raw`frame\([^)]*[Ww]idth: *${NUMBER}`, "g"),
};

const CAPS: Record<string, Record<string, number>> = {
  "Dictation/VoiceMark.swift": {
    capsule: 1,
  },
  "E2E/E2ELife.swift": {
    sleep: 1,
  },
  "Field/AskField.swift": {
    sleep: 1,
  },
  "Items/MatterEvidenceRow.swift": {
    capsule: 1,
  },
  "Settings/SettingTitle.swift": {
    sleep: 1,
  },
  "Messaging/ChatListRow.swift": {
    capsule: 1,
  },
  "Messaging/ChatPage.swift": {
    sleep: 2,
  },
  "Messaging/NewMessagesPill.swift": {
    capsule: 1,
  },
  "Messaging/ReactionBar.swift": {
    capsule: 1,
  },
  "Messaging/StickerView.swift": {
    font: 1,
  },
  "Messaging/VoiceNoteBubble.swift": {
    capsule: 1,
  },
  "NotificationService/NotificationService.swift": {
    sleep: 1,
  },
  "Pendant/CaptureStore.swift": {
    sleep: 2,
  },
  "Pendant/Permissions.swift": {
    sleep: 1,
  },
  "Root/LaunchSplashView.swift": {
    sleep: 3,
  },
  "Root/RootView.swift": {
    sleep: 1,
  },
  "Settings/ChoicePills.swift": {
    capsule: 2,
  },
  "Settings/PairingCard.swift": {
    blockRadius: 1,
  },
  "Items/LinkCard.swift": {
    blockRadius: 1,
    colour: 2,
  },
  "Thread/ThreadTurnQuestion.swift": {
    blockRadius: 1,
  },
  "Watch/App/LifeWatchApp.swift": {
    sleep: 1,
  },
  "Watch/App/PhoneLink.swift": {
    sleep: 1,
  },
  "Watch/Shared/FaceIntents.swift": {
    sleep: 1,
  },
};
const SYSTEM_RULES: Record<string, RegExp> = {
  ...RULES,
  ease: /\.easeOut\(|\.easeIn\(|\.easeInOut\(/g,
  spring: /\.spring\(|\.interactiveSpring\(/g,
};
const SYSTEM_CAPS: Record<string, Record<string, number>> = {
  "Life/DesignSystem/Catalog/Catalog.swift": {
    capsule: 1,
  },
  "Life/DesignSystem/Catalog/CatalogMessagingSamples.swift": {
    blockRadius: 1,
  },
  "Life/DesignSystem/RowGroup.swift": {
    blockRadius: 1,
  },
  "Life/DesignSystem/View+groupedRow.swift": {
    blockRadius: 1,
  },
  "LifeUI/Cards/CardSurface.swift": {
    capsule: 1,
  },
  "LifeUI/Design/Face.swift": {
    font: 1,
  },
  "LifeUI/Design/Glass.swift": {
    blockRadius: 1,
  },
  "LifeUI/Copy/LifeWords.swift": {
    colour: 1,
  },
  "LifeUI/Design/MarkdownView.swift": {
    capsule: 1,
  },
  "LifeUI/Chat/MessageBubble.swift": {
    colour: 2,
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
const countsOf = (
  text: string,
  rules: Record<string, RegExp> = RULES,
  _path = ""
) => {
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

listedTest(
  "screens draw with the design system: each file's hand-drawn styling is at its cap",
  () => {
    for (const dir of EXTRA_DIRS) {
      expect(
        repoFiles(LIFE_CODE_DIR, [dir], [".swift"]).length
      ).toBeGreaterThan(0);
    }
    const screens = repoFiles(
      LIFE_CODE_DIR,
      [APP, NOTIFICATION_CONTENT, ...EXTRA_DIRS],
      [".swift"]
    ).filter(
      (path) =>
        !(
          SYSTEM_DIRS.some((d) => path.startsWith(d)) ||
          TOKEN_FILES.has(basename(path)) ||
          EXEMPT_FILES.has(basename(path))
        )
    );
    const counts = Object.fromEntries(
      screens
        .map(
          (path) =>
            [
              swiftPathOf(path),
              countsOf(
                readFileSync(join(LIFE_CODE_DIR, path), "utf8"),
                RULES,
                path
              ),
            ] as const
        )
        .filter(([, c]) => Object.keys(c).length > 0)
    );
    expect(counts).toEqual(CAPS);
  }
);

listedTest(
  "the design system's own files keep motions in Motion and paddings on the grid, within their caps",
  () => {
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
  }
);

test("gates-ii-ratchets: Swift rules count literal sleeps and block radii without counting comments", () => {
  expect(
    countsOf(`Task.sleep(for: .milliseconds(300))
    cornerRadius: Metrics.Radius.block)
    // Task.sleep(for: .milliseconds(500))
    .padding(Metrics.Gap.s2)`)
  ).toEqual({ blockRadius: 1, sleep: 1 });
});

// `LifeUI/Haptics.swift` alone asks iOS for a haptic, so the owner's `phone.haptics` stops every one. The Watch has its own.
const HAPTICS_DOOR = `${IOS}/LifeUI/Design/Haptics.swift`;
const RAW_HAPTIC =
  /\bsensoryFeedback\b|FeedbackGenerator\b|\bCHHaptic|kSystemSoundID_Vibrate|\bAudioServicesPlayAlertSound/;
const rawHapticIn = (text: string) => RAW_HAPTIC.test(swiftCodeOf(text));

test("phone-haptics: every haptic of the phone goes through LifeUI's Haptics", () => {
  expect(rawHapticIn(".sensoryFeedback(.success, trigger: done)")).toBe(true);
  expect(rawHapticIn("UIImpactFeedbackGenerator(style: .light)")).toBe(true);
  expect(rawHapticIn("AudioServicesPlayAlertSound(id)")).toBe(true);
  expect(rawHapticIn("AudioServicesPlaySystemSound(id)")).toBe(false);
  expect(rawHapticIn(".haptic(.success, trigger: done)")).toBe(false);
  const raw = repoFiles(LIFE_CODE_DIR, [IOS], [".swift"]).filter(
    (path) =>
      !path.startsWith(`${IOS}/Watch/`) &&
      rawHapticIn(readFileSync(join(LIFE_CODE_DIR, path), "utf8"))
  );
  expect(raw).toEqual([HAPTICS_DOOR]);
});

// One loading look (the owner, 22 Dec 2026): Life's `Spinner`, never the system's, and never made-up content standing in
// for what is still being read. Settings' updates page waits for its own rework; the list only shrinks.
const LOADING_LOOKS: Record<string, { allowed: string[]; pattern: RegExp }> = {
  "a system spinner or bar (Spinner, ProgressBar)": {
    allowed: [`${APP}/Settings/UpdatesPage.swift`],
    pattern: /\bProgressView\s*[({]/,
  },
  "a system pull to refresh (.refreshes)": {
    allowed: [`${APP}/DesignSystem/View+refreshes.swift`],
    pattern: /\.refreshable\b/,
  },
  "made-up content while loading (PageLoading)": {
    allowed: [],
    pattern: /\.redacted\s*\(|\bstruct \w*Skeleton\b/,
  },
};
const loadingLooksIn = (text: string) =>
  Object.entries(LOADING_LOOKS)
    .filter(([, { pattern }]) => pattern.test(swiftCodeOf(text)))
    .map(([look]) => look);

test("one-loading-look: the phone and the Watch wait with Life's spinner, never the system's or made-up content", () => {
  expect(loadingLooksIn('ProgressView("Checking…")')).toHaveLength(1);
  expect(loadingLooksIn("ProgressView { Text(words) }")).toHaveLength(1);
  expect(loadingLooksIn(".refreshable { await read() }")).toHaveLength(1);
  expect(loadingLooksIn(".redacted(reason: .placeholder)")).toHaveLength(1);
  expect(loadingLooksIn("struct RowSkeleton: View {}")).toHaveLength(1);
  expect(
    loadingLooksIn("Spinner() ProgressBar(value: 0.4) .refreshes { read() }")
  ).toEqual([]);
  const files = repoFiles(LIFE_CODE_DIR, [IOS], [".swift"]).map((path) => ({
    code: swiftCodeOf(readFileSync(join(LIFE_CODE_DIR, path), "utf8")),
    path,
  }));
  for (const [look, { allowed, pattern }] of Object.entries(LOADING_LOOKS)) {
    const found = files.filter((f) => pattern.test(f.code)).map((f) => f.path);
    expect({ found: found.toSorted(), look }).toEqual({ found: allowed, look });
  }
});

// The design system's parts, one file each. A part is shared by several screens; a piece one screen uses belongs in its
// feature folder. Adding one is the builder's call, made here in the diff; its gallery sample is checked by
// catalog-gallery.test.ts.
const APPLE_PRIMITIVES = new Set([
  "ActionPill",
  "Caps",
  "CheckLine",
  "CheckLines",
  "ChoiceCheckbox",
  "Components",
  "ComposerErrorCard",
  "CountBadge",
  "DraftPill",
  "FieldBar",
  "GroupedRowStyle",
  "ItemDisc",
  "NetworkMark",
  "NoticeBlock",
  "OnboardingNoteCard",
  "OptionCard",
  "OutOfReachNotice",
  "PageLoadNotice",
  "PageLoading",
  "PageShell",
  "PillStyle",
  "ProgressBar",
  "QuietChip",
  "RatingRow",
  "ReactionMark",
  "Row",
  "RowButton",
  "RowGroup",
  "RowMenu",
  "RowState",
  "RowSwitch",
  "RowValue",
  "SentLine",
  "Sheets",
  "SpeedPill",
  "Spinner",
  "SpringPressStyle",
  "StateDot",
  "StateGlyph",
  "StateMark",
  "StepsLine",
  "StillRing",
  "Surface",
  "TapLine",
  "TextLink",
  "ThreadItemRow",
  "TintPill",
  "View+box",
  "View+groupedRow",
  "View+identified",
  "View+readingWidth",
  "View+refreshes",
]);
const nonPrivateViews = (text: string) =>
  [...text.matchAll(NON_PRIVATE_VIEW)].length;
const viewShapeErrors = (files: Record<string, string>) =>
  Object.entries(files).flatMap(([file, text]) => {
    if (FEATURE_FIXTURES.test(file)) {
      return [];
    }
    const errors: string[] = [];
    if (nonPrivateViews(text) > 1) {
      errors.push(`${file}: multiple views`);
    }
    if (
      file.includes("/DesignSystem/") &&
      !APPLE_PRIMITIVES.has(basename(file, ".swift"))
    ) {
      errors.push(
        `${file}: feature in primitives (move it to its feature folder, or list it in APPLE_PRIMITIVES if several screens share it)`
      );
    }
    return errors;
  });
listedTest(
  "Apple feature files own one view and the design system owns only recorded primitives",
  () => {
    const files = repoFiles(
      LIFE_CODE_DIR,
      [APP, `${IOS}/LifeUI`, "apps/mac/Sources/LifeApp"],
      [".swift"]
    );
    expect(
      viewShapeErrors(
        Object.fromEntries(
          files.map((file) => [
            file,
            readFileSync(join(LIFE_CODE_DIR, file), "utf8"),
          ])
        )
      )
    ).toEqual([]);
    expect(
      viewShapeErrors({
        "Life/Bad.swift": "struct One: View {}\nstruct Two: View {}",
        "Life/DesignSystem/MatterScreen.swift": "struct MatterScreen: View {}",
      })
    ).toEqual([
      "Life/Bad.swift: multiple views",
      "Life/DesignSystem/MatterScreen.swift: feature in primitives (move it to its feature folder, or list it in APPLE_PRIMITIVES if several screens share it)",
    ]);
    expect(
      viewShapeErrors({
        "Life/Good.swift":
          "struct One: View {}\nprivate struct Detail: View {}",
      })
    ).toEqual([]);
    const spacingRule = RULES.spacing;
    if (!types.isRegExp(spacingRule)) {
      throw new TypeError("expected RegExp for RULES.spacing");
    }
    expect("VStack(spacing: 13)".match(spacingRule)).toEqual(["spacing: 13"]);
  }
);

// Exact remaining geometry inventories above are lower-only; #3011 owns their component/token retirement.
const APPLE_STYLE_EXCEPTION = {
  date: "2026-12-10",
  reasons: {
    animation:
      "A recorded preview or platform animation hook needs the platform timing API.",
    blockRadius:
      "This feature's geometric clip still uses the shared radius directly.",
    capsule: "A measured icon, slider or drawing retains its capsule geometry.",
    colour:
      "Brand artwork and platform colour conversion retain explicit colours.",
    font: "Measured marks and system intent metadata retain their explicit font geometry.",
    height:
      "Measured drawings and media frames retain intrinsic vertical geometry.",
    opacity: "A drawing or transition retains its existing opacity beat.",
    padding:
      "A measured alignment retains its original inset until its component is shared.",
    radius:
      "A drawing or platform boundary retains its existing corner geometry.",
    sleep:
      "A simulator fixture retains its record-only timing, outside product choreography.",
    spacing: "A measured optical alignment retains its exact existing gap.",
    spinner:
      "A platform-owned progress surface retains its platform indicator.",
    star: "A recorded glyph retains its original meaning until its component is replaced.",
    width:
      "Measured drawings and media frames retain intrinsic horizontal geometry.",
  } as Record<string, string>,
  tracker: "https://github.com/eric-edouard/life/issues/3011",
};
listedTest(
  "remaining Apple style exceptions have dated reasons and an open retirement tracker",
  () => {
    expect(APPLE_STYLE_EXCEPTION.tracker).toMatch(ISSUE_LINK);
    expect(APPLE_STYLE_EXCEPTION.date).toMatch(DATED_RECORD);
    for (const counts of [
      ...Object.values(CAPS),
      ...Object.values(SYSTEM_CAPS),
    ]) {
      for (const rule of Object.keys(counts)) {
        expect(APPLE_STYLE_EXCEPTION.reasons[rule]?.length).toBeGreaterThan(15);
      }
    }
  }
);

const MAC_NUMBER = /(?<![\w.$])-?\d+(?:\.\d+)?(?![\w.])/;

/** Mac views take all visual values from Brand, including fonts and stack spacing. */
export function macRawValuesOf(file: string, source: string) {
  if (
    !file.startsWith("apps/mac/Sources/LifeApp/") ||
    file.endsWith("/Brand.swift")
  ) {
    return [];
  }
  const code = swiftCodeOf(source);

  const visualCalls =
    /(?:Brand\.(?:sans|mono|system)|\.(?:opacity|lineSpacing|tracking|minimumScaleFactor|padding|frame)|cornerRadius:)\s*\(?([^)]*)\)/g;
  return [
    ...code.matchAll(/spacing:\s*-?\d|\.(?:white|black)\b/g),
    ...[...code.matchAll(visualCalls)].filter((m) =>
      MAC_NUMBER.test(m[1] ?? "")
    ),
    ...[...code.matchAll(/(?<!\?)\?(?![?.])[^?:\n]*:[^\n)}]*/g)].filter((m) =>
      MAC_NUMBER.test(m[0])
    ),
  ].map((m) => m[0]);
}

listedTest("Mac stack spacing, font sizes and colours come from Brand", () => {
  const files = repoFiles(
    LIFE_CODE_DIR,
    ["apps/mac/Sources/LifeApp"],
    [".swift"]
  );
  expect(
    files.flatMap((file) =>
      macRawValuesOf(file, readFileSync(join(LIFE_CODE_DIR, file), "utf8"))
    )
  ).toEqual([]);
  expect(
    macRawValuesOf(
      "apps/mac/Sources/LifeApp/View.swift",
      'VStack(spacing: 8) { Text("x").font(Brand.sans(12)).foregroundStyle(.white) }'
    )
  ).toHaveLength(3);
});

test("Mac style literals cannot hide in expressions or unmatched visual modifiers", () => {
  for (const source of [
    "Brand.sans(small ? 12.5 : 13.5)",
    ".opacity(enabled ? Brand.Opacity.s1 : 0.45)",
    ".lineSpacing(3)",
    ".tracking(19 * 0.06)",
    ".minimumScaleFactor(0.6)",
    "Brand.sans(Brand.TextSize.line, 600)",
    "Brand.sans(Brand.TextSize.line, ok ? Brand.Weight.s600 : 450)",
    "RoundedRectangle(cornerRadius: size * 0.22)",
  ]) {
    expect(
      macRawValuesOf("apps/mac/Sources/LifeApp/Bad.swift", source).length
    ).toBeGreaterThan(0);
  }
  expect(
    macRawValuesOf(
      "apps/mac/Sources/LifeApp/Good.swift",
      ".opacity(enabled ? Brand.Opacity.s1 : Brand.Opacity.disabled)"
    )
  ).toEqual([]);
});

// One place to type (A3): card answers use the composer. Android message drafts keep their own editor.
const CARD_FORM_FILES = new Set([
  "HandEditDraftBar.kt",
  "AdminForm.swift",
  "SignInField.swift",
  "SignInForm.swift",
  "VoicesFullScreenContent.swift",
  "SignInPart.kt",
  "AdminPart.kt",
  "VoicesPage.kt",
]);
const CARD_FIELD_PATTERN =
  /\b(?:Outlined|Basic|Landing)?TextField\b|(?<![A-Za-z0-9_])Field\(|(?<![A-Za-z0-9_])DictationField\(/g;

function cardTextFieldsOf(file: string, source: string): string[] {
  if (CARD_FORM_FILES.has(basename(file))) {
    return [];
  }
  const code = file.endsWith(".swift")
    ? swiftCodeOf(source)
    : source.replaceAll(/\/\/[^\n]*/g, "").replaceAll(/\/\*[\s\S]*?\*\//g, "");
  return [...code.matchAll(CARD_FIELD_PATTERN)].map((m) => `${file}: ${m[0]}`);
}

test("one place to type: no text field for card answers", () => {
  const iosCardFiles = repoFiles(LIFE_CODE_DIR, [`${APP}/Items`], [".swift"]);
  const androidCardFiles = [
    ...repoFiles(
      LIFE_CODE_DIR,
      ["apps/android/app/src/main/kotlin/com/ericedouard/life/cards"],
      [".kt"]
    ),
  ];
  const violations = [...iosCardFiles, ...androidCardFiles].flatMap((file) =>
    cardTextFieldsOf(file, readFileSync(join(LIFE_CODE_DIR, file), "utf8"))
  );
  expect(violations).toEqual([]);

  // Self-check: catches TextField, Field(, DictationField(, BasicTextField, OutlinedTextField in non-exempt card files.
  for (const bad of [
    'TextField("Your words", text: $words)',
    'Field(prompt: "Your words", text: $words) {}',
    "DictationField(value = words)",
    "OutlinedTextField(value = words, onValueChange = {})",
    "BasicTextField(value = words, onValueChange = {})",
  ]) {
    expect(
      cardTextFieldsOf(`${APP}/Items/BadCard.swift`, bad).length
    ).toBeGreaterThan(0);
  }
  expect(
    cardTextFieldsOf(
      `${APP}/Items/SignInForm.swift`,
      'TextField("Email", text: $t)'
    )
  ).toEqual([]);
  expect(
    cardTextFieldsOf(
      `${APP}/Items/VoicesFullScreenContent.swift`,
      'TextField("Name", text: $q)'
    )
  ).toEqual([]);
});
