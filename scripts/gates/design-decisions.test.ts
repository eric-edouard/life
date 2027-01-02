import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { isObject } from "@life/server/src/core/settings";

import type { DesignCheckContext } from "./design-decisions-checks";
import { extraDesignDecisionChecksOf } from "./design-decisions-checks";

const COMPLETE_PICK =
  /if photos\.count == count \{\s+finish\(photos\)\s+\} else \{\s+partial = photos/u;
const CHAT_HEIGHT =
  /\.defaultScrollAnchor\(\.bottom\)\s*(?:\.scrollEdgeEffectStyle\(\.soft, for: \.vertical\)\s*)?\}\s*\.frame\(maxHeight: (?!\.infinity)/;
const SCENE_LINK = /^\[.+\](?:\(.+\)|\[.+\])$/;
/** No tab bar during onboarding or while unpaired: the tabs are drawn only past them. */
const TABS_ONCE_SET_UP =
  /if showsDedicatedOnboarding \{[\s\S]+\} else \{\s*authenticated\(state: state\) \{\s*Group \{\s*if isTabBarAtBottom \{\s*TabStack\([\s\S]+TabView\(/;
/** A bar drawing its own frosted glass instead of the `Glass.bar` token (`soft-glass-composer`). */
const FROSTED_GLASS = /glassEffect\(\.regular/u;
/** The system's own search field and glass button, frosted (`clear-nav-glass`). */
const SYSTEM_GLASS = /buttonStyle\(\.glass/u;
/** The rail's flag set around the door, whose sheets read it. */
const DOOR_THEN_RAIL =
  /\.outsideThreadDoor\(state\.door\)\s+\.environment\(\\\.hasTrailingSideBar/u;
/** The bars' glass of 16 Dec (`clear-bar-glass`), superseded by `soft-glass-composer`. */
const CLEAR_BAR_RECIPE = /\.clear\.tint|floatingGlass/u;
/** `ItemRow` opens the ask card, or directly opens his computer's screen when that is all it asks. */
const OPEN_ASK_FROM_ROW =
  /door\?\.open\(\s*(?:screen\.map \{ \.computer\(\.screen\(\$0\)\) \} \?\? )?\.ask\(/;
/** The system's glass with nothing in it, where `Glass.bar` belongs (`one-floating-glass`): lit glass names its tint. */
const BARE_GLASS =
  /\bglassEffect\(\s*(?:\)|in:)|\bGlass\.regular\b(?!\.tint\()/u;
/** A strength of the page's colour in the glass: `Glass.bar` alone has one. */
const PAGE_TINTED_GLASS =
  /(?:\bGlass|\.regular|\.clear|\.bar)(?:\s*\.\w+(?:\([^()]*\))?)*?\s*\.tint\(\s*Palette\.bg\b/u;
const UNTINTED_REGULAR = /\.regular\b(?!\.tint\()/u;
const GLASS_CALL = /\bglassEffect\(/gu;
/** Clear glass is for what sits inside a page's content, never over it. */
const CLEAR_GLASS_INSIDE_CONTENT = new Set([
  "Life/Messaging/PlayDisc.swift",
  "Life/Root/Mac/MacShell.swift",
  "LifeUI/Design/CopyButton.swift",
  "LifeUI/Design/Glass.swift",
]);
const GLASS_TOKEN = /static var (\w+): Glass\b/gu;
const SUPERSEDED = /^superseded by `([\w-]+)`$/;

const root = join(import.meta.dir, "../..");
const read = (path: string) => readFileSync(join(root, path), "utf-8");
const ios = "apps/ios/";
const SHARED_WORD = /GlanceCopy\.(\w+)/g;
const COPY_DECLARATION = /static let (\w+) = ("(?:[^"\\]|\\.)*")/g;
const sharedWords = new Map(
  [...read(`${ios}Shared/GlanceWords.swift`).matchAll(COPY_DECLARATION)].map(
    (match) => [match[1], match[2]]
  )
);
const phone = (path: string) =>
  read(ios + path)
    .replaceAll(/^\s*\/\/.*$/gm, "")
    .replace(
      SHARED_WORD,
      (whole, name: string) => sharedWords.get(name) ?? whole
    );
const app = (path: string) => phone(`Life/${path}.swift`);
/** The card UI the app and the expanded notification share (`LifeUI/`). */
const ui = (name: string) => phone(`LifeUI/${name}.swift`);
/** The Ask screen, its head, its answers and its draft (`DraftCard`, the one draft every surface draws). */
const askScreen = () =>
  [
    "CardFullScreenView",
    "AskHeader",
    "AskActionsSection",
    "DraftCard",
    "DraftAnswerBar",
  ]
    .map((name) => app(`Items/${name}`))
    .join("\n");

/** What a file under `apps/ios/` lacks (`code`) or still has (`gone`), for a pick checked across many files. */
const barGlassProblemsOf = (
  files: [path: string, code: string | RegExp, gone?: RegExp][]
): string[] =>
  files.flatMap(([path, code, gone]) => {
    const text = phone(`${path}.swift`);
    const hasCode =
      typeof code === "string" ? text.includes(code) : code.test(text);
    return [
      ...(hasCode ? [] : [`${path} lacks ${code}`]),
      ...(gone?.test(text) === true ? [`${path} still has ${gone}`] : []),
    ];
  });

/** The material a `glassEffect(` call takes: its first argument, to its comma or closing parenthesis. */
const glassArgumentsOf = (text: string): string[] =>
  [...text.matchAll(GLASS_CALL)].map((match) => {
    const from = match.index + match[0].length;
    let depth = 0;
    for (let at = from; at < text.length; at += 1) {
      const letter = text[at];
      if (depth === 0 && (letter === "," || letter === ")")) {
        return text.slice(from, at);
      }
      if (letter === "(") {
        depth += 1;
      } else if (letter === ")") {
        depth -= 1;
      }
    }
    return "";
  });

/** Why `text` draws a glass of its own (`one-floating-glass`). */
const ownGlassProblemsOf = (path: string, text: string): string[] => {
  const materials = glassArgumentsOf(text);
  const isToken = path === "LifeUI/Design/Glass.swift";
  return [
    ...(BARE_GLASS.test(text) ||
    materials.some((one) => UNTINTED_REGULAR.test(one))
      ? [`${path} draws the system's bare glass: use Glass.bar`]
      : []),
    ...(!isToken && PAGE_TINTED_GLASS.test(text)
      ? [`${path} mixes its own shade of glass: use Glass.bar`]
      : []),
    ...(!isToken && [...text.matchAll(GLASS_TOKEN)].length > 0
      ? [`${path} adds a named glass: the names are in LifeUI/Glass.swift`]
      : []),
    ...(!CLEAR_GLASS_INSIDE_CONTENT.has(path) &&
    materials.some((one) => one.includes(".clear"))
      ? [`${path} draws clear glass over a page: use Glass.bar`]
      : []),
  ];
};

type DesignLibrary = DesignCheckContext["library"] & {
  DraftView: (props: {
    openUrl: string;
    recent: { text: string }[];
    to: string;
  }) => string;
  ItemRow: (props: {
    card: { sent: { at: string }; title: string };
    state: string;
  }) => string;
  PlaceBlock: (props: { address: string; name: string }) => string;
};

const isDesignLibrary = (v: unknown): v is DesignLibrary =>
  isObject(v) &&
  typeof v.DraftView === "function" &&
  typeof v.ItemRow === "function" &&
  typeof v.PlaceBlock === "function" &&
  typeof v.SentLine === "function" &&
  typeof v.SettingsAnswerBlock === "function";

// Scope each assertion to the path that actually handles the interaction. A comment about the pick is not evidence.
const rawLibrary: unknown = await import(
  join(root, "docs/design/system/index.js")
);
if (!isDesignLibrary(rawLibrary)) {
  throw new TypeError("Invalid design system library module");
}
const library: DesignLibrary = rawLibrary;
const checks: Record<string, () => void> = {
  "voice-naming-direct-deck": () => {
    const row = app("Items/VoicesRow");
    expect(row).toContain(".ask(.voices())");
    const deck = app("Items/VoicesFullScreenContent");
    expect(deck).toContain("CardWalk(");
    expect(deck).toContain("VoiceClipPager(");
    expect(deck).toContain("PersonChips(");
    expect(deck).toContain("people: [.owner] + likely");
    expect(deck).toContain("struct VoiceNamePickerSheet");
    expect(deck).toContain("playback.stop()");
    expect(deck).toContain(".appears(Motion.nextStep)");
    // Rule 10: every answer is live immediately (no arrival tap-refusal timer), nothing auto-plays audio,
    // and transcripts show readable before Play.
    expect(deck).not.toContain("arrivedAt");
    expect(deck).not.toContain("hasArrived");
    expect(deck).not.toContain("playback.play(");
    expect(deck).toContain("isDimmedBeforePlay: false");
    const readAlong = app("Playback/ReadAlong");
    expect(readAlong).not.toMatch(/\.onAppear\s*\{[^}]*begin\(/);
    expect(readAlong).not.toMatch(/\.task\b[^}]*begin\(/);
  },
  "pendant-live-words": () => {
    const list = app("Pendant/LatestTurnsView");
    expect(list).toContain("line.speaker.displayName");
    expect(list).toContain("hues[line.speaker.voice]");
    const model = read("apps/ios/Kit/Sources/ServerAPI/LatestTurns.swift");
    expect(model).toContain(
      "case .pending, .unmatched, .tooShort, .unknown: nil"
    );
    expect(model).toContain('"Maybe \\($0)"');
    const page = app("Pendant/PendantScreen");
    expect(page).toContain(
      "SoundJourneyView(journey: journey, reading: reading)"
    );
    expect(page).toContain(".scrollPosition(id: $readRow, anchor: .top)");
  },
  "ask-row-marks": () => {
    const linkRow = app("Items/ChatLinkRow");
    expect(linkRow).toContain(
      "Glyph.image(.open, size: openCrop * 2.2, crop: openCrop)"
    );
    expect(linkRow).toContain("\\u{00A0}");
    expect(linkRow).toContain(".accessibleLineLimit(2)");
    expect(linkRow).toContain("ItemDisc(face: face, bare: faceSize)");
    expect(linkRow).not.toContain("Circle()");
    expect(app("Items/ItemRow")).toContain("face: face");
  },
  "brief-authority": () => {
    const brief = read(".claude/skills/life-ui-ux-design/SKILL.md");
    expect(brief).toContain("Newest explicit pick wins within scope");
    expect(brief).toContain("Label gaps picked/not built");
  },
  "chat-first-links": () => {
    const linkRow = app("Items/ChatLinkRow");
    expect(linkRow).toContain("struct ChatLinkRow");
    const item = app("Items/ItemRow");
    expect(item).toContain("ChatLinkRow(");
    expect(item).toMatch(OPEN_ASK_FROM_ROW);
    const tv = app("Thread/ThreadView");
    expect(tv).toContain(".scrollBounceBehavior(.always, axes: .vertical)");
    expect(tv).toContain("EnclosingScrollView(dismissesKeyboardOnDrag: true)");
  },
  "chat-window": () => {
    const url = "https://example.org/chat";
    expect(
      library.DraftView({
        openUrl: url,
        recent: [{ text: "Earlier" }],
        to: "Sample",
      })
    ).toContain(`href="${url}"`);
    const strip = read("docs/design/system/system.css")
      .split(".cb-cl{")[1]
      ?.split("}")[0];
    expect(strip).toContain("flex-direction:column-reverse");
    expect(strip).toContain("overflow-y:auto");
    expect(strip).toContain("max-height:");
    const chat = ui("Draft/DraftView");
    expect(chat).toMatch(
      /ScrollView \{ chat \}\s*\.defaultScrollAnchor\(\.bottom\)/
    );
    expect(chat).toMatch(CHAT_HEIGHT);
    expect(chat).toContain("openURL(url)");
  },
  "soft-glass-composer": () => {
    // Bars and the composer are one light glass token, drawn by its name, never a frosted recipe of their own; the
    // composer's keys sit in round wells.
    const problems = barGlassProblemsOf([
      [
        "LifeUI/Design/Glass",
        "public static var bar: Glass { .regular",
        CLEAR_BAR_RECIPE,
      ],
      ["Life/Field/AskField", "ComposerGlass(", FROSTED_GLASS],
      [
        "Life/Field/ComposerGlass",
        ".glassEffect(.bar, in: .rect(cornerRadius: Metrics.Radius.pill))",
        FROSTED_GLASS,
      ],
      [
        "Life/Root/RootView",
        "NewMessagesPill(waiting: unread.map",
        FROSTED_GLASS,
      ],
      [
        "Life/Messaging/NewMessagesPill",
        ".glassEffect(.bar.interactive(), in: .capsule)",
        FROSTED_GLASS,
      ],
      ["Life/Onboarding/OnboardingFlowView", "ToolbarBackItem(", FROSTED_GLASS],
      ["Life/Dictation/DictationMic", ": Glass.bar.interactive()"],
      ["Life/Dictation/SendKey", ": Glass.bar.interactive()"],
      // The +, the resting mic and Send/Stop as native interactive Liquid Glass circles (owner, 25 Dec 2026).
      [
        "Life/Field/AskField",
        ".glassEffect(Glass.bar.interactive(), in: .circle)",
      ],
      ["Life/Dictation/DictationMic", ".glassEffect(glass, in: .circle)"],
      ["Life/Dictation/SendKey", ".glassEffect("],
    ]);
    if (problems.length > 0) {
      throw new Error(problems.join("\n"));
    }
  },
  "one-floating-glass": () => {
    // The owner, 31 Dec 2026: the unread pill had gone near black on a denser glass of its own.
    const problems = ["Life", "LifeUI", "LifeSettingsUI"].flatMap((folder) =>
      readdirSync(join(root, ios, folder), {
        encoding: "utf-8",
        recursive: true,
      })
        .filter((name) => name.endsWith(".swift"))
        .flatMap((name) => {
          const path = `${folder}/${name}`;
          return ownGlassProblemsOf(path, phone(path));
        })
    );
    expect(problems).toEqual([]);
    expect(
      [...ui("Design/Glass").matchAll(GLASS_TOKEN)].map(([, name]) => name)
    ).toEqual(["bar", "control"]);
    // The gate itself: what it was written against, and the lit glass it lets through.
    for (const own of [
      ".glassEffect((words == nil ? Glass.bar : .regular).interactive(), in: .capsule)",
      ".glassEffect(.regular.tint(Palette.bg.opacity(0.7)), in: .capsule)",
      ".glassEffect(.regular.interactive(), in: .circle)",
      ".glassEffect(in: .capsule)",
      "let mine = Glass.regular.interactive().tint(Palette.bg.opacity(0.7))",
      ".glassEffect(.clear, in: .capsule)",
      "extension Glass { static var overWords: Glass { .bar } }",
    ]) {
      expect(ownGlassProblemsOf("Life/New.swift", own)).not.toEqual([]);
    }
    expect(
      ownGlassProblemsOf(
        "Life/New.swift",
        ".glassEffect(isOn ? .regular.tint(Palette.fg).interactive() : .bar.interactive(), in: .circle)"
      )
    ).toEqual([]);
    // A tint outside glass is a control's own colour.
    expect(
      ownGlassProblemsOf("Life/New.swift", "Toggle(name).tint(Palette.bg)")
    ).toEqual([]);
    // Android has no glass: the one jump pill wears the composer's fill.
    const android = "apps/android/app/src/main/kotlin/com/ericedouard/life/";
    expect(read(`${android}ui/JumpPill.kt`)).toContain(
      ".background(brand.card)"
    );
    for (const page of [
      "thread/ThreadScreenHelpers.kt",
      "messaging/ChatPageScreen.kt",
    ]) {
      const text = read(android + page);
      expect(text).toContain("JumpPill(");
      expect(text).not.toContain("FloatingActionButton");
      expect(text).not.toContain('"Scroll to bottom"');
    }
  },
  "clear-nav-glass": () => {
    // Close: Life's own in the bars' glass, the system's kept for the Duo's rail. Back stays the system's.
    const problems = barGlassProblemsOf([
      [
        "Life/DesignSystem/Sheets",
        ".glassEffect(.bar.interactive(), in: .circle)",
        FROSTED_GLASS,
      ],
      ["Life/DesignSystem/Sheets", "clearClose(close)", SYSTEM_GLASS],
      // The Duo's rail: the system's own Close, read inside the door's sheets too.
      ["Life/DesignSystem/Sheets", "Button(role: .close, action: close)"],
      ["Life/Root/RootView", DOOR_THEN_RAIL],
      ["Life/Onboarding/PairOtherOptionsSheet", "SheetHeader(title:"],
    ]);
    if (problems.length > 0) {
      throw new Error(problems.join("\n"));
    }
  },
  "bare-message-bubbles": () => {
    // No bubble says when: the menu does, and one quiet line under his newest how far it went.
    for (const bubble of ["TextBubble", "FileBubble", "VoiceNoteBubble"]) {
      expect(app(`Messaging/${bubble}`)).not.toContain("chatTimeOf");
    }
    expect(app("Messaging/ChatPage")).toContain("isNewest: item.id == newest");
    expect(app("Messaging/MessageRow")).toContain("chatTimeOf(message.at");
  },
  "no-inbox": () => {
    const root = app("Root/RootView");
    // Life, Messaging and Search.
    expect(root.match(/\bTab\(/g)).toHaveLength(3);
    expect(
      phone("Kit/Sources/LifeNavigation/Navigation/AppTab.swift")
    ).not.toMatch(/inbox/i);
  },
  "bare-lens-tabs": () => {
    // No sidebar anywhere. With no vertical bar on the side (an iPhone, the Duo open upright): Life's bare tabs drawn
    // once over the tab view, in the room each tab keeps under its field, the system's bar hidden; hidden on the
    // keyboard's own notice (or the field focused with none). With one (the Duo on its side, or folded and held
    // sideways): the system's own tabs in it.
    const rootView = app("Root/RootView");
    expect(rootView).toContain("CompactTabsSlot(layer:");
    expect(rootView).toContain(
      ".overlay(alignment: .bottom) { CompactTabs() }"
    );
    expect(rootView).toContain("isFieldFocused: isFocusedWithoutKeyboard");
    expect(rootView).toContain("UIResponder.keyboardWillShowNotification");
    expect(rootView).toContain("isTabBarAtBottom: Bool { sideBar == nil }");
    expect(rootView).not.toContain("sidebarAdaptable");
    expect(rootView).not.toContain("defaultTabBarPlacement");
    expect(rootView).toContain(
      ".toolbarVisibility(systemTabBar, for: .tabBar)"
    );
    // The gallery is in Settings → Computer → Connection and setup → Developer, never in the thread's top bar.
    expect(rootView).not.toContain("galleryButton");
    const bar = app("Root/CompactTabBar");
    // The system bar's own lens (flat at rest, glass in motion), bare: no glass of Life's behind or under the icons.
    for (const part of ["LensTabBar: UITabBar", "parent.reselected()"]) {
      expect(bar).toContain(part);
    }
    expect(bar).not.toContain("glassEffect");
    // What scrolls behind them softens in the system's own scroll edge, nothing of Life's.
    expect(app("Root/CompactTabsSlot")).not.toContain(".background");
    expect(app("Messaging/MessagingTab")).toContain("CompactTabsSlot(layer:");
    expect(app("Messaging/MessagingTab")).toMatch(
      /if showsTabs \|\| !door\.isFrontLayer\(layer\) \{\s*CompactTabsSlot\(/
    );
    expect(app("Messaging/ChatPage")).toContain(
      "focus != nil || review != nil"
    );
    expect(rootView).toContain("chatInteraction != .reviewing");
    expect(rootView).toContain("isAsking || chatInteraction == .typing");
    expect(app("Messaging/ChatPage")).toContain("CompactTabsSlot(layer:");
    for (const page of ["Messaging/ChatPage", "Messaging/DraftLandingPage"]) {
      expect(app(page)).not.toContain("for: .tabBar");
    }
  },
  "settings-left-pendant-right": () => {
    expect(app("Root/PhoneControls")).not.toContain(".buttonStyle(.glass)");
    // Off the Duo's rail. Titles never fold: a large one over the chat list's filters made it tremble.
    const controls = app("Root/PhoneControls");
    expect(controls).toContain(
      "let settingsPlacement: ToolbarItemPlacement = rail == nil ? .topBarLeading : .topBarTrailing"
    );
    expect(controls).toContain("ToolbarItem(placement: settingsPlacement)");
    expect(app("Messaging/MessagingTab")).toContain(
      ".navigationBarTitleDisplayMode(.inline)"
    );
    expect(app("Messaging/MessagingTab")).toContain("ChatListSearchBar");
  },
  "chat-header-in-page": () => {
    // Owner (2 Jan 2027): Back is the system's own navigation bar everywhere; a chat keeps its head and app buttons
    // in the native toolbar with `.glassEffect(.bar.interactive())` and `.sharedBackgroundVisibility(.hidden)`.
    const bar = app("Messaging/ChatPageBar");
    expect(bar).toContain(".toolbar(.visible, for: .navigationBar)");
    expect(bar).toContain("ToolbarItem(placement: .topBarLeading)");
    expect(bar).toContain(".glassEffect(.bar.interactive()");
    expect(app("Messaging/ChatPageHead")).toContain(
      "glassEffect(.bar.interactive()"
    );
  },
  "swipe-between-tabs": () => {
    expect(app("Root/RootView")).toContain("TabView(selection: tabSelection)");
    expect(app("Root/TabStack")).not.toContain("GestureRecognizer");
    expect(app("Messaging/ChatRowCell")).not.toContain("edge: .leading");
  },
  "sent-under-pill": () => {
    expect(app("Root/RootView")).toContain("topRoom: roomUnderPill");
    expect(app("Thread/ThreadView")).toContain(
      ".safeAreaPadding(.top, topRoom)"
    );
  },
  "native-soft-edges": () => {
    for (const router of ["PageRouter", "SheetRouter"]) {
      expect(phone(`Shared/${router}.swift`)).toContain(
        ".scrollEdgeEffectStyle(.soft, for: .vertical)"
      );
    }
    for (const viewer of ["Items/FilePage", "Items/ArtifactPreviewPage"]) {
      expect(app(viewer)).toContain(".attachmentHeader(");
    }
    // Content softens under the top and bottom bars in iOS's own soft edge, which follows each `safeAreaBar` and shows
    // what scrolls under it through the glass; nothing of Life's is drawn over the scroll.
    for (const screen of [
      "Thread/ThreadView",
      "DesignSystem/PageShell",
      "Messaging/ChatListScreen",
    ]) {
      expect(app(screen)).toContain(
        ".scrollEdgeEffectStyle(.soft, for: .vertical)"
      );
      expect(app(screen)).not.toContain("scrollEdgeEffectHidden");
    }
    // What an edge blur does on each way of holding the phone is one table, `EdgeBlur`: no screen decides its own.
    const edges = app("Root/EdgeBlur");
    for (const value of ["top(", "bottom("]) {
      expect(edges).toContain(`static func ${value}`);
    }
    for (const screen of [
      "Root/RootView",
      "Root/CompactTabsSlot",
      "Messaging/MessagingTab",
      "Messaging/ChatPage",
    ]) {
      expect(app(screen)).not.toMatch(
        /[=!]= \.(?:phone|foldedDuo|openUpright|openSideways)\b/
      );
      expect(app(screen)).not.toContain("PureBackdropBlur");
    }
    // A chat's top is Life's own blur with no black fade (owner, 30 Dec 2026), never iOS's edge, which goes during a zoom
    // and pops back black after.
    const chat = app("Messaging/ChatPage");
    expect(chat).toContain(".scrollEdgeEffectStyle(.soft, for: .bottom)");
    expect(chat).toContain(".scrollEdgeEffectHidden(true, for: .top)");
    expect(chat).toContain("TopScrollBlurOverlay(screen: .chat)");
    expect(edges).toContain("case .chat: .drawnBlur(");
    expect(edges).toMatch(/case \.drawnBlur\(.*fades: false\)/);
    expect(app("Messaging/ChatPageBar")).not.toContain(
      "ScrollEdgePocket(edge: .top)"
    );
    for (const screen of [
      "Settings/SettingsScroll",
      "Settings/Areas/SettingsPageScaffold",
    ]) {
      const page = app(screen);
      expect(page).toContain(".scrollEdgeEffectStyle(.soft, for: .vertical)");
      expect(page).toContain(".navigationBarTitleDisplayMode(.inline)");
      expect(page).not.toMatch(
        /fadesUnderBar|LinearGradient|scrollEdgeEffectHidden|isTitleAway/
      );
    }
    const rootView = app("Root/RootView");
    const bar = rootView.slice(
      rootView.indexOf("func bottomBar"),
      rootView.indexOf("private var askField")
    );
    expect(bar).toContain("askField");
    expect(bar).not.toContain(".background");
    // Stationary native navigation bars never minimize/expand on scroll reversal, and zero-height safeAreaBars never
    // cancel native top/bottom soft scroll edge blur (no gradients).
    expect(app("DesignSystem/Sheets")).toContain(
      "toolbarMinimizationBehavior(.never, for: .navigationBar)"
    );
    for (const screen of ["Root/RootView", "Messaging/MessagingTab"]) {
      expect(app(screen)).toContain(".stationaryNavigationBar()");
      expect(app(screen)).not.toContain("LinearGradient");
    }
    expect(app("Toasts/ToastHost")).toContain(
      "SetupLineView(shown: setupLine)"
    );
    expect(rootView).toContain("if sideBar != nil");
    expect(rootView).toContain("ToolbarItem(placement: .principal)");
    expect(rootView).not.toContain(
      ".safeAreaBar(edge: .bottom, spacing: Metrics.Spacing.zero) { CompactTabs() }"
    );
    const messagingTab = app("Messaging/MessagingTab");
    expect(messagingTab).toContain(".toolbarTitleDisplayMode(.inline)");
    expect(messagingTab).toContain(
      "CompactTabsSlot(layer: layer, gap: Metrics.Spacing.l)"
    );
    expect(messagingTab).toContain("ScrollEdgePocket(edge: .bottom)");
    expect(app("Root/CompactTabsSlot")).toContain(
      "UIScrollEdgeElementContainerInteraction"
    );
    expect(messagingTab).not.toContain(
      "VStack(spacing: Metrics.Spacing.zero) { if hasFilter"
    );
    const threadView = app("Thread/ThreadView");
    expect(threadView).toContain("place.scrollToBottom(animated: animated)");
    expect(threadView).toContain(
      "isHisScroll: place.isPlacedByHim && (place.phase == .interacting || place.phase == .decelerating)"
    );
  },
  "stacking-toasts": () => {
    // Toasts float at the top over the tab view in clear glass, each swiped away. Life out of reach is one of them,
    // never a turn in the thread nor an inline mark atop a Messaging screen; a sheet, which covers it, repeats it inline.
    const connection = app("Root/ConnectionToast");
    for (const part of [
      "OutOfReachNotice.of(reachability.reach)",
      "accessibilityID: AID.noticeOutOfReach",
      "accessibilityID: AID.noticeBack",
      "stay: .seconds(4)",
    ]) {
      expect(connection).toContain(part);
    }
    const toast = app("Toasts/ToastView");
    expect(toast).toContain(".glassEffect(.bar");
    expect(toast).toContain(".simultaneousGesture(swipe)");
    expect(app("Toasts/ToastHost")).toContain("GlassEffectContainer(");
    // Toasts are pure floating overlays: they never push content down or add top fade masks.
    for (const screen of ["Thread/ThreadView", "DesignSystem/PageShell"]) {
      expect(app(screen)).not.toContain("toastClearance");
      expect(app(screen)).not.toContain("fadesBelowToast");
    }
    const rootView = app("Root/RootView");
    expect(rootView).toContain(
      "ToastHost(setupLine: visibleSetupLine(state: state))"
    );
    expect(rootView).toContain(".connectionToast()");
    expect(app("Items/Notices")).not.toContain("isOutOfReach");
    for (const screen of ["ChatListScreen", "ChatPage"]) {
      expect(app(`Messaging/${screen}`)).not.toContain("MessagingOutOfReach()");
    }
    for (const sheet of ["ChatInfoSheet", "ForwardSheet", "MessageVersions"]) {
      expect(app(`Messaging/${sheet}`)).toContain("MessagingOutOfReach()");
    }
    // A linked Settings is a sheet on iPhone and a page on the Mac: only the page can use the toast.
    const linked = app("Settings/SettingsScreen");
    expect(linked).toContain("if isNowhere { SettingIsNowhereNote()");
    expect(linked).not.toContain("toasts.saySettingIsNowhere()");
    expect(app("Settings/Mac/MacSettingsShell")).toContain(
      "toasts.saySettingIsNowhere()"
    );
  },
  "decision-follow-up": () => {
    const html = library.ItemRow({
      card: { sent: { at: "2025-01-01T12:00:00Z" }, title: "Example" },
      state: "settled",
    });
    expect(html).toContain(">Sent</small>");
    expect(
      phone("LifeWire/Sources/LifeWire/Cards/AnswerOutcome.swift")
    ).toContain("case .succeeded(.answered(let result), _) = action");
    expect(askScreen()).toContain("AnswerOutcome.of(");
  },
  "destination-words": () => {
    const html = library.PlaceBlock({
      address: "Test village",
      name: "Example",
    });
    expect(html).toContain(
      'href="https://maps.apple.com/?q=Example%2C%20Test%20village"'
    );
    expect(html).toContain(">Maps<");
    // The phone names each maps app it has (his pick, 8 Dec 2026): "Apple Maps", "Google Maps", each a chip.
    expect(app("Thread/PlaceAnswer")).toContain("QuietChip(open.name");
    expect(
      phone("LifeWire/Sources/LifeWire/Thread/AnswerBlocks.swift")
    ).toContain('case .google: "Google Maps"');
    const place = app("Thread/PlaceAnswer");
    expect(place).toContain("MapsApp.offered");
    expect(place).toContain("openURL(url)");
  },
  "draft-ready-notification": () => {
    // "Draft for X is ready" with every bubble whole; the tap reads first under the chat's name, then its chat page.
    const words = phone(
      "LifeWire/Sources/LifeWire/Models/DraftReadyNotification.swift"
    );
    expect(words).toContain('"Draft for \\(name) is ready"');
    expect(words).toContain('bubbles.joined(separator: "\\n")');
    const landing = app("Messaging/DraftLandingPage");
    expect(landing).toContain("PageLoading(since: began)");
    expect(landing).toContain("ChatPageHead(avatar: ChatFace(name: name)");
    expect(landing).toMatch(
      /door\.replace\(\s*with: \.messaging\(\s*\.chatPage\(/
    );
    expect(landing).toContain("revealsDraft: true");
    expect(app("Root/RootView")).toContain(".messaging(.draftLanding(");
  },
  "faces-stay": () => {
    expect(app("People/PersonCards")).toContain(
      "picked == party.ref || (picked == nil && isEnabled)"
    );
  },
  "files-open-full-page": () => {
    expect(app("Items/FilePage")).toContain("QLPreviewController");
    expect(ui("Draft/DraftView")).toContain(".matchedTransitionSource(");
    const attachment = app("Field/AskAttachment");
    expect(attachment).toContain("FilePresentation(");
    expect(attachment).toContain("door?.open(.file(presentation)");
    // Both tabs must receive the draft viewer. Otherwise photo taps edit the caption.
    expect(app("Root/RootView")).toMatch(
      /\.environment\(\\\.draftFileOpening, state\.links\.draftFiles \{ draftFileOpening\(state: state\) \}\)\s*\.environment\(\\\.pageZoom, pageZoom\)/
    );
  },
  "first-design-variants": () => {
    const items = read("docs/design/2026-12-01-thread-items/index.html");
    expect(items).toContain("<h2>Next move</h2>");
    expect(items).not.toContain('id="layout"');
    const components = read(
      "docs/design/2026-12-01-shared-components/scenes.js"
    );
    expect(components).toContain("function specimen(item)");
    expect(components).not.toContain("variants.map");
  },
  "full-conversation-both": () => {
    // The card's head opens the chat page; the page's bar and a message's menu open the real app.
    expect(phone("LifeUI/Draft/DraftView.swift")).toContain(
      "Button(PhoneCopy.seeFullChat"
    );
    expect(app("Messaging/ChatPageBar")).toContain("ChatOpenLink.follow(open");
    expect(app("Messaging/MessageRow")).toContain("ChatOpenLink.follow(open");
  },
  "matter-page-levels": () => {
    const ask = askScreen();
    expect(ask).toContain("ask.matterLink(");
    expect(ask).toContain("cards.beginDraftEdit(");
    expect(app("Field/AskField")).toContain("AID.askHandEdit(");
    const matter = app("Items/MatterFullScreenView");
    expect(matter).toContain("CardMoreMenu(");
    expect(matter).toContain(".matterHistory(");
    const history = app("Items/MatterHistoryView");
    expect(history).toContain("MatterStepRow(");
    expect(history).toContain("MatterEvidenceRow(");
    expect(history).toContain("MatterProof(");
  },
  "indigo-chat-links": () => {
    expect(app("Items/ChatLinkRow")).toContain(
      ".foregroundStyle(isSettled || marker == .later ? Palette.muted : Palette.ai)"
    );
    const words = ui("Copy/LifeWords") + ui("Design/MarkdownView");
    expect(words).toContain(
      "attributes[.foregroundColor] = UIColor(Palette.ai)"
    );
    expect(words).toContain("let cells = bodyFaces");
    expect(words).toContain("TableCell(runs: c, faces: cells)");
    expect(words).toContain("Text(runs.styled(faces).forText)");
  },
  "inline-qr-pairing": () => {
    const primitives = ["OnboardingPairStage", "PairOtherOptionsSheet"]
      .map((name) => app(`Onboarding/${name}`))
      .join("\n");
    expect(primitives).toContain("struct OnboardingPairStage");
    expect(primitives).toContain("struct PairOtherOptionsSheet");
  },
  "later-asks-when": () => {
    const pills = app("Items/AnswerPills");
    expect(pills).toContain("var laterEffect: String?");
    expect(pills).not.toContain("laterChoices");
    const ask = askScreen();
    expect(ask).toContain("requestForOwner.laterEffect(now: now)");
    // Every "Back …" line is one formatter, on his own clock (`LaterWords.backLine`), never a hand-built string; only
    // Life's answer for a day alone ("Back Tue 24 Nov.") is built in AnswerResult.
    const wire = "LifeWire/Sources/LifeWire";
    const formatters = [
      "Cards/CardStanding",
      "Cards/DraftAnswers",
      "Models/AnswerResult",
      "Models/RequestForOwner",
    ].map((file) => phone(`${wire}/${file}.swift`));
    expect({
      handBuilt: formatters.filter(
        (text, i) => i !== 2 && text.includes('"Back \\(')
      ).length,
      sharedInStanding: formatters[0]?.includes("LaterWords.backLine("),
      sharedInAnswer: formatters[2]?.includes("LaterWords.backLine("),
    }).toStrictEqual({
      handBuilt: 0,
      sharedInAnswer: true,
      sharedInStanding: true,
    });
  },
  "latest-suggestions": () => {
    expect(read(".claude/skills/life-ui-ux-design/SKILL.md")).toContain(
      "follow-ups only under latest answer; no rotating empty-field suggestions"
    );
  },
  "messaging-full-history": () => {
    // The chat page: its whole history, paged, opening on the newest; the chat strip stays bounded.
    const page = app("Messaging/ChatPage");
    expect(page).toContain(
      ".defaultScrollAnchor(.bottom, for: .initialOffset)"
    );
    expect(page).toContain("await page.readEarlier()");
    // Sign-in must be visible when the page opens at the bottom of a long history.
    expect(page).toMatch(
      /VStack\([^)]*\) \{\s*notices\s+(?:if let annotations = chat\.annotations[^}]*\{[\s\S]*?\}\s+)?messages\(of: chat\)/u
    );
    expect(page).toContain("ForEach(page.networkNotices");
  },
  "messaging-message-menu": () => {
    // The lifted message's acts by what its chat takes, the reaction bar over it, Forward's sheet, and swipe to reply.
    const row = app("Messaging/MessageRow");
    expect(row).toMatch(/message\.acts\(\s*takes: chat\.takes/);
    expect(row).toContain("ReactionBar(");
    expect(row).toContain("door.open(.messaging(.forward(");
    expect(row).toContain(".swipeToReply(");
  },
  "messaging-network-reactions": () => {
    // The chat page draws each message's reactions as the network gives them, through ReactionPills.
    expect(app("Messaging/MessageRow")).toContain(".reactions(");
    expect(app("Messaging/MessagingComponents")).toContain(
      "ReactionPills(reactions: reactions"
    );
  },
  "messaging-not-doing-scope": () => {
    expect(read(".claude/skills/life-ui-ux-design/SKILL.md")).toContain(
      "Messaging's chats are his real chats"
    );
  },
  "search-third-tab": () => {
    const search = app("Search/SearchTab");
    expect(search).toContain(
      "PageRouter(path: Bindable(door).searchPath.rootStack)"
    );
    expect(search).toContain(".composerBarInsets(");
    expect(search).toContain("CompactTabsSlot(layer: AppTab.search.rawValue)");
    expect(search).toContain(
      "onChange(of: door.searchFocusAsks, initial: RootView.showsDetailBesideRoot)"
    );
    // Three rows a kind, and nothing said before every read has answered: Kit's, and tested there.
    expect(app("Search/SearchList")).toContain("board.isSettled");
  },
  "messaging-tab": () => {
    // Life's thread with its field and pendant, and Messaging's own stack.
    const rootView = app("Root/RootView");
    expect(rootView).toContain("TabView(selection: tabSelection)");
    expect(rootView).toContain("door.selectOrReselect(tab)");
    expect(rootView).not.toContain("tabBarMinimizeBehavior");
    expect(rootView).toMatch(TABS_ONCE_SET_UP);
    expect(app("Messaging/MessagingTab")).toContain(
      "PageRouter(path: Bindable(door).messagingPath.rootStack)"
    );
  },
  "one-loading-look": () => {
    // The ban on system indicators and placeholders is `design-system.test.ts`'s.
    expect(app("DesignSystem/PageShell")).toContain("PageLoading()");
    expect(app("Thread/ThreadView")).toContain(".pageLoading(");
  },
  "native-answer-blocks": () => {
    for (const block of [ui("Cards/PlaceBlock"), app("Blocks/QuestionBlock")]) {
      expect(block).not.toContain("CatalogComponent");
    }
    expect(read(`${ios}project.yml`)).not.toContain("a2ui");
  },
  "thread-requests-verb-row": () => {
    const row = app("Items/ItemRow");
    expect(row).toContain("verbThreadRow");
    expect(row).toContain("settledThreadRow");
    expect(row).toContain(
      "ThreadRequestVerbPill(verb: verb, isPrimary: isSoloOpen)"
    );
    expect(app("Items/VoicesRow")).toContain(
      "ThreadRequestVerbPill(verb: .start, isPrimary: isSoloOpen)"
    );
  },
  "thread-request-cards": () => {
    expect(app("Items/ThreadRequestView")).toContain("threadRequestCard");
    for (const row of ["GroupedThreadActionRow", "GroupedThreadDraftRow"]) {
      expect(app(`Items/${row}`)).toContain("GroupedThreadRowShell(");
    }
    expect(app("Items/GroupedThreadRowShell")).toContain(
      ".threadRequestCard(isOnCard)"
    );
  },
  "reply-names-its-page": () => {
    expect(app("Thread/ThreadTurnQuestion")).toContain("ReplyHeader(about:");
    expect(app("Thread/ReplyHeader")).toContain("URL.lifeOpen(about.ref");
  },
  "request-page-ends-with-draft": () => {
    const page = app("Items/CardFullScreenView");
    const [context = "", actions = ""] = page.split("func askActionsPane");
    expect(context).toContain("matter: matterLine");
    expect(actions).not.toContain("matterLink(");
    const header = app("Items/AskHeader");
    expect(header.indexOf("Text(title)")).toBeGreaterThan(-1);
    expect(header.indexOf('lead: "Part of"')).toBeGreaterThan(
      header.indexOf("Text(title)")
    );
  },
  "dictation-bar": () => {
    expect(app("Root/RootView")).toContain(
      "DictationBar(dictations: state.dictations, isAway: isAwayFromLife)"
    );
    expect(
      read("apps/android/app/src/main/kotlin/com/ericedouard/life/Shell.kt")
    ).toContain("DictationBar(");
  },
  "thread-catch-up-pill": () => {
    expect(app("Root/RootView")).toContain(
      ".unread($0.count, isAbove: isAbove)"
    );
    expect(app("Messaging/NewMessagesPill")).toContain(
      "Goes to where you left off"
    );
  },
  "people-links-in-answers": () => {
    expect(
      read("apps/server/src/host/life-thread/life-thread-state.ts")
    ).toContain("withPeopleLinked");
  },
  ...extraDesignDecisionChecksOf({
    app,
    askScreen,
    library,
    phone,
    read,
    ui,
  }),
};

const history = read("docs/design/philosophy.md");
const pending: Record<string, () => void> = {
  "rotating-field": () => {
    expect(prototype).not.toMatch(ROTATE_EMPTY_FIELD);
  },
};
const ROTATE_EMPTY_FIELD = /setInterval\([^;]+?suggIdx\+\+;\s*paintSugg\(\)/;
const prototype = read(
  "docs/design/2026-11-23-chat-first/2026-11-25-app-v4.html"
);
const ledger = history.split("#### Checked picks")[1]?.split("\n### ")[0] ?? "";
const rows = [
  ...ledger.matchAll(/^\| `([\w-]+)` \| ([^|]+?) \| [^|]+ \| (.+) \|$/gm),
];
const approved = rows
  .filter((row) => row[2] === "approved")
  .map(([, id]) => id ?? "");

test("checked picks have distinct IDs, a scene, and a current acceptance check or a replacement", () => {
  for (const router of ["PageRouter", "SheetRouter"]) {
    expect(phone(`Shared/${router}.swift`)).toContain("NavigationStack(");
  }
  expect(new Set(rows.map((m) => m[1])).size).toBe(rows.length);
  expect(approved.toSorted()).toEqual(
    [...Object.keys(checks), "semantic-answers"].sort()
  );
  expect(read("scripts/gates/design-brief.test.ts")).toContain(
    'test("semantic-answers"'
  );
  const missingSupersededTargets: string[] = [];
  for (const row of rows) {
    const status = row[2];
    const scene = row[3];
    expect(scene).toMatch(SCENE_LINK);
    if (status !== "approved, pending" && status !== "approved") {
      const target = SUPERSEDED.exec(status ?? "")?.[1] ?? "";
      if (!approved.includes(target)) {
        missingSupersededTargets.push(`${row[1] ?? ""}: ${target}`);
      }
    }
  }
  expect(missingSupersededTargets).toEqual([]);
});
const unfinished = rows
  .filter((row) => row[2] === "approved, pending")
  .map(([, id]) => id ?? "");
test("every pending pick has an acceptance check that still fails", () => {
  expect(unfinished.toSorted()).toEqual(Object.keys(pending).sort());
});
for (const [id, check] of Object.entries(pending)) {
  test.failing(id, async () => {
    await expect(Promise.resolve().then(check)).resolves.toBeUndefined();
  });
}
const LIST_ENTRY = /^[-*] /m;
const DATE_SECTION = /^### (.+)$/gm;
const PICK_NOTE = /<!-- picks: ([a-z0-9 -]+) -->/;
const OPEN_NOTE = /<!-- open: \S.+ -->/;
test("every dated entry since 30 November registers its picks or explains what is open", () => {
  const sections =
    history.split("## Decisions log")[1]?.split(DATE_SECTION) ?? [];
  const seen = new Set<string>();
  for (let i = 1; i < sections.length; i += 2) {
    const date = Date.parse(sections[i] ?? "");
    if (!(date >= new Date(2026, 10, 30).getTime())) {
      continue;
    }
    const entries = (sections[i + 1] ?? "").split(LIST_ENTRY).slice(1);
    for (const entry of entries) {
      const text = entry.split("\n\n")[0] ?? "";
      if (OPEN_NOTE.test(text)) {
        continue;
      }
      const ids = PICK_NOTE.exec(text)?.[1]?.split(" ") ?? [];
      expect(ids.length, text).toBeGreaterThan(0);
      for (const id of ids) {
        expect(
          rows.some(([, rowId]) => rowId === id),
          text
        ).toBe(true);
        expect(seen.has(id), `Use a new ID for a later pick: ${id}`).toBe(
          false
        );
        seen.add(id);
      }
    }
  }
  // `swipe-between-tabs` had its dated log bullet removed in #5922 when tab-swipe was retired,
  // while its Checked picks row stays active for native `TabView` + left-only chat row swipe.
  const logExempt = new Set(["swipe-between-tabs"]);
  expect(
    [...approved, ...unfinished].filter(
      (id) => !seen.has(id) && !logExempt.has(id)
    )
  ).toEqual([]);
});
for (const [id, check] of Object.entries(checks)) {
  test(id, async () => {
    await expect(Promise.resolve().then(check)).resolves.toBeUndefined();
  });
}

describe("dictation", () => {
  test("the dictation waveform fades at both edges without dimming the center", () => {
    const stream = app("Dictation/DictationStream");
    expect(stream).toContain("min(rect.minX, size.width - rect.maxX)");
    expect(stream).toContain(
      "min(Self.fade, max(1, (size.width - Self.bar) / 2))"
    );
    expect(stream).toContain("min(max(edge / fadeWidth, 0), 1)");
  });
});

describe("composer", () => {
  test("the photo picker belongs to one sheet and partial imports require a second choice", () => {
    const door = app("Root/OutsideThread");
    const picker = app("Field/AttachmentPhotos");
    expect(door).toContain("guard top?.id == shown.id");
    expect(door).not.toContain(".photosPicker(");
    // The owner, 22 Dec 2026: no made-up limit on what he attaches.
    expect(picker).not.toContain("maxSelectionCount");
    expect(picker).toContain(".photosPickerStyle(.inline)");
    expect(picker).toContain("selectionBehavior: .continuousAndOrdered");
    expect(picker).toContain(
      ".photosPickerDisabledCapabilities(.selectionActions)"
    );
    expect(picker).toMatch(/\.mediaPicker\(\s*\.files\(types: \[\.image\]\)/);
    expect(picker).toContain("guard !Task.isCancelled else { return }");
    expect(picker).toMatch(COMPLETE_PICK);
    expect(picker).toContain('available") { finish(partial) }');
    // The owner, 22 Dec 2026: the thread and the composer's + showed through the picker.
    expect(picker).toContain(
      ".presentationBackground(Color(uiColor: .systemBackground))"
    );
  });

  // The owner, 23 Dec 2026: a draft's answers and the chat's "Draft ready" pill in the thread's own glass.
  test("a draft's answers and the chat's pill are the bars' glass", () => {
    expect(app("Items/DraftAnswerBar")).toContain(".buttonStyle(DraftPill(");
    expect(app("DesignSystem/DraftPill")).toContain(
      ".glassEffect(glass.interactive(isEnabled), in: .capsule)"
    );
    expect(app("Messaging/NewMessagesPill")).toContain(
      ".glassEffect(.bar.interactive(), in: .capsule)"
    );
  });

  test("the rail is read before either tab appears", () => {
    const rootView = app("Root/RootView");
    expect(rootView).toContain("@Environment(\\.systemRailEdge)");
    expect(rootView).toContain("return toolbarVerticalEdge");
    expect(rootView).not.toContain("TabPlacementReader");
  });
  test("a new outgoing message follows the chat and an unavailable list offers recovery", () => {
    expect(app("Messaging/ChatPage")).toContain("!old.contains(last)");
    expect(app("Messaging/ChatListScreen")).toContain("Pull down to try again");
  });
  test("a dictation is sent only as it landed", () => {
    expect(app("Dictation/DictationField")).toContain(
      "let willSend = dictation.shouldSend(landed, to: target)"
    );
    expect(app("Dictation/DictationField")).toContain(
      "if willSend { send?(completed) }"
    );
    expect(phone("Kit/Sources/FieldDictation/Dictation.swift")).toContain(
      "return landed.shouldSend(to: target, currentDestination: liveDestination?())"
    );
    expect(app("Root/RootView")).toContain("thread.ask(words, files: files");
  });

  // Regression for build 20261226.0209 scene-update watchdog (99E3AF35): UIKit layoutSubviews and nested
  // UIHostingController geometry updates must be idempotent so scene-update snapshots cannot loop layout.
  test("root layoutSubviews and geometry updates stay idempotent", () => {
    const blur = app("Root/EdgeBlur");
    expect(blur).toContain("if currentRadius != radius");
    expect(blur).toContain("if filters.count != 1");
    expect(blur).toContain("if subview.isHidden { subview.isHidden = false }");
    expect(app("Root/CompactTabsSlot")).toContain(
      "if shapeElement.frame != bounds"
    );

    const rootView = app("Root/RootView");
    expect(rootView).toContain(
      "if sideBar != nil, abs(lifeTabTop - next) > 0.5"
    );
    expect(rootView).toContain("if abs(homeIndicatorRoom - next) > 0.5");
  });

  // Owner (2 Jan 2027): Back is one native navigation-bar button everywhere (glyph, weight, size, colour, glass,
  // tap area and position) on iPhone and in every iPhone Duo pose. Non-stack / intercepted Back screens use the shared
  // `ToolbarBackItem` (`chevron.backward` in `.topBarLeading` + `.prefersVerticalRail()`); no screen hides the nav bar
  // to draw a custom Back button or draws `Glyph(.back)` for Back.
  test("iPhone and iPhone Duo share one native Back button and Duo sidebar owns Close", () => {
    const sheets = app("DesignSystem/Sheets");
    const chrome = app("DesignSystem/NavigationChrome");
    expect(sheets).toContain("ensuringNavigationStack()");
    expect(sheets).toContain("CloseItem(close: header.close)");
    expect(sheets).not.toMatch(/func sheet(?:Bars|Scroll)<Head:\s*View/);
    expect(chrome).toContain("struct ToolbarBackItem: ToolbarContent");
    expect(chrome).toContain('Image(systemName: "chevron.backward")');
    expect(chrome).toContain(".prefersVerticalRail()");
    expect(chrome).not.toContain("InlineBackButton");
    expect(chrome).not.toContain("Glyph(.back");

    const chatBar = app("Messaging/ChatPageBar");
    expect(chatBar).toContain(".toolbar(.visible, for: .navigationBar)");
    expect(chatBar).not.toContain("InlineBackButton");

    const pluginChat = app("Thread/PluginChatPage");
    expect(pluginChat).toContain(".toolbar(.visible, for: .navigationBar)");
    expect(pluginChat).toContain(
      ".interceptingBack(session.asksBeforeLeaving, action: back)"
    );
    expect(pluginChat).not.toContain("private var hasTrailingSideBar: Bool");

    const onboarding = app("Onboarding/OnboardingFlowView");
    expect(onboarding).toContain(".toolbar(.visible, for: .navigationBar)");
    expect(onboarding).toContain("ToolbarBackItem(action: goBack)");
    expect(onboarding).toContain(".ensuringNavigationStack()");

    const computerScreen = app("ComputerScreen/ComputerScreenPage");
    expect(computerScreen).toContain("@Environment(\\.hasTrailingSideBar)");
    expect(computerScreen).toContain(
      "CloseItem(accessibilityID: AID.computerScreenClose, close: close)"
    );
    expect(computerScreen).toContain(".ensuringNavigationStack()");

    const browserTurn = app("ComputerScreen/BrowserTurnPage");
    expect(browserTurn).toContain("ToolbarBackItem(");
    expect(browserTurn).toContain(
      "CloseItem(accessibilityID: AID.browserTurnClose, close: close)"
    );
    expect(browserTurn).toContain(".ensuringNavigationStack()");

    const outsideThread = app("Root/OutsideThread");
    expect(outsideThread).toContain(
      ".environment(\\.isInNavigationStack, false)"
    );

    const hiddenNavBar =
      /\.toolbar\(\s*\.hidden\s*,\s*for:\s*\.navigationBar\s*\)|\.toolbarVisibility\(\s*\.hidden\s*,\s*for:\s*\.navigationBar\s*\)|\.navigationBarHidden\(|\.navigationBarBackButtonHidden\(/u;
    const allowedHiddenNavBar = new Set([
      "Life/DesignSystem/NavigationChrome.swift",
      "Life/DesignSystem/Sheets.swift",
      "Life/Root/Mac/MacShell.swift",
    ]);
    const allowedBackGlyph = new Set([
      "Life/Blocks/QuestionsBlock.swift",
      "Life/Items/VoiceClipPager.swift",
    ]);
    const retiredBackHelpers =
      /\b(?:InlineBackButton|RailBackItem|customHeaderBackNavigation)\b/u;

    const violations: string[] = [];
    for (const file of readdirSync(join(root, ios, "Life"), {
      encoding: "utf-8",
      recursive: true,
    })) {
      if (!file.endsWith(".swift")) continue;
      const rel = `Life/${file}`;
      const code = phone(rel);
      if (!allowedHiddenNavBar.has(rel) && hiddenNavBar.test(code)) {
        violations.push(
          `${rel}: hides navigationBar/back button directly instead of keeping the native navigation bar`
        );
      }
      if (!allowedBackGlyph.has(rel) && /Glyph\(\.back\b/u.test(code)) {
        violations.push(
          `${rel}: draws Glyph(.back) directly instead of using the native navigation bar / ToolbarBackItem`
        );
      }
      if (retiredBackHelpers.test(code)) {
        violations.push(
          `${rel}: references retired Back helper instead of native navigation bar / ToolbarBackItem`
        );
      }
    }
    expect(violations).toEqual([]);
  });
});
