import CoreGraphics
import LifeWire
@testable import LifeNavigation
import Foundation
import Testing

/// A made-up page: an ask, another field page, a file, a chat page (always Messaging's), or a modal.
enum FakePage: TabbedPage {
    case ask(UUID), matter, person, pendant, file, chat, landing, settings, forward, recovery, reconnect

    var coversRoot: Bool { if case .pendant = self { true } else { false } }

    var modalNavigation: ModalNavigation? {
        switch self {
        case .settings: .settings;
        case .forward: .forward;
        default: nil
        }
    }
    var isReconnect: Bool { if case .reconnect = self { true } else { false } }
    var tab: AppTab? {
        switch self {
        case .chat, .landing: .messaging
        default: nil
        }
    }
    var isLanding: Bool { if case .landing = self { true } else { false } }
    var isPushed: Bool {
        switch self {
        case .settings, .forward, .recovery, .reconnect: false
        default: true
        }
    }
    var isFieldPage: Bool { if case .file = self { false } else { true } }
    var askID: UUID? { if case .ask(let id) = self { id } else { nil } }
    var hidesTabs: Bool { if case .file = self { true } else { false } }
}

/// The pages a `TabbedPages` closed, in the order their files were dropped.
@MainActor final class Dropped {
    var ids: [UUID] = []
    lazy var pages = TabbedPages<FakePage> { self.ids.append($0) }
}

@MainActor @Test func tryingAgainKeepsASettingsLinkWaitingAndLeavingEndsIt() {
    let pages = TabbedPages<FakePage> { _ in }
    // Settings in its own sheet.
    #expect(pages.settingsLinkStand() == .left)
    pages.open(.settings)
    #expect(pages.settingsLinkStand() == .inFront)
    pages.open(.reconnect)
    #expect(pages.settingsLinkStand() == .reconnecting)
    // Closed, whether the computer answered or not: the link goes on from there.
    pages.closeModal(from: 1)
    #expect(pages.settingsLinkStand() == .inFront)
    // Another sheet, one over "Try again", a page, "Try again" from that page, and Close all leave it.
    pages.open(.recovery)
    #expect(pages.settingsLinkStand() == .left)
    pages.closeModal(from: 1)
    pages.open(.reconnect)
    pages.open(.recovery)
    #expect(pages.settingsLinkStand() == .left)
    pages.closeModal(from: 1)
    pages.settingsPath = [SettingsStep(.area(.computer))]
    #expect(pages.settingsLinkStand() == .left)
    pages.open(.reconnect)
    #expect(pages.settingsLinkStand() == .left)
    pages.closeModal(from: 0)
    #expect(pages.settingsLinkStand() == .left)

    // Settings as a page, in the Mac's window.
    #expect(pages.settingsLinkStand(pagesOver: 0) == .inFront)
    pages.open(.reconnect)
    #expect(pages.settingsLinkStand(pagesOver: 0) == .reconnecting)
    #expect(pages.settingsLinkStand(pagesOver: 1) == .left)
    pages.closeModal(from: 0)
    pages.open(.recovery)
    #expect(pages.settingsLinkStand(pagesOver: 0) == .left)
}

