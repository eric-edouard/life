import CoreGraphics
import LifeWire
import Foundation
import Observation

/// A page the app may open, as `TabbedPages` sees it: the app's own page type adopts it in one place.
public protocol TabbedPage {
    /// The tab it always opens on (a chat page: Messaging); nil: a pushed page goes on the tab it is opened from, and a
    /// link or a push opens it on Life.
    var tab: AppTab? { get }
    /// Pushed on its tab's path; else a modal over every tab.
    var isPushed: Bool { get }
    /// A page Life's field speaks to (a file's page only shows a file over the page below it).
    var isFieldPage: Bool { get }
    /// The id of the ask this page shows, if it is an ask's page.
    var askID: UUID? { get }
    /// A page that takes the whole height (a full-screen preview): the tabs hide while it is on top.
    var hidesTabs: Bool { get }
    /// A page only on its way to another (a draft-ready tap still reading): going anywhere else closes it, whichever
    /// tab holds it, so it never lands under him later.
    var isLanding: Bool { get }
    var modalNavigation: ModalNavigation? { get }
    var coversRoot: Bool { get }
    /// "Try again" over the page that asked for it: he comes back to that page.
    var isReconnect: Bool { get }
}

public enum ModalNavigation: Sendable { case settings, forward }

extension TabbedPage {
    public var modalNavigation: ModalNavigation? { nil }
    public var isLanding: Bool { false }
    public var coversRoot: Bool { false }
    public var isReconnect: Bool { false }
}

/// Where he is while a link into Settings waits on its first screen for a read.
public enum SettingsLinkStand: Equatable, Sendable {
    case inFront
    /// Trying his computer again, over that screen: the link waits for him to come back.
    case reconnecting
    /// On a page or a sheet of his own choice, or out of Settings.
    case left
}

/// Which tabs the app shows: the system's (where its tabs are not a bar at the bottom: its side bar on the Duo unfolded
/// and in regular width, or the Duo's side rail),
/// Life's compact tabs (a compact-width iPhone: bare icons under the field), or hidden (there, while he types or
/// on a page that hides them).
public enum TabsShown: Equatable, Sendable {
    case system, compact, hidden
}

/// Outcome of tapping a tab bar item (`TabbedPages.selectOrReselect`).
public enum TabReselectAction: Equatable, Sendable {
    case noChange
    case poppedOverlays
    /// Search tapped again at its root: its field takes the keyboard.
    case focusField
}

/// What is open over each tab: each tab's pushed pages (its path) and the modals over them, and the selected tab. Every
/// close path funnels the pages it closes through one place, which calls each one's `closed` and drops its files
/// (`PageTempFiles`).
@MainActor @Observable
public final class TabbedPages<Page: TabbedPage> {
    public struct Shown: Identifiable, Hashable {
        public let id = UUID()
        public let what: Page
        /// The tab its path is: its page's own, else the one it was opened from.
        public let tab: AppTab
        /// The view it grows from and shrinks back into; nil pushes as usual (a notification, a link).
        public let zoomFrom: String?
        /// Called once it has gone, however it went.
        let closed: (() -> Void)?

        public static func == (a: Self, b: Self) -> Bool { a.id == b.id }
        public func hash(into hasher: inout Hasher) { hasher.combine(id) }
    }

    public private(set) var shown: [Shown] {
        get { told; return heldPages }
        set { heldPages = newValue; changes &+= 1 }
    }
    public var settingsPath: [SettingsStep] = []
    public var forwardPath: [ChatRef] = []
    public var selectedTab: AppTab {
        get { told; return heldTab }
        set {
            guard newValue != heldTab else { return }
            heldTab = newValue
            changes &+= 1
        }
    }
    private var heldPages: [Shown] = []
    private var heldTab = AppTab.life
    /// Counts what changed above, once it has. SwiftUI hears of a change just before it is made; with another update
    /// waiting, it draws right then, from the old value, and is told no more: a page would open with the tabs still over
    /// it. The count is the second notice, which that drawing gets. The first stays: with the count alone, that drawing
    /// would show the new page at once, with no animation.
    private var changes = 0
    private var told: Void { _ = changes }
    /// How long away still comes back on the last tab (`launchTab`).
    public var awayLimit = launchTabAwayLimit
    /// Since when the app is in the background; nil while it is in front.
    private var awaySince: Date?
    /// The tab a link or a push selected while the app was away: `launchTab`'s target when it comes back.
    private var linkedTab: AppTab?
    private let drop: (UUID) -> Void

    public init(drop: @escaping (UUID) -> Void = { PageTempFiles.shared.drop($0) }) { self.drop = drop }

