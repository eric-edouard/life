import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const CHAT_HEIGHT =
  /\.defaultScrollAnchor\(\.bottom\)\s*\}\s*\.frame\(maxHeight: (?!\.infinity)/;
const SCENE_LINK = /^\[.+\](?:\(.+\)|\[.+\])$/;
/** No tab bar during onboarding or while unpaired: the tab view is drawn only past them. */
const TABS_ONCE_SET_UP =
  /if showsDedicatedOnboarding \{[\s\S]+\} else \{\s*TabView/;
const SUPERSEDED = /^superseded by `([\w-]+)`$/;

const root = join(import.meta.dir, "../..");
const read = (path: string) => readFileSync(join(root, path), "utf8");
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
    .replace(/^\s*\/\/.*$/gm, "")
    .replace(
      SHARED_WORD,
      (whole, name: string) => sharedWords.get(name) ?? whole
    );
const app = (path: string) => phone(`Life/${path}.swift`);
/** The card UI the app and the expanded notification share (`LifeUI/`). */
const ui = (name: string) => phone(`LifeUI/${name}.swift`);
/** The Ask screen, its head and its two sections. */
const askScreen = () =>
  ["CardFullScreenView", "AskHeader", "AskActionsSection", "DraftChangeSection"]
    .map((name) => app(`Items/${name}`))
    .join("\n");

// Scope each assertion to the path that actually handles the interaction. A comment about the pick is not evidence.
const library = await import(join(root, "docs/design/system/index.js"));
const checks: Record<string, () => void> = {
  "ask-row-marks": () => {
    const linkRow = app("Messaging/ChatLinkRow");
    expect(linkRow).toContain(
      "Glyph.image(.open, size: openCrop * 2.2, crop: openCrop)"
    );
    expect(linkRow).toContain("\\u{00A0}");
    expect(linkRow).toContain(".lineLimit(2)");
    expect(linkRow).toContain("ItemDisc(face: face, bare: faceSize)");
    expect(linkRow).not.toContain("Circle()");
    expect(app("Items/ItemRow")).toContain("face: face");
    expect(read("apps/server/src/host/cards/life-thread.ts")).toContain(
      'greeting: parts.length ? "Hi"'
    );
  },
  "brief-authority": () => {
    const brief = read(".claude/skills/life-design/SKILL.md");
    expect(brief).toContain("Newest explicit pick wins within scope");
    expect(brief).toContain("Label gaps picked/not built");
  },
  "chat-first-links": () => {
    const linkRow = app("Messaging/ChatLinkRow");
    expect(linkRow).toContain("struct ChatLinkRow");
    const item = app("Items/ItemRow");
    expect(item).toContain("ChatLinkRow(");
    expect(item).toContain("door?.open(.ask(");
    const tv = app("Thread/ThreadView");
    expect(tv).toContain(".scrollBounceBehavior(.always, axes: .vertical)");
    expect(tv).toContain(".scrollDismissesKeyboard(.interactively)");
  },
  "chat-window": () => {
    const url = "https://example.org/chat";
    expect(
      library.DraftBlock({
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
    const chat = ui("DraftBlock");
    expect(chat).toContain("ScrollView { chat }.defaultScrollAnchor(.bottom)");
    expect(chat).toMatch(CHAT_HEIGHT);
    expect(chat).toContain("openURL(url)");
  },
  "compact-tabs": () => {
    // Compact width: Life's glass tabs drawn once over the tab view, in the room each tab keeps under its field, the
    // system's bar hidden; hidden on the keyboard's own notice (or the field focused with none); the pill slides.
    const rootView = app("Root/RootView");
    expect(rootView).toContain("CompactTabsSlot()");
    expect(rootView).toContain(
      ".overlay(alignment: .bottom) { CompactTabs() }"
    );
    expect(rootView).toContain("isFieldFocused: isFocusedWithoutKeyboard");
    expect(rootView).toContain("UIResponder.keyboardWillShowNotification");
    expect(rootView).toContain("!isTabSidebar && sideBar == nil");
    // Regular width and the iPhone Duo keep the system's side tabs (his ruling), read in each tab's content.
    expect(rootView).toContain(".tabViewStyle(.sidebarAdaptable)");
    expect(rootView).toContain(".defaultTabBarPlacement(.sidebar)");
    expect(rootView).toContain(
      "MessagingTab().modifier(TabPlacementReader(sideBar: $sideBar, isTabSidebar: $isTabSidebar))"
    );
    expect(rootView).toContain(
      ".toolbarVisibility(systemTabBar, for: .tabBar)"
    );
    const bar = app("Root/CompactTabBar");
    expect(bar).toContain(
      ".matchedGeometryEffect(id: selection, in: pill, isSource: false)"
    );
    expect(app("Messaging/MessagingTab")).toContain("CompactTabsSlot()");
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
    expect(app("Blocks/PlaceBlock")).toContain("QuietChip(open.name");
    expect(
      phone("LifeWire/Sources/LifeWire/Thread/AnswerBlocks.swift")
    ).toContain('case .google: "Google Maps"');
    const place = app("Thread/PlaceAnswer");
    expect(place).toContain("MapsApp.offered");
    expect(place).toContain("openURL(url)");
  },
  "draft-ready-notification": () => {
    // "Draft for X is ready" with every bubble whole; the tap reads first under the skeleton, then its chat page.
    const words = phone(
      "LifeWire/Sources/LifeWire/Models/DraftReadyNotification.swift"
    );
    expect(words).toContain('"Draft for \\(name) is ready"');
    expect(words).toContain('bubbles.joined(separator: "\\n")');
    const landing = app("Messaging/DraftLandingPage");
    expect(landing).toContain("PageLoadingSkeleton(kind: .chatList)");
    expect(landing).toContain("door.replace(with: .chatPage(");
    expect(app("Root/RootView")).toContain(".draftLanding(");
  },
  "faces-stay": () => {
    const which = app("Thread/BlockView")
      .split("case .whichPerson(let people):")[1]
      ?.split("case .settings")[0];
    expect(which).not.toContain("if let say");
    expect(which).toContain(".disabled(actions.say == nil)");
    expect(app("People/PersonCards")).toContain(
      "picked == party.ref || (picked == nil && isEnabled)"
    );
  },
  "files-open-full-page": () => {
    expect(app("Items/FilePage")).toContain("QLPreviewController");
    expect(ui("DraftBlock")).toContain(".matchedTransitionSource(");
    expect(app("Field/AskAttachment")).toContain(".file(FilePresentation(");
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
    // The card's head opens the chat page; the page's open link and a message's menu open the real app.
    expect(phone("LifeUI/DraftBlock.swift")).toContain(
      'Button("See full chat"'
    );
    expect(app("Messaging/MessagingComponents")).toContain(
      "ChatOpenLink(open: open)"
    );
    expect(app("Messaging/MessageRow")).toContain("ChatOpenLink.opens(open)");
  },
  "full-screen-matter-and-ask": () => {
    const ask = askScreen();
    expect(ask).toContain("MatterBreadcrumbLink(");
    expect(ask).toContain("life.cards.beginDraftEdit(");
    expect(app("Field/AskField")).toContain("AID.askHandEdit(");
    const matter = app("Items/MatterFullScreenView");
    expect(matter).toContain("MatterControlBar(");
    expect(matter).toContain("MatterWaitStrip(");
    expect(matter).toContain("MatterCodingStrip(");
    expect(matter).toContain("MatterConversationList(");
    expect(matter).toContain("MatterStepRow(");
    expect(matter).toContain("MatterEvidenceRow(");
  },
  "glass-close-everywhere": () => {
    const sheets = app("DesignSystem/Sheets");
    const header = sheets.split("struct SheetHeader")[1]?.split("\n}")[0];
    for (const part of [
      "Button(role: .close, action: close)",
      "Glyph(.close)",
      ".buttonStyle(.glass)",
    ]) {
      expect(header).toContain(part);
    }
    expect(sheets).toContain(
      "ToolbarItem(placement: .topBarTrailing) { Button(role: .close, action: close) }"
    );
    expect(sheets).not.toContain("Palette.tile");
    expect(
      ["OnboardingPairStage", "PairMenuBarInstruction", "PairOtherOptionsSheet"]
        .map((name) => app(`Onboarding/${name}`))
        .join("\n")
    ).toContain('SheetHeader(title: "Other ways to pair"');
  },
  "home-done-or-still-on": () => {
    expect(read("apps/server/src/host/cards/life-thread.ts")).toContain(
      'says: "Done, or still on?"'
    );
    expect(read("apps/server/src/memory/reads/opening-part.ts")).toContain(
      'return c[HOW_ASKED]?.isBlocking ? "now" : "done";'
    );
  },
  "home-three-parts": () => {
    const view = app("Thread/ThreadView");
    expect(view).toContain("ForEach(opening.parts");
    expect(view).toContain("thread.showMore(part.part)");
  },
  "indigo-chat-links": () => {
    expect(app("Messaging/ChatLinkRow")).toContain(
      ".foregroundStyle(isSettled || marker == .later ? Palette.muted : Palette.ai)"
    );
    const words = ui("LifeWords") + ui("MarkdownView");
    expect(words).toContain(
      "attributes[.foregroundColor] = UIColor(Palette.ai)"
    );
    expect(words).toContain("Text(c.styled(bodyFaces).forText)");
  },
  "inline-qr-pairing": () => {
    const primitives = [
      "OnboardingPairStage",
      "PairMenuBarInstruction",
      "PairOtherOptionsSheet",
    ]
      .map((name) => app(`Onboarding/${name}`))
      .join("\n");
    expect(primitives).toContain("struct OnboardingPairStage");
    expect(primitives).toContain("struct PairMenuBarInstruction");
    expect(primitives).toContain("struct PairOtherOptionsSheet");
  },
  "inline-setup-card": () => {
    const view = app("Onboarding/OnboardingView");
    expect(view).toContain("Row(");
    expect(view).toContain("AllSetInlineCard(");
    expect(view).toContain("isOpen: whyOpen == access");
    expect(app("DesignSystem/PageShell")).toContain("struct PageShell");
  },
  "later-asks-when": () => {
    const pills = app("Items/AnswerPills");
    expect(pills).toContain("Button(UICopy.pickTime) { pickLater(nil) }");
    const ask = askScreen();
    expect(ask).toContain("LaterChoice.choices(");
    expect(
      phone("LifeWire/Sources/LifeWire/Cards/CardStanding.swift")
    ).toContain('"Back \\(');
  },
  "latest-suggestions": () => {
    expect(read(".claude/skills/life-design/SKILL.md")).toContain(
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
  },
  "messaging-message-menu": () => {
    // The lifted message's acts by what its chat takes, the reaction bar over it, Forward's sheet, and swipe to reply.
    const row = app("Messaging/MessageRow");
    expect(row).toContain("message.acts(takes: chat.takes");
    expect(row).toContain("ReactionBar(");
    expect(row).toContain("door.open(.forward(");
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
    expect(read(".claude/skills/life-design/SKILL.md")).toContain(
      "Messaging's chats are his real chats"
    );
  },
  "messaging-offline-muted": () => {
    // The one out-of-reach mark (`MessagingOutOfReach`), inline at the top of every Messaging screen with Messaging's
    // own line; never the thread's notices.
    const mark = app("Items/MessagingOutOfReach");
    expect(mark).toContain("OutOfReachNotice.of(isOffline: life.isOffline)");
    expect(mark).toContain(
      "message: notice.messagingLine(since: life.outOfReachSince)"
    );
    for (const screen of [
      "ChatListScreen",
      "ChatPage",
      "ChatSearchResults",
      "ChatInfoSheet",
    ]) {
      expect(app(`Messaging/${screen}`)).toContain("MessagingOutOfReach()");
      expect(app(`Messaging/${screen}`)).not.toContain("Notices()");
    }
  },
  "messaging-tab": () => {
    // Two tabs once paired: Life's thread with its field and pendant, and Messaging's own stack.
    const rootView = app("Root/RootView");
    expect(rootView).toContain(
      "TabView(selection: Bindable(door).selectedTab)"
    );
    expect(rootView).not.toContain("tabBarMinimizeBehavior");
    expect(rootView).toMatch(TABS_ONCE_SET_UP);
    expect(app("Messaging/MessagingTab")).toContain(
      "PageRouter(path: Bindable(door).messagingPath)"
    );
  },
  "native-answer-blocks": () => {
    for (const block of ["PlaceBlock", "QuestionBlock"]) {
      expect(app(`Blocks/${block}`)).not.toContain("CatalogComponent");
    }
    expect(read(`${ios}project.yml`)).not.toContain("a2ui");
  },
  "native-push-pages": () => {
    const rootView = app("Root/RootView");
    expect(rootView).toContain("PageRouter(path: Bindable(door).lifePath)");
    expect(rootView).toContain(
      ".navigationDestination(for: OutsideThreadDoor.Shown.self)"
    );
    const door = app("Root/OutsideThread");
    expect(door).toContain("struct OverlayPage");
    expect(door).not.toContain("zoomOverlayStage");
  },
  "onboarding-single-stage": () => {
    const flow = app("Onboarding/OnboardingFlowView");
    expect(flow).toContain(".safeAreaBar(edge: .top");
    expect(flow).toContain(".safeAreaBar(edge: .bottom");
    expect(flow).toContain(".scrollEdgeEffectStyle(.soft, for: .vertical)");
    expect(flow).toContain("AllSetCelebrationMark(");
    expect(app("Root/LaunchSplashView")).toContain(
      "struct LaunchSplashOverlay"
    );
  },
  "out-of-reach-notice-only": () => {
    const rootView = app("Root/RootView");
    expect(rootView).not.toContain('glassEffectID("offline"');
    expect(rootView).not.toContain('Text("!")');
    expect(app("Items/Notices")).toContain("id: AID.noticeOutOfReach");
  },
  // Regression case: pair-an-app-wording.
  "pair-an-app-wording": () => {
    const { steps } = JSON.parse(
      read("apps/server/src/wire/settings/mac-step-words.json")
    ) as { steps: { pair: { label: string } } };
    const { label } = steps.pair;
    expect(label).toBe("Pair an app");
    const macMenu = read("apps/mac/Sources/LifeApp/MenuBar.swift");
    const macSetup = read(
      "apps/mac/Sources/LifeApp/SetupSteps/PhoneStep.swift"
    );
    const iosOnboarding = [
      "OnboardingPairStage",
      "PairMenuBarInstruction",
      "PairOtherOptionsSheet",
    ]
      .map((name) => app(`Onboarding/${name}`))
      .join("\n");
    const oauth = read("apps/server/src/host/http/oauth.ts");
    const winTray = read("apps/server/src/host/windows/tray.ps1");
    const winSetup = read("apps/server/src/host/windows/setup/setup-steps.js");
    expect(macMenu).toContain(`"${label}…"`);
    expect(macSetup).toContain(`"${label}"`);
    expect(iosOnboarding).toContain(`then ${label}.`);
    expect(oauth).toContain(`(${label}, in Life's menu)`);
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
      ".safeAreaBar(edge: .bottom, spacing: 0) { bottomBar() }"
    );
    expect(rootView).toContain("if case .file? = page {} else { askField }");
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
    expect(ask).toContain("try? await Task.sleep(for: .seconds(1))");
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
        new RegExp(`data-theme="${theme}"\\]\\s*\\{\\s*color-scheme: ${theme};`)
      );
    }
  },
  "plain-bullets": () => {
    expect(app("Messaging/ChatLinkRow")).not.toContain("Palette.flag");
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
    expect(read("apps/server/src/memory/units/email.ts")).toContain(
      'ok: "#2c7a4b"'
    );
  },
  "send-cancellation": () => {
    expect(library.SentLine({ phase: "final" })).not.toContain("<button");
    expect(library.SentLine({ phase: "confirming" })).toContain(
      "Delete for both"
    );
    expect(askScreen()).toContain(
      "if ask.undoLine?.isEmpty == false, !isConfirmingUndo"
    );
    expect(app("DesignSystem/SentLine")).toContain("if canUndo {");
    expect(app("DesignSystem/SentLine")).toContain(
      "case .confirming(let warning):"
    );
  },
  "send-flies-to-bubble": () => {
    expect(app("Root/RootView")).toContain(
      "SendFlightCopy(flight: sendFlight)"
    );
    expect(app("Blocks/QuestionBlock")).toContain("flight.leaving(from:");
    expect(app("Thread/ThreadView")).toContain(
      "sendFlight?.launch(entryID: sent)"
    );
  },
  "settings-from-the-read": () => {
    const screen = app("Settings/SettingsScreen");
    expect(screen).toContain("struct SettingsScreen");
    expect(screen).toContain(".searchable(text: $search");
    expect(app("Settings/SettingsSectionPage")).toContain(
      "LiveSettingRow(setting: setting)"
    );
    expect(app("Settings/SettingInfoSheet")).toContain(
      "struct SettingInfoSheet"
    );
    expect(app("Pendant/PendantView")).not.toContain("settingsEntry");
    const rootView = app("Root/RootView");
    expect(rootView).toContain("GlassEffectContainer(");
    expect(rootView).toContain('.glassEffectID("primary-nav", in: navGlass)');
    expect(rootView).toContain('.glassEffectID("settings", in: navGlass)');
    expect(rootView).toContain("door.open(.settings(nil))");
    const door = app("Root/OutsideThread");
    expect(door).toContain("case settings(SettingsPlace?)");
    expect(door).toContain("case settingInfo(Setting.Info)");
  },
  "step-titled-asks-and-selection": () => {
    expect(askScreen()).not.toContain("MatterControlBar(");
    expect(app("Items/MatterFullScreenView")).toContain("closeMatter(");
    expect(ui("MarkdownView")).toContain("SelectableText(");
    expect(app("Thread/ThreadTurnQuestion")).toContain(
      ".overlay(alignment: .topLeading)"
    );
    expect(read("apps/server/src/memory/reads/your-move.ts")).toContain(
      "title: step.text"
    );
  },
  "thread-keyboard": () => {
    const view = app("Thread/ThreadView");
    expect(view).toContain(".scrollPosition($position)");
    expect(view).not.toContain("ScrollViewReader");
    const setup = app("Onboarding/OnboardingView");
    expect(setup).not.toContain("ScrollViewReader");
    expect(setup).not.toContain("scrollTo(");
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
    const type = ui("Typography");
    expect(type).toContain('threadBody = live("answer.body"');
    expect(app("Thread/AnswerView")).toContain("isAnswer: true");
    expect(read("assets/brand/tokens.css")).toContain(
      "--text-thread-body: 17px"
    );
    expect(read("assets/brand/tokens.css")).toContain(
      "--text-thread-headline: 64px"
    );
  },
  "thread-speaker-gap": () => {
    expect(
      JSON.parse(
        phone("LifeWire/Sources/LifeWire/Resources/design-basics.json")
      )["thread.speakerGap"].default
    ).toBe("40");
    expect(app("Thread/ThreadView")).toContain(
      'catalog.number("thread.speakerGap")'
    );
    expect(read("docs/design/system/system.css")).toContain(
      "margin:0 0 var(--thread-speaker-gap)"
    );
  },
  "zoom-from-row": () => {
    // A page opened from a row grows from it: the system's zoom, never a drawn one.
    expect(app("Root/OutsideThread")).toContain(
      ".navigationTransition(.zoom(sourceID:"
    );
    expect(app("Items/ItemRow")).toContain("zoomFrom: zoomID(row)");
  },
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
  .filter(([, , status]) => status === "approved")
  .map(([, id]) => id ?? "");

test("LIFE-315: shared routers keep native NavigationStack", () => {
  for (const router of ["PageRouter", "SheetRouter"]) {
    expect(phone(`Shared/${router}.swift`)).toContain("NavigationStack(");
  }
});

test("checked picks have distinct IDs, a scene, and a current acceptance check or a replacement", () => {
  expect(new Set(rows.map((m) => m[1])).size).toBe(rows.length);
  expect(approved.toSorted()).toEqual(
    [...Object.keys(checks), "semantic-answers"].sort()
  );
  expect(read("scripts/gates/design-brief.test.ts")).toContain(
    'test("semantic-answers"'
  );
  for (const [, , status, scene] of rows) {
    expect(scene).toMatch(SCENE_LINK);
    if (status === "approved, pending") {
      expect(scene).toMatch(SCENE_LINK);
    } else if (status !== "approved") {
      expect(approved).toContain(SUPERSEDED.exec(status ?? "")?.[1] ?? "");
    }
  }
});
const unfinished = rows
  .filter(([, , status]) => status === "approved, pending")
  .map(([, id]) => id ?? "");
test("every pending pick has an acceptance check that still fails", () => {
  expect(unfinished.toSorted()).toEqual(Object.keys(pending).sort());
});
for (const [id, check] of Object.entries(pending)) {
  test.failing(id, check);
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
  expect([...approved, ...unfinished].filter((id) => !seen.has(id))).toEqual(
    []
  );
});
for (const [id, check] of Object.entries(checks)) {
  test(id, check);
}