/// Regression case `messaging-thread-boundary`: each tab's pages stay on its own path, and every close path touches
/// only what it names.
@MainActor @Test func eachTabKeepsItsOwnPagesAndEveryClosePathDropsWhatItClosed() {
    let dropped = Dropped()
    let pages = dropped.pages
    pages.open(.ask(UUID()))
    let ask = pages.shown[0].id
    #expect(pages.isTopLayer(ask, in: .life))
    #expect(!pages.isTopLayer(nil, in: .life))

    // A chat page opened from Life selects Messaging, and never goes on Life's path.
    pages.open(.chat)
    let chat = pages.shown[1].id
    #expect(pages.selectedTab == .messaging)
    #expect(pages.lifePath.map(\.id) == [ask])
    #expect(pages.messagingPath.map(\.id) == [chat])
    #expect(!pages.isTopLayer(ask, in: .life))
    #expect(!pages.isTopLayer(nil, in: .life))
    #expect(pages.isTopLayer(chat, in: .messaging))

    // A file opened from the chat page is Messaging's.
    pages.open(.file)
    #expect(pages.messagingPath.count == 2)
    #expect(pages.lifePath.map(\.id) == [ask])

    // Any modal makes every page's false.
    pages.open(.settings)
    #expect(!pages.isTopLayer(pages.messagingPath.last?.id, in: .messaging))
    pages.closeModal(from: 0)
    #expect(pages.isTopLayer(pages.messagingPath.last?.id, in: .messaging))

    // A Settings page is in front only with nothing over it: no page after it, no sheet.
    #expect(pages.isUncovered(.area(.computer)))
    pages.open(.settings)
    pages.settingsPath = [SettingsStep(.area(.computer))]
    #expect(pages.settingsPath.last?.zoomFrom == nil)
    #expect(pages.isUncovered(.area(.computer)))
    pages.settingsPath.append(SettingsStep(.computerSleep, zoomFrom: "row"))
    #expect(pages.settingsPath.last?.zoomFrom == "row")
    #expect(!pages.isUncovered(.area(.computer)))
    pages.settingsPath.removeLast()
    pages.open(.forward)
    #expect(!pages.isUncovered(.area(.computer)))
    pages.closeModal(from: 0)

    // Messaging's back pops its own path only.
    pages.closeOverlays()
    #expect(pages.messagingPath.isEmpty)
    #expect(pages.lifePath.map(\.id) == [ask])

    // A link into Messaging keeps Life's pages; one into Life keeps Messaging's and selects Life.
    pages.replace(with: .chat)
    let replacedChat = pages.messagingPath[0].id
    #expect(pages.lifePath.map(\.id) == [ask])
    pages.replace(with: .ask(UUID()))
    #expect(pages.selectedTab == .life)
    #expect(pages.messagingPath.map(\.id) == [replacedChat])
    #expect(pages.lifePath.count == 1 && pages.lifePath[0].id != ask)
    #expect(pages.isTopLayer(pages.lifePath[0].id, in: .life))

    // A modal target closes Life's pages and every modal, keeping Messaging's and the selected tab.
    pages.selectedTab = .messaging
    pages.open(.settings)
    pages.replace(with: .settings)
    #expect(pages.modals.count == 1)
    #expect(pages.lifePath.isEmpty)
    #expect(pages.messagingPath.map(\.id) == [replacedChat])
    #expect(pages.selectedTab == .messaging)

    // Back to the thread from Messaging: Life's pages and the modals go, Messaging's stay, Life is selected.
    pages.selectedTab = .life
    pages.open(.ask(UUID()))
    pages.selectedTab = .messaging
    pages.closeAll(in: .life)
    #expect(pages.shown.map(\.id) == [replacedChat])
    #expect(pages.isTopLayer(nil, in: .life))
    #expect(pages.selectedTab == .life)

    // Back to Messaging from Life: Messaging's pages go, Life's stay, Messaging is selected.
    pages.open(.matter)
    let lifePage = pages.shown.last!.id
    pages.closeAll(in: .messaging)
    #expect(pages.shown.map(\.id) == [lifePage])
    #expect(pages.messagingPath.isEmpty)
    #expect(pages.selectedTab == .messaging)

    // Another pairing: everything goes and Life is selected.
    pages.selectedTab = .messaging
    pages.open(.settings)
    pages.closeAll()
    #expect(pages.shown.isEmpty)
    #expect(pages.selectedTab == .life)

    // Every page opened was dropped once, when it closed.
    #expect(dropped.ids.count == 13)
    #expect(Set(dropped.ids).count == dropped.ids.count)
}

@MainActor @Test func theSystemBackDropsThePagesItPopped() {
    let dropped = Dropped()
    let pages = dropped.pages
    pages.open(.matter)
    pages.open(.file)
    let (matter, file) = (pages.shown[0].id, pages.shown[1].id)
    var closed = 0
    pages.open(.settings) { closed += 1 }
    pages.lifePath = [pages.lifePath[0]]
    #expect(dropped.ids == [file])
    #expect(pages.modals.count == 1)
    pages.closeAll(in: .life)
    #expect(dropped.ids.count == 3 && dropped.ids.contains(matter))
    #expect(closed == 1)
}