    /// The modals open over every tab (oldest -> newest).
    public var modals: [Shown] { shown.filter { !$0.what.isPushed } }

    /// Life's `NavigationStack` path. The system's back and swipe set it shorter.
    public var lifePath: [Shown] {
        get { pages(in: .life) }
        set { setPath(of: .life, to: newValue) }
    }

    /// Messaging's `NavigationStack` path.
    public var messagingPath: [Shown] {
        get { pages(in: .messaging) }
        set { setPath(of: .messaging, to: newValue) }
    }
    /// Search's `NavigationStack` path.
    public var searchPath: [Shown] {
        get { pages(in: .search) }
        set { setPath(of: .search, to: newValue) }
    }

    /// The Ask/Matter/Profile pages `AskField` speaks to: Life's. They change only on an actual push or dismiss, never
    /// on a tab switch, so a draft edit stays intact until its page closes.
    public var fieldPages: [Shown] { lifePath.filter(\.what.isFieldPage) }

    /// Life's Ask pages' ids (oldest -> newest).
    public var askPages: [UUID] { lifePath.compactMap(\.what.askID) }

    /// The top Ask, Matter, or Profile page the field speaks to.
    public var topField: Page? { fieldPages.last?.what }

    /// Whether the visible destination currently shows Life's shared composer: on the Life tab, no modal covering it,
    /// and either on the root thread or on a pushed page that keeps the field (not a file, artifact, Pendant or
    /// Settings screen).
    public var hasLifeComposer: Bool {
        selectedTab == .life && modals.isEmpty && (lifePath.last?.what.isFieldPage ?? true)
    }

    /// The last page and, when it stands beside that page, the root (nil). A modal covers both.
    public func isTopLayer(_ page: UUID?, in tab: AppTab, besideRoot: Bool = false) -> Bool {
        guard selectedTab == tab, modals.isEmpty else { return false }
        return (page == nil && besideRoot) || pages(in: tab).last?.id == page
    }

    /// Whether nothing covers the Settings page `path`, for a page that is itself the top layer (`isTopLayer`): no modal,
    /// or only the Settings sheet showing it.
    public func isUncovered(_ path: SettingsPath) -> Bool {
        guard let top = modals.last else { return true }
        return top.what.modalNavigation == .settings && settingsPath.last?.page == path
    }

    /// - Parameter pagesOver: the pages over Settings' first screen where it is a page (the Mac); nil: its own sheet.
    public func settingsLinkStand(pagesOver: Int? = nil) -> SettingsLinkStand {
        let sheet = modals.lastIndex { $0.what.modalNavigation == .settings }
        if pagesOver == nil, sheet == nil { return .left }
        guard (pagesOver ?? settingsPath.count) == 0 else { return .left }
        let over = pagesOver == nil ? modals.dropFirst((sheet ?? 0) + 1) : modals[...]
        guard let first = over.first else { return .inFront }
        return over.count == 1 && first.what.isReconnect ? .reconnecting : .left
    }

    /// Which page is in front: two reads are equal only while it is the very same one, a link's fresh copy of it included.
    public struct Front: Hashable {
        let page: UUID?
        let tab: AppTab?
        let settings: SettingsStep?
    }
    public var front: Front {
        if let top = modals.last {
            return Front(
                page: top.id, tab: nil, settings: top.what.modalNavigation == .settings ? settingsPath.last : nil)
        }
        return Front(page: pages(in: selectedTab).last?.id, tab: selectedTab, settings: nil)
    }

    /// Which tabs show: where the system's bar would sit at the bottom (no tab side bar, no side rail) Life's own, hidden
    /// while he types (the keyboard up, or the field focused with no software keyboard: the field takes the room) or
    /// while the selected tab's top page hides them; elsewhere the system's, which a page hides itself.
    public func tabsShown(isTabBarAtBottom: Bool, isKeyboardUp: Bool, isFieldFocused: Bool) -> TabsShown {
        guard isTabBarAtBottom else { return .system }
        let isHiddenByPage = pages(in: selectedTab).last?.what.hidesTabs == true
        return isKeyboardUp || isFieldFocused || isHiddenByPage ? .hidden : .compact
    }

    /// Opens `what` over whatever is open; a page of another tab selects it.
    public func open(_ what: Page, zoomFrom: String? = nil, closed: (() -> Void)? = nil) {
        let tab = what.tab ?? selectedTab
        if what.isPushed { selectedTab = tab }
        shown.append(Shown(what: what, tab: tab, zoomFrom: zoomFrom, closed: closed))
    }

