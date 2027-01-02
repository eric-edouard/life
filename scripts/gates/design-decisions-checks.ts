import { expect } from "bun:test";

import { z } from "zod";

export interface DesignCheckContext {
  app: (path: string) => string;
  askScreen: () => string;
  library: {
    SentLine: (props: { phase: string }) => string;
    SettingsAnswerBlock: (props: { keys: string[] }) => string;
  };
  phone: (path: string) => string;
  read: (path: string) => string;
  ui: (name: string) => string;
}

const MacStepWords = z.object({
  steps: z.object({ pair: z.object({ label: z.string() }) }),
});

const DesignBasics = z.object({
  "thread.speakerGap": z.object({ default: z.string() }),
});

export function extraDesignDecisionChecksOf({
  app,
  askScreen,
  library,
  phone,
  read,
  ui,
}: DesignCheckContext): Record<string, () => void> {
  return {
    "native-push-pages": () => {
      const rootView = app("Root/RootView");
      expect(rootView).toContain(
        "PageRouter(path: Bindable(state.door).lifePath.rootStack)"
      );
      expect(rootView).toContain(
        ".navigationDestination(for: OutsideThreadDoor.Shown.self)"
      );
      expect(app("Root/Phone/PhoneShell")).toContain(
        "var rootStack: Self { self }"
      );
      expect(app("Root/Mac/MacShell")).toContain(
        "var rootStack: Self { .constant([]) }"
      );
      const door = app("Root/OutsideThread");
      expect(door).toContain("struct OverlayPage");
      expect(door).toContain(
        "RoutePageContent.view(for: page.what, life: life)"
      );
      const content = app("Root/RoutePageContent");
      expect(content).toContain("switch route {");
      expect(door + content).not.toContain("zoomOverlayStage");
    },
    "phone-setup-day": () => {
      const flow = app("Onboarding/OnboardingFlowView");
      expect(flow).toContain("DayTrack(");
      expect(flow).toContain("DayFinale(");
      expect(flow).toContain("walk.next(after:");
      expect(app("Onboarding/Day/DayPage")).toContain(".stageElement(");
      expect(app("Root/LaunchSplashView")).toContain(
        "struct LaunchSplashOverlay"
      );
    },
    // Regression case: pair-an-app-wording.
    "pair-an-app-wording": () => {
      const { steps } = MacStepWords.parse(
        JSON.parse(read("apps/server/src/wire/settings/mac-step-words.json"))
      );
      const { label } = steps.pair;
      expect(label).toBe("Pair an app");
      const macMenu = read("apps/mac/Sources/LifeApp/MenuBar.swift");
      const macSetup = read(
        "apps/mac/Sources/LifeApp/SetupSteps/PairStep.swift"
      );
      const iosOnboarding = ["OnboardingPairStage", "PairOtherOptionsSheet"]
        .map((name) => app(`Onboarding/${name}`))
        .concat(ui("Copy/PhoneCopy"))
        .join("\n");
      const oauth = read("apps/server/src/host/connector/oauth-page.ts");
      const winTray = read("apps/server/src/host/windows/tray.ps1");
      const winSetup = read(
        "apps/server/src/host/windows/setup/setup-steps.js"
      );
      expect(macMenu).toContain(`"${label}…"`);
      expect(macSetup).toContain(`"${label}"`);
      expect(iosOnboarding).toContain(`then ${label}.`);
      expect(oauth).toContain("Code from Life, in Connected apps");
      expect(winTray).toContain(`"${label}"`);
      expect(winSetup).toContain(`<h2 class="q">${label}</h2>`);
      for (const surface of [
        macMenu,
        macSetup,
        iosOnboarding,
        oauth,
        winTray,
        winSetup,
      ]) {
        expect(surface).not.toContain("Pair iPhone");
        expect(surface).not.toContain("Pair another iPhone");
        expect(surface).not.toContain("Open Life on your phone");
        expect(surface).not.toContain("Connecting ChatGPT or Claude?");
      }
    },
    "persistent-input-and-zoom-blur": () => {
      const rootView = app("Root/RootView");
      expect(rootView).toContain(
        ".safeAreaBar(edge: .bottom, spacing: Metrics.Spacing.zero) { bottomBar() }"
      );
      expect(rootView).toMatch(
        /let hasComposer = !state\.isTypingSecret && \(page\?\.what\.isFieldPage \?\? true\)[\s\S]*?if hasComposer \{[\s\S]*?ChatComposer\(target: chat, review: review, ask: ask\)[\s\S]*?\} else \{\s*askField\(under: page, state: state\)\s*\}/
      );
      expect(app("Root/OutsideThread")).toMatch(
        /var isFieldPage: Bool \{\s*switch self \{\s*case \.file, \.artifact, \.pendant, \.settings\b[\s\S]*?:\s*false\s*default: true\s*\}\s*\}/
      );
      expect(rootView).toContain("door.closeOverlays()");
      expect(rootView).not.toContain("ZoomBackdropBlur");
      expect(rootView).toContain(
        "door.replace(with: .ask(.notification(pushId: pushId, kept: card, origin: origin, client: client)))"
      );
      const field = app("Field/AskField");
      expect(field).toContain("if let draftEdit {");
      expect(field).toContain("AID.askHandEdit(");
      const ask = askScreen();
      expect(ask).toContain("struct CardFullScreenView");
      expect(ask).toContain("DraftDelivery(action)");
      expect(ask).toContain("try await Task.sleep(for: .seconds(1))");
      expect(ask).toContain("resignKeyboard()");
    },
    "phone-appearance": () => {
      const choices = library.SettingsAnswerBlock({ keys: ["appear"] });
      for (const word of ["Auto", "Dark", "Light"]) {
        expect(choices).toContain(`>${word}</button>`);
      }
      // Life holds it (`phone.appearance`); the phone carries it out.
      const appearance = app("Settings/Appearance");
      expect(appearance).toContain(
        "init(_ setting: PhoneSettingValues.Appearance)"
      );
      for (const mode of ["auto", "dark", "light"]) {
        expect(appearance).toContain(
          `case .${mode}: ${mode === "auto" ? "nil" : `.${mode}`}`
        );
      }
      expect(app("Root/RootView")).toContain(
        ".preferredColorScheme(appearance.scheme)"
      );
      const css = read("assets/brand/tokens.css");
      for (const theme of ["light", "dark"]) {
        expect(css).toMatch(
          new RegExp(
            `data-theme="${theme}"\\]\\s*\\{\\s*color-scheme: ${theme};`
          )
        );
      }
    },
    "plain-bullets": () => {
      expect(app("Items/ChatLinkRow")).not.toContain("Palette.flag");
    },
    "quiet-show-more": () => {
      expect(app("Items/CardList")).toContain(
        'TintPill(title: "Show \\(more) more")'
      );
      expect(app("DesignSystem/TintPill")).toContain(".pillFill(Palette.wash)");
    },
    "sage-brand-green": () => {
      expect(read("assets/brand/tokens.css")).toContain(
        "--ok: light-dark(#2c7a4b, #78b88a)"
      );
      expect(phone("Shared/Palette.swift")).toContain(
        "static let ok = token(dark: 0x78b88a, light: 0x2c7a4b)"
      );
      expect(read("apps/mac/Sources/LifeApp/Brand.swift")).toContain(
        "static let ok = Color(light: 0x2c7a4b, dark: 0x78b88a)"
      );
      expect(read("apps/server/src/host/outputs/report-mail.ts")).toContain(
        'ok: "#2c7a4b"'
      );
    },
    "send-cancellation": () => {
      expect(library.SentLine({ phase: "final" })).not.toContain("<button");
      expect(library.SentLine({ phase: "confirming" })).toContain(
        "Unsend for everyone"
      );
      expect(askScreen()).toContain(
        "if ask.undoLine?.isEmpty == false, !state.isConfirmingUndo"
      );
      expect(app("DesignSystem/SentLine")).toContain("if canUndo {");
      expect(app("DesignSystem/SentLine")).toContain(
        "case .confirming(let warning):"
      );
    },
    "send-in-place": () => {
      expect(app("Root/RootView")).not.toContain("SendFlightCopy");
      expect(app("Thread/ThreadView")).toContain("ThreadTurnQuestion(");
      // His message stands in the draft's own bubble: the swap itself never animates.
      expect(app("Messaging/ChatPageSends")).toContain(
        ".transition(.identity)"
      );
    },
    "settings-from-the-read": () => {
      const screen = app("Settings/SettingsScreen");
      expect(screen).toContain("struct SettingsScreen");
      expect(app("Settings/Areas/SettingsListPages")).toContain(
        ".searchable(text: $search"
      );
      expect(app("Settings/SettingsSectionPage")).toContain(
        "LiveSettingRow(setting: setting)"
      );
      expect(app("Settings/SettingInfoSheet")).toContain(
        "struct SettingInfoSheet"
      );
      expect(app("Pendant/PendantView")).not.toContain("settingsEntry");
      const rootView = app("Root/RootView");
      const phoneControls = app("Root/PhoneControls");
      // Two buttons, never merged, and each page grows out of its own in the native bar (the owner, 23 Dec 2026).
      expect(rootView).toMatch(
        /\.modifier\(\s*PhoneControls\(\s*scope: Self\.lifeScope,\s*isRailOnly: state\.isSessionPillExpanded,\s*centerY: \$settingsCenterY\)\s*\)/
      );
      expect(phoneControls).toContain(
        "measured(SettingsButton(scope: scope), SettingsButton.zoomID(scope))"
      );
      expect(phoneControls).toMatch(
        /measured\(\s*PendantButton\(scope: scope(?:, pendantState: onboarding\.pendantState)?\),\s*PendantButton\.zoomID\(scope\)\)/
      );
      expect(phoneControls).toContain("BarZoomSources(places: places,");
      expect(phoneControls).toContain("door.open(.settings(.root(nil)),");
      const door = app("Root/OutsideThread");
      const routes = app("Root/OutsideThreadRoutes");
      expect(door).toContain("case settings(SettingsRoute)");
      expect(routes).toContain("case root(SettingsPlace?)");
      expect(routes).toContain("case info(Setting.Info)");
    },
    "step-titled-asks-and-selection": () => {
      expect(app("Items/MatterFullScreenView")).toContain("closeMatter(");
      expect(ui("Design/MarkdownView")).toContain("SelectableText(");
      expect(app("Thread/ThreadTurnQuestion")).toContain(
        ".overlay(alignment: .topLeading)"
      );
      expect(read("apps/server/src/memory/needs-owner/your-move.ts")).toContain(
        "title: step.text"
      );
    },
    "thread-keyboard": () => {
      const view = app("Thread/ThreadView");
      expect(view).toContain(".scrollPosition($position)");
      expect(view).not.toContain("ScrollViewReader");
      const rootView = app("Root/RootView");
      expect(rootView).toContain(".safeAreaBar(edge: .bottom");
      expect(rootView).not.toContain("fieldHeight");
    },
    "thread-question-bubble": () => {
      expect(app("Thread/ThreadTurnQuestion")).toContain(
        ".frame(maxWidth: .infinity, alignment: .trailing)"
      );
      expect(read("docs/design/system/system.css")).toContain(
        "align-self:flex-end"
      );
    },
    "thread-reading-size": () => {
      const type = ui("Design/Typography");
      expect(type).toContain('threadBody = live("answer.body"');
      expect(app("Thread/AnswerView")).toContain("isAnswer: true");
      expect(read("assets/brand/tokens.css")).toContain(
        "--text-thread-body: 17px"
      );
      expect(read("assets/brand/tokens.css")).toContain(
        "--text-thread-headline: 48px"
      );
    },
    "thread-speaker-gap": () => {
      const basics = DesignBasics.parse(
        JSON.parse(
          phone("LifeWire/Sources/LifeWire/Resources/design-basics.json")
        )
      );
      expect(basics["thread.speakerGap"].default).toBe("28");
      expect(app("Thread/ThreadView")).toContain(
        'catalog.number("thread.speakerGap")'
      );
      expect(read("docs/design/system/system.css")).toContain(
        "margin:0 0 var(--thread-speaker-gap)"
      );
    },
    "write-receipts-inline": () => {
      const row = app("Thread/WriteReceiptRow");
      expect(row).toContain("static let inlineChangesCap = 3");
      expect(row).toContain("Glyph(.tick");
      expect(row).toContain(".foregroundStyle(Palette.ok)");
      expect(row).toContain("Text(verbatim: line)");
      expect(app("Thread/ThreadView")).toContain(
        "WriteReceiptRow(receipt: receipt)"
      );
    },
    "write-receipts-open": () => {
      expect(app("Thread/WriteReceiptRow")).toContain("ChatLinkRow(");
      const row = app("Items/ChatLinkRow");
      expect(row).toContain(".foregroundStyle(Palette.ok)");
      expect(row).toContain("SpringPressStyle(");
      expect(row).toContain(
        "minHeight: marker == .confirmed ? Metrics.tapTarget"
      );
    },
    "zoom-from-row": () => {
      // A page opened from a row grows from it: the system's zoom, never a drawn one.
      expect(app("Root/OutsideThread")).toContain(
        ".navigationTransition(.zoom(sourceID:"
      );
      expect(app("Items/ItemRow")).toContain("zoom: .from(zoomID(row))");
    },
  };
}