/// Regression case `chat-page-never-asks-life`: Life's field reads Life's pages only, so a trip to Messaging never
/// changes what it speaks to (no naming or draft-edit cleanup, no owner change), while a link into Life still does.
@MainActor @Test func aTripToMessagingNeverChangesWhatLifesFieldSpeaksTo() {
    let pages = TabbedPages<FakePage> { _ in }
    let askID = UUID()
    pages.open(.ask(askID))
    let ask = pages.shown[0].id
    let life = { (pages.fieldPages.map(\.id), pages.askPages, pages.topField?.askID) }
    let before = life()
    #expect(before == ([ask], [askID], askID))

    pages.selectedTab = .messaging
    #expect(life() == before)
    pages.open(.chat)
    #expect(life() == before)
    pages.open(.settings)  // the chat's info sheet
    #expect(life() == before)
    pages.open(.file)  // a file pushed from the chat page is Messaging's, and no field page
    #expect(life() == before)
    #expect(pages.messagingPath.last?.what.isFieldPage == false)
    pages.closeModal(from: 0)
    pages.selectedTab = .life
    #expect(life() == before)
    #expect(pages.isTopLayer(ask, in: .life))

    // A link into Life while Messaging is selected changes them.
    pages.selectedTab = .messaging
    let linked = UUID()
    pages.replace(with: .ask(linked))
    #expect(pages.askPages == [linked])
    #expect(pages.topField?.askID == linked)
}

/// Search keeps its own pages; a chat opened from one of them is Messaging's, and Search is as he left it. Tapped again at
/// its root, its field takes the keyboard.
@MainActor @Test func searchHoldsItsOwnPagesAndTakesTheKeyboardOnASecondTap() {
    let pages = TabbedPages<FakePage> { _ in }
    #expect(pages.selectOrReselect(.search) == .noChange)
    #expect(pages.selectOrReselect(.search) == .focusField)
    #expect(!pages.hasLifeComposer)
    pages.open(.matter)
    #expect(pages.searchPath.count == 1 && pages.lifePath.isEmpty)
    #expect(pages.topField == nil)
    pages.open(.chat)
    #expect(pages.selectedTab == .messaging && pages.searchPath.count == 1)
    pages.selectedTab = .search
    #expect(pages.selectOrReselect(.search) == .poppedOverlays)
    pages.open(.matter)
    #expect(pages.dismissPages(where: { _ in true }))
    #expect(pages.searchPath.isEmpty)
}

/// The field's pages change only on a push or a dismiss, never on a tab switch, so a draft edit outlives one.
@MainActor @Test func fieldPagesStayAcrossTabSwitches() {
    let pages = TabbedPages<FakePage> { _ in /* no-op */ }
    let ask = UUID()
    pages.open(.ask(ask))
    let mounted = pages.fieldPages.map(\.id)
    #expect(mounted.count == 1)
    for tab in [AppTab.messaging, .life] {
        pages.selectedTab = tab
        #expect(pages.fieldPages.map(\.id) == mounted)
        #expect(pages.topField?.askID == ask)
    }
    pages.closeOverlays()
    #expect(pages.fieldPages.isEmpty)
}

/// Regression case `compact-tabs-hide-on-focus`: compact width shows Life's own tabs, hidden while the keyboard is up
/// or the field is focused without one, or under a page that hides them (a file preview), back once it closes; regular
/// width or the Duo's side rail always leaves them to the system.
@MainActor @Test func compactTabsShowUnlessTypingOrUnderAPageThatHidesThem() {
    let pages = Dropped().pages
    #expect(pages.tabsShown(isTabBarAtBottom: true, isKeyboardUp: false, isFieldFocused: false) == .compact)
    #expect(pages.tabsShown(isTabBarAtBottom: true, isKeyboardUp: true, isFieldFocused: false) == .hidden)
    // The field focused with no software keyboard (a hardware keyboard, dictation): hidden all the same.
    #expect(pages.tabsShown(isTabBarAtBottom: true, isKeyboardUp: false, isFieldFocused: true) == .hidden)
    #expect(pages.tabsShown(isTabBarAtBottom: false, isKeyboardUp: false, isFieldFocused: true) == .system)
    #expect(pages.tabsShown(isTabBarAtBottom: false, isKeyboardUp: true, isFieldFocused: false) == .system)

    // A conversation keeps the tabs. Only the full-screen file preview above it hides them.
    pages.open(.ask(UUID()))
    #expect(pages.tabsShown(isTabBarAtBottom: true, isKeyboardUp: false, isFieldFocused: false) == .compact)
    pages.open(.chat)
    #expect(pages.tabsShown(isTabBarAtBottom: true, isKeyboardUp: false, isFieldFocused: false) == .compact)
    #expect(pages.tabsShown(isTabBarAtBottom: false, isKeyboardUp: false, isFieldFocused: false) == .system)
    pages.open(.file)
    #expect(pages.tabsShown(isTabBarAtBottom: true, isKeyboardUp: false, isFieldFocused: false) == .hidden)
    pages.messagingPath = Array(pages.messagingPath.prefix(1))
    #expect(pages.tabsShown(isTabBarAtBottom: true, isKeyboardUp: false, isFieldFocused: false) == .compact)

    // Back on Life, its ask page on top: shown, the chat page still open on Messaging.
    pages.selectedTab = .life
    #expect(pages.tabsShown(isTabBarAtBottom: true, isKeyboardUp: false, isFieldFocused: false) == .compact)
    pages.selectedTab = .messaging
    pages.messagingPath = []
    #expect(pages.tabsShown(isTabBarAtBottom: true, isKeyboardUp: false, isFieldFocused: false) == .compact)
}