    /// A link or a push: closes every modal and the target tab's pages, selects it, then opens `what`. A modal target
    /// closes Life's pages, where it is opened from, and keeps Messaging's and the selected tab; it has no tab of its own,
    /// so it is no launch tab's target.
    public func replace(with what: Page) {
        let tab = what.isPushed ? what.tab ?? .life : .life
        closeForReplacement(in: tab)
        if what.isPushed { selectedTab = tab; linkedTab = tab }
        open(what)
    }

    /// The page `id` becomes `what` where it stands, on its tab: a landing's page taking its place. Nothing once that
    /// page has gone, so a late answer changes nothing.
    public func swap(_ id: UUID?, for what: Page) {
        guard let i = shown.firstIndex(where: { $0.id == id }) else { return }
        let old = shown[i]
        shown[i] = Shown(what: what, tab: old.tab, zoomFrom: nil, closed: old.closed)
        drop(old.id)
    }

    /// A new selection replaces the detail pane and leaves its list in place.
    public func keepPages(_ count: Int, in tab: AppTab) {
        close(Array(pages(in: tab).dropFirst(count)))
    }

    /// The sidebar leaves the whole stack of full-width pages, restoring the detail beneath it.
    public var coverIndex: Int? { pages(in: selectedTab).firstIndex { $0.what.coversRoot } }

    /// Leaving Settings restores the exact page underneath, even for the same tab.
    public func selectSidebar(_ tab: AppTab, settingsIndex: Int?) {
        if let settingsIndex { keepPages(settingsIndex, in: selectedTab) }
        selectedTab = tab
    }

    /// Pops the selected tab's pages.
    public func closeOverlays() { setPath(of: selectedTab, to: []) }

    /// Handles tapping a tab: switches tabs when different, pops pushed pages when the selected tab is not at root,
    /// and at root or covered by a modal does nothing, but for Search, whose field then takes the keyboard.
    @discardableResult
    public func selectOrReselect(_ tab: AppTab) -> TabReselectAction {
        guard tab == selectedTab else {
            selectedTab = tab
            return .noChange
        }
        guard modals.isEmpty else { return .noChange }
        if !pages(in: tab).isEmpty {
            closeOverlays()
            return .poppedOverlays
        }
        return tab == .search ? .focusField : .noChange
    }

    /// Back to `tab`: closes every modal and `tab`'s pages, then selects it.
    public func closeAll(in tab: AppTab) {
        closeForReplacement(in: tab)
        selectedTab = tab
        linkedTab = tab
    }

    private func closeForReplacement(in tab: AppTab) {
        close(shown.filter { !$0.what.isPushed || $0.tab == tab || $0.what.isLanding })
    }

    /// Closes everything, on every tab, and selects Life: another pairing, nothing of the last one stays open.
    public func closeAll() {
        close(shown)
        selectedTab = .life
    }

    /// The app went to the background. A tab selected before then is no link's.
    public func wentAway(at now: Date) {
        awaySince = awaySince ?? now
        linkedTab = nil
    }

    /// The app is active again: only a return from the background picks the tab (`launchTab`); iOS hands over a link or
    /// a push's tap before this, so the tab it selected wins. Inactive and back (Control Center, Face ID) keeps the tab.
    public func cameBack(at now: Date) {
        guard let away = awaySince else { return }
        selectedTab = launchTab(last: selectedTab, awaySince: away, now: now, target: linkedTab, limit: awayLimit)
        awaySince = nil
        linkedTab = nil
    }

    /// Closes the modal at `level` and every one over it.
    public func closeModal(from level: Int) {
        let list = modals
        guard list.indices.contains(level) else { return }
        close(Array(list[level...]))
    }

    /// Closes the sheets that would cover Updates on Settings' stack or a tab's. True: setup or his computer's screen
    /// covers the tabs, so Updates opens as a sheet over what is there, which stays as he left it.
    public func makeWayForUpdates(isOverCover: Bool) -> Bool {
        let settings = modals.firstIndex { $0.what.modalNavigation == .settings }
        if settings == nil, isOverCover { return true }
        closeModal(from: settings.map { $0 + 1 } ?? 0)
        return false
    }

    /// Dismisses any hidden pushed pages (and pages stacked above them), hidden modals, and matching `settingsPath`
    /// entries. Returns whether anything was dismissed.
    @discardableResult
    public func dismissPages(
        where isHidden: (Page) -> Bool,
        popHiddenSettingsPath: (SettingsPath) -> Bool = { _ in false }
    ) -> Bool {
        var didDismiss = false
        for tab in AppTab.allCases {
            let stack = pages(in: tab)
            if let firstHidden = stack.firstIndex(where: { isHidden($0.what) }) {
                close(Array(stack[firstHidden...]))
                didDismiss = true
            }
        }
        let openModals = modals
        if let firstHidden = openModals.firstIndex(where: { isHidden($0.what) }) {
            close(Array(openModals[firstHidden...]))
            didDismiss = true
        }
        if let firstHidden = settingsPath.firstIndex(where: { popHiddenSettingsPath($0.page) }) {
            settingsPath = Array(settingsPath.prefix(firstHidden))
            didDismiss = true
        }
        return didDismiss
    }