@MainActor @Test func modalPathsBelongToTheDoorAndResetOnlyWhenTheirModalCloses() {
    let pages = TabbedPages<FakePage>()
    pages.open(.settings)
    pages.settingsPath = [SettingsStep(.section("made-up-section"))]
    pages.open(.forward)
    pages.forwardPath = [ChatRef(source: "test", key: "made-up-chat")]
    // What holds its Send opens over it: the chat he picked stands when that closes, and goes with another pairing.
    pages.open(.recovery)
    pages.closeModal(from: 2)
    #expect(pages.forwardPath.count == 1)
    pages.closeModal(from: 1)
    #expect(pages.forwardPath.isEmpty)
    #expect(pages.settingsPath.count == 1)
    pages.replace(with: .chat)
    #expect(pages.settingsPath.isEmpty)
    #expect(pages.selectedTab == .messaging)
}

/// Regression case `draft-landing-never-strays`: a draft-ready tap still reading on Messaging closes when he goes
/// elsewhere (another notification, a link to the thread), so it never lands under him later; the pages he opened on
/// Messaging himself stay.
@MainActor @Test func aPageStillLandingClosesWhicheverTabHoldsIt() {
    let dropped = Dropped()
    let pages = dropped.pages
    pages.replace(with: .landing)
    let landing = pages.shown[0].id
    #expect(pages.selectedTab == .messaging)
    pages.replace(with: .ask(UUID()))
    #expect(pages.selectedTab == .life)
    #expect(pages.messagingPath.isEmpty)
    #expect(dropped.ids == [landing])

    pages.replace(with: .landing)
    pages.closeAll(in: .life)
    #expect(pages.shown.isEmpty)

    pages.replace(with: .chat)
    pages.closeAll(in: .life)
    #expect(pages.messagingPath.count == 1)
}

/// Regression case `duo-turn-keeps-tabs`: turning the iPhone Duo posts a keyboard show notice of no height, ending
/// under the screen; the compact tabs stay. A real keyboard, ending on screen, still hides them.
@Test func aKeyboardOfNoHeightUnderTheScreenIsNotUp() {
    let screen = CGRect(x: 0, y: 0, width: 669, height: 951)
    #expect(!KeyboardNotice.isOnScreen(end: CGRect(x: 0, y: 951, width: 669, height: 0), screen: screen))
    #expect(KeyboardNotice.isOnScreen(end: CGRect(x: 0, y: 600, width: 669, height: 351), screen: screen))
    // Ending off screen with its height (a keyboard sliding away): not up.
    #expect(!KeyboardNotice.isOnScreen(end: CGRect(x: 0, y: 951, width: 669, height: 351), screen: screen))
    #expect(KeyboardNotice.isOnScreen(end: CGRect(x: 0, y: 600, width: 669, height: 351), screen: nil))
}

@Test func onlyAKeyboardWithItsKeysShowingHasKeys() {
    let screen = CGRect(x: 0, y: 0, width: 402, height: 874)
    #expect(KeyboardNotice.hasKeys(end: CGRect(x: 0, y: 538, width: 402, height: 336), screen: screen))
    // A hardware keyboard: a thin bar, alone or atop a keyboard kept under the screen; and none at all.
    #expect(!KeyboardNotice.hasKeys(end: CGRect(x: 0, y: 805, width: 402, height: 69), screen: screen))
    #expect(!KeyboardNotice.hasKeys(end: CGRect(x: 0, y: 805, width: 402, height: 336), screen: screen))
    #expect(!KeyboardNotice.hasKeys(end: CGRect(x: 0, y: 874, width: 402, height: 336), screen: screen))
}

/// Case `message-link-opens-chat`: a landing's page takes its place on its own tab, over the pages it was opened from;
/// once closed (Back), its late answer changes nothing.
@MainActor @Test func aLandingSwapsInPlaceAndALateAnswerDoesNothing() {
    let dropped = Dropped()
    let pages = dropped.pages
    pages.open(.chat)
    pages.open(.landing)
    let (chat, landing) = (pages.shown[0].id, pages.shown[1].id)
    pages.swap(landing, for: .ask(UUID()))
    #expect(pages.messagingPath.count == 2 && pages.messagingPath[0].id == chat)
    #expect(pages.lifePath.isEmpty && pages.selectedTab == .messaging)
    #expect(dropped.ids == [landing])
    pages.messagingPath.removeLast()
    pages.swap(landing, for: .chat)
    #expect(pages.messagingPath.map(\.id) == [chat])
}

/// R3 review P1 privacy: Life's shared composer stays visible across Matter -> main, but disappears when opening a
/// non-composer page (file/artifact/etc.), a modal, or another tab so the root suspends the shared microphone.
@MainActor @Test func lifeComposerVisibilityDropsOnNonComposerPagesAndModalsButStaysAcrossMatterToMain() {
    let pages = Dropped().pages
    #expect(pages.hasLifeComposer)

    // Matter -> main keeps the shared composer visible continuously.
    pages.open(.matter)
    #expect(pages.hasLifeComposer)
    pages.lifePath.removeLast()
    #expect(pages.hasLifeComposer)

    // Pushing a non-composer page (e.g. file/artifact) hides the composer so the root suspends the mic.
    pages.open(.file)
    #expect(!pages.hasLifeComposer)
    pages.lifePath.removeLast()
    #expect(pages.hasLifeComposer)

    // Opening a non-composer page or modal from Matter also hides the composer.
    pages.open(.matter)
    #expect(pages.hasLifeComposer)
    pages.open(.file)
    #expect(!pages.hasLifeComposer)
    pages.lifePath.removeLast()
    #expect(pages.hasLifeComposer)
    pages.open(.settings)
    #expect(!pages.hasLifeComposer)
    pages.closeModal(from: 0)
    #expect(pages.hasLifeComposer)

    // Switching away from Life hides the shared composer.
    pages.selectedTab = .messaging
    #expect(!pages.hasLifeComposer)
}

/// Owner's latest correction superseding N1: tapping Life when already at main thread root does nothing (no scrolling
/// either way), while preserving normal tab switches, pushed-page pops, back navigation, and modal guards.
@MainActor @Test func reselectingLifeAtRootDoesNothingWhilePreservingTabSwitchesAndPushedPagePop() {
    let pages = Dropped().pages

    // Already at Life root: reselecting Life does nothing.
    #expect(pages.selectOrReselect(.life) == .noChange)
    #expect(pages.selectedTab == .life)

    // Switching from Life to Messaging and back preserves state without triggering any reselect action.
    #expect(pages.selectOrReselect(.messaging) == .noChange)
    #expect(pages.selectedTab == .messaging)
    #expect(pages.selectOrReselect(.messaging) == .noChange)
    #expect(pages.selectOrReselect(.life) == .noChange)
    #expect(pages.selectedTab == .life)

    // With a pushed page on Life, reselecting Life pops to root; a subsequent tap at root does nothing.
    pages.open(.matter)
    #expect(pages.lifePath.count == 1)
    #expect(pages.selectOrReselect(.life) == .poppedOverlays)
    #expect(pages.lifePath.isEmpty)
    #expect(pages.selectOrReselect(.life) == .noChange)

    // Returning via system back navigation leaves root untouched; tapping Life at root still does nothing.
    pages.open(.ask(UUID()))
    pages.lifePath.removeLast()
    #expect(pages.lifePath.isEmpty)
    #expect(pages.selectOrReselect(.life) == .noChange)

    // Behind a modal (e.g. Settings sheet), reselecting Life does nothing; after closing, root tap still does nothing.
    pages.open(.settings)
    #expect(pages.selectOrReselect(.life) == .noChange)
    pages.closeModal(from: 0)
    #expect(pages.selectOrReselect(.life) == .noChange)

    // Messaging reselect pops pushed chat pages and does nothing at root.
    pages.open(.chat)
    #expect(pages.selectedTab == .messaging)
    #expect(pages.selectOrReselect(.messaging) == .poppedOverlays)
    #expect(pages.messagingPath.isEmpty)
    #expect(pages.selectOrReselect(.messaging) == .noChange)
}