    /// `tab`'s pushed pages (oldest -> newest).
    public func pages(in tab: AppTab) -> [Shown] { shown.filter { $0.what.isPushed && $0.tab == tab } }

    private func setPath(of tab: AppTab, to path: [Shown]) {
        let kept = Set(path.map(\.id))
        close(pages(in: tab).filter { !kept.contains($0.id) })
    }

    /// The one way anything closes: newest first, each one's `closed`, then its files.
    private func close(_ gone: [Shown]) {
        guard !gone.isEmpty else { return }
        let ids = Set(gone.map(\.id))
        shown.removeAll { ids.contains($0.id) }
        if !shown.contains(where: { $0.what.modalNavigation == .settings }) { settingsPath = [] }
        if !shown.contains(where: { $0.what.modalNavigation == .forward }) { forwardPath = [] }
        for page in gone.reversed() {
            page.closed?()
            drop(page.id)
        }
    }
}

/// What a keyboard notice says about the software keyboard.
public enum KeyboardNotice {
    /// Whether its end frame is a keyboard on screen: one of some height that ends above the screen's bottom. Turning
    /// the iPhone Duo posts a show notice for a keyboard of no height under the screen, which would otherwise hide the
    /// compact tabs until the next real keyboard. No screen given: its height alone.
    public static func isOnScreen(end: CGRect, screen: CGRect?) -> Bool {
        guard let screen else { return end.height > 0 }
        return end.height > 0 && end.minY < screen.maxY
    }

    /// Whether it is a software keyboard with its keys showing, not the thin bar a hardware one leaves at the bottom.
    public static func hasKeys(end: CGRect, screen: CGRect?) -> Bool {
        let shown: CGFloat = screen.map { $0.maxY - end.minY } ?? end.height
        return isOnScreen(end: end, screen: screen) && min(shown, end.height) > 120
    }
}

/// Tracks hidden views opened outside temporary reveal (Settings → Privacy → Hidden) and whether any hidden content
/// was viewed since the last full background purge.
public struct HiddenContentSession: Sendable, Equatable {
    public private(set) var activeViewIDs: Set<UUID> = []
    public private(set) var hasOpenedHiddenContent = false

    public init() {}

    public func suppressesDiskCache(isRevealing: Bool) -> Bool {
        isRevealing || !activeViewIDs.isEmpty
    }

    @discardableResult
    public mutating func beginView() -> UUID {
        let id = UUID()
        activeViewIDs.insert(id)
        hasOpenedHiddenContent = true
        return id
    }

    /// Ends a hidden view opened via `beginView()`. Returns `true` when the last active hidden view closed and
    /// detail/media/picture caches must be purged immediately.
    public mutating func endView(_ id: UUID) -> Bool {
        guard activeViewIDs.remove(id) != nil else { return false }
        return activeViewIDs.isEmpty
    }

    public mutating func noteHiddenRead() { hasOpenedHiddenContent = true }

    /// Captures hidden-visit state before dismissing pages on background (clearing active IDs so dismissal callbacks do
    /// not double-purge).
    public mutating func prepareBackgroundReset(isRevealing: Bool, hasAnyHidden: Bool) -> (
        shouldInspect: Bool, hadHiddenContent: Bool, hadActiveView: Bool
    ) {
        let hadActiveView = !activeViewIDs.isEmpty
        let hadHiddenContent = hasOpenedHiddenContent || hadActiveView
        let shouldInspect = isRevealing || hadHiddenContent || hasAnyHidden
        if shouldInspect { activeViewIDs.removeAll() }
        return (shouldInspect, hadHiddenContent, hadActiveView)
    }

    /// Consumes `hasOpenedHiddenContent` when a full background purge runs.
    public mutating func finishBackgroundPurge(wasRevealed: Bool, dismissedHidden: Bool, hadHiddenContent: Bool) -> Bool
    {
        guard wasRevealed || dismissedHidden || hadHiddenContent else { return false }
        hasOpenedHiddenContent = false
        return true
    }

    public mutating func reset() {
        activeViewIDs.removeAll()
        hasOpenedHiddenContent = false
    }
}