/// Nested Settings source zoom (e.g. Settings -> Privacy -> Data sources) keeps distinct source IDs at each level
/// while deep links with `zoomFrom: nil` still push cleanly without a source transition.
@MainActor @Test func nestedZoomSourcesStayDistinctAndDeepLinksPreserveNoSourceFallback() {
    let pages = Dropped().pages
    let privacySource = "scope-home/settings.area.privacy"
    let dataSourcesSource = "scope-privacy/settings.section.privacy.sources"

    pages.open(.file, zoomFrom: privacySource)
    pages.open(.file, zoomFrom: dataSourcesSource)
    #expect(pages.lifePath.count == 2)
    #expect(pages.lifePath[0].zoomFrom == privacySource)
    #expect(pages.lifePath[1].zoomFrom == dataSourcesSource)
    #expect(pages.lifePath[0].zoomFrom != pages.lifePath[1].zoomFrom)

    // Deep link pushes with no zoom source (`nil`), preserving fallback transition.
    pages.open(.file, zoomFrom: nil)
    #expect(pages.lifePath.last?.zoomFrom == nil)

    // Interactive back unwinds cleanly back to each parent's preserved zoom source.
    pages.lifePath.removeLast()
    #expect(pages.lifePath.last?.zoomFrom == dataSourcesSource)
    pages.lifePath.removeLast()
    #expect(pages.lifePath.last?.zoomFrom == privacySource)
    pages.lifePath.removeLast()
    #expect(pages.lifePath.isEmpty)
}

/// Regression case N4: pushing a non-composer screen from a toolbar zoom source (e.g. Pendant -> Settings) preserves
/// each pushed page's zoom source through interactive back pops and restores the root composer on return.
@MainActor @Test func toolbarZoomSourcesSurviveNestedPushAndInteractiveBack() {
    let pages = Dropped().pages
    let pendantZoom = "toolbar.pendant.life"
    let settingsZoom = "pendant-scope/settings"

    // Open Pendant from Life's root toolbar.
    pages.open(.file, zoomFrom: pendantZoom)
    #expect(pages.lifePath.count == 1)
    #expect(pages.lifePath.last?.zoomFrom == pendantZoom)
    #expect(!pages.hasLifeComposer)

    // Open Settings from Pendant's toolbar: both zoom sources stay distinct on the stack.
    pages.open(.file, zoomFrom: settingsZoom)
    #expect(pages.lifePath.count == 2)
    #expect(pages.lifePath[0].zoomFrom == pendantZoom)
    #expect(pages.lifePath[1].zoomFrom == settingsZoom)

    // Interactive back pops Settings and leaves Pendant with its original zoom source intact.
    pages.lifePath.removeLast()
    #expect(pages.lifePath.count == 1)
    #expect(pages.lifePath.last?.zoomFrom == pendantZoom)
    #expect(pages.isTopLayer(pages.lifePath.last?.id, in: .life))
    #expect(!pages.hasLifeComposer)

    // Interactive back pops Pendant and returns to Life's root with the composer restored.
    pages.lifePath.removeLast()
    #expect(pages.lifePath.isEmpty)
    #expect(pages.isTopLayer(nil, in: .life))
    #expect(pages.hasLifeComposer)
}

@MainActor @Test(arguments: [false, true])
func onlyTheSelectedRootCanStandBesideItsLastPage(besideRoot: Bool) {
    let pages = TabbedPages<FakePage>()
    func visible(_ page: UUID?) -> Bool { pages.isTopLayer(page, in: .life, besideRoot: besideRoot) }
    #expect(visible(nil))
    pages.open(.matter)
    let first = pages.lifePath[0].id
    pages.open(.file)
    let last = pages.lifePath[1].id
    #expect(visible(nil) == besideRoot)
    #expect(!visible(first))
    #expect(visible(last))
    pages.open(.settings)
    #expect(!visible(nil))
    #expect(!visible(last))
    pages.closeModal(from: 0)
    #expect(visible(nil) == besideRoot)
    pages.open(.chat)
    #expect(!visible(nil))
    #expect(!visible(last))
    #expect(pages.isTopLayer(nil, in: .messaging, besideRoot: besideRoot) == besideRoot)
}

@MainActor @Test func desktopSelectionsReplaceDetailAndRestoreThePageUnderSettings() {
    let dropped = Dropped()
    let pages = dropped.pages
    pages.open(.ask(UUID()))
    let request = pages.lifePath.first?.id
    pages.selectSidebar(.messaging, settingsIndex: nil)
    pages.open(.chat)
    let first = pages.messagingPath[0].id
    pages.open(.file)
    let detail = pages.messagingPath[1].id
    pages.keepPages(0, in: .messaging)
    pages.open(.chat)
    #expect(dropped.ids == [detail, first])
    #expect(pages.messagingPath.count == 1)
    pages.keepPages(pages.messagingPath.count - 1, in: .messaging)
    #expect(pages.messagingPath.isEmpty)

    pages.selectSidebar(.life, settingsIndex: nil)
    pages.open(.matter)  // A pushed Settings home above the request.
    pages.open(.file)
    pages.keepPages(2, in: .life)
    pages.open(.file)
    #expect(pages.lifePath.count == 3)
    pages.selectSidebar(.life, settingsIndex: 1)
    #expect(pages.lifePath.map(\.id) == [request].compactMap { $0 })
    pages.selectSidebar(.search, settingsIndex: nil)
    pages.open(.file)
    let preview = pages.searchPath.first?.id
    pages.selectSidebar(.search, settingsIndex: nil)
    #expect(pages.searchPath.first?.id == preview)
}

@MainActor @Test func pendantCoversRootAndBackRestoresTheDetail() {
    for detail in [FakePage.ask(UUID()), .matter, .person, .chat] {
        let pages = Dropped().pages
        pages.open(detail)
        let tab = pages.selectedTab
        let saved = pages.pages(in: tab)
        #expect(pages.coverIndex == nil)
        pages.open(.pendant)
        #expect(pages.coverIndex == 1)
        pages.keepPages(1, in: tab)
        #expect(pages.coverIndex == nil)
        #expect(pages.pages(in: tab) == saved)
        pages.open(.pendant)
        pages.selectSidebar(tab, settingsIndex: pages.coverIndex)
        #expect(pages.pages(in: tab) == saved)
    }
}

/// Draws as SwiftUI does with another update waiting: at once on the notice, which comes before the change is made.
@MainActor private final class EagerScreen {
    let pages = TabbedPages<FakePage>()
    private(set) var drawn = TabsShown.system

    func draw() {
        drawn = withObservationTracking {
            pages.tabsShown(isTabBarAtBottom: true, isKeyboardUp: false, isFieldFocused: false)
        } onChange: { [weak self] in
            MainActor.assumeIsolated { self?.draw() }
        }
    }
}

/// Regression case: a person's page opened from a chat with the tabs still over its last row.
@MainActor @Test func aScreenDrawnWhileAPageOpensStillHidesTheTabs() {
    let screen = EagerScreen()
    screen.draw()
    #expect(screen.drawn == .compact)
    screen.pages.open(.file)
    #expect(screen.drawn == .hidden)
    // Another tab, with no page over it.
    screen.pages.selectedTab = .messaging
    #expect(screen.drawn == .compact)
}

/// Updates opened from a sheet: over setup or his computer's screen it keeps what he was
/// doing under it, elsewhere nothing is left covering it.
@MainActor @Test(arguments: [true, false]) func updatesIsNeverCovered(isOverCover: Bool) {
    let pages = Dropped().pages
    #expect(pages.makeWayForUpdates(isOverCover: isOverCover) == isOverCover)

    // A sign-in or a voice sample alone, with no Settings stack under it.
    pages.open(.forward)
    let sheet = pages.modals.map(\.id)
    #expect(pages.makeWayForUpdates(isOverCover: isOverCover) == isOverCover)
    #expect(pages.modals.map(\.id) == (isOverCover ? sheet : []))

    // Over the Settings sheet: only what is above it closes, and Updates goes on its stack.
    pages.closeAll()
    pages.open(.settings)
    pages.open(.forward)
    #expect(!pages.makeWayForUpdates(isOverCover: isOverCover))
    #expect(pages.modals.map(\.what.modalNavigation) == [.settings])
}
