import LifeMessaging
import LifeNavigation
import LifeTransport
import LifeWire
import LifeThreadState
import LifeUI
import MacLink
import SwiftUI
import UniformTypeIdentifiers

// Everything presented over the chat thread goes through `OutsideThreadDoor` and is presented here alone:
// - Pages (`.ask`, `.matter`, `.profile`, `.file`) are pushed on `RootView`'s `NavigationStack` (`lifePath`): the system's
//   push, back button and edge swipe, under the ONE persistent `AskField`.
// - Modal sheets and system dialogs (`.settings`, `.pendant`, `.confirm`, `.filesPicker`, etc.) present over the root
//   window and cover `AskField`.
// `scripts/thread-covers.test.ts` enforces that no other file under `Life/` calls `.sheet`, `.fullScreenCover`,
// `.alert`, `.popover`, `.confirmationDialog`, `.inspector`, or file pickers.

/// What may open over the thread: pages pushed over it (Ask, Matter, Profile — beneath the persistent `AskField`),
/// modal sheets (Settings, Pendant, Pairing options — over `AskField`), confirmations, and iOS system pickers.
enum OutsideThread {
    /// Settings, opened at its root (`nil`), on one of the phone's pages, or on a setting's section.
    case settings(SettingsPlace?)
    /// A sub-page pushed inside a pushed Settings screen (`SettingsScreen(isPushed: true)`).
    case settingsPage(SettingsPath)
    /// Teaching Life the owner's voice from clips of recent missed requests (`OwnerVoiceClipsSheet`).
    case ownerVoiceClips(OwnerVoiceClipsPresentation)
    /// Focused search-and-create person picker opened from a voice naming card (`VoiceNamePickerSheet`).
    case voiceNamePicker(VoiceNamePickerPresentation)
    /// Over Settings: what one setting is (its "i").
    case settingInfo(Setting.Info)
    /// Over Settings: one setting, or a few read as one, changed in place.
    case settingDetail(SettingDetail)
    /// Over a plugin's voices: the languages they speak (`VoiceLanguageSheet`).
    case voiceLanguages(VoiceLanguages)
    /// Over Computer: putting it to sleep, `slept` once it went; its backup; its updates; Unlock from iPhone.
    case computerSleepNow(slept: () -> Void)
    case computerBackup, computerEncryption, computerUnlock, computerSpeechModels
    /// What only the computer can finish, its window opening there at once (`FinishAtComputer`).
    case finishAtComputer(FinishStep)
    /// Over Settings' first screen: everything that waits for him, one step of setup.
    case settingsWaiting, setupStep(SetupStepOpening)
    /// Over Settings: the computer asked again, then what to check there.
    case reachComputer
    /// Over AI usage: an account, a saved reset, a limit, a model (`AISheetView`).
    case aiSheet(AISheet)
    /// An exception or an instruction in his own words, read, changed or added.
    case ownWords(OwnWords)
    /// Words he told Life to remember, from the reply that saved them, and the line Remove takes.
    case savedWords(String, ref: String?)
    /// Over a page of Privacy: one source, one connected app, a new one, or the other services.
    case privacySheet(PrivacySheet)
    /// Over the phone's settings: what iOS allows, a new phone's code, signing in to a messaging app (`PhoneSheetView`).
    case phoneSheet(PhoneSheet)
    /// Over the Pendant's pages: a full pendant's sync, who Life names, custom words, a sample of his voice.
    case pendantSheet(PendantSheet)
    /// "Ask for any change", zoomed out of its pill.
    case settingsAsk(SettingsAsk)
    /// Full-screen Ask view (pushed from a chat link, or opened immediately from a push notification).
    case ask(AskPresentation)
    /// Full-screen Matter view (from a chat link, request row, or profile).
    case matter(MatterPresentation)
    /// Full-screen Matter history view (pushed from a matter page).
    case matterHistory(MatterPresentation)
    /// Full-screen Person profile view (from a face or link).
    case profile(ProfilePresentation)
    /// The Pendant's sheet, from the top-right control.
    case pendant
    /// Over the Pendant: pairing a pendant, and replacing it (which then pairs).
    case pendantPair, pendantReplace
    /// What a pendant's light means (`LightGuide`), over Settings or the Pendant.
    case pendantLightGuide
    /// "Are you sure?" before an act that can't be taken back.
    case confirm(Confirmation)
    /// iOS's Files picker: one folder, or any files, several at once.
    case filesPicker(types: [UTType], picked: (Result<[URL], any Error>) -> Void)
    /// Where his passwords are now, and the way in from one of those apps.
    case loginSources, loginSource(LoginSource)
    /// A payment card typed into the Vault.
    case addCard
    /// The logins and cards another app sent, or a file's logins: looked over, then saved.
    case loginImport(LoginImportRun)
    /// iOS's photo library picker, several at once.
    case photos(picked: ([AskAttachment]) -> Void)
    /// The camera, for one photo.
    case camera(picked: (UIImage) -> Void)
    /// His computer's screen and his hands on it, over everything (`ComputerScreenPage`); opened for a card, framed on what
    /// it asks him to do there.
    case computerScreen(ComputerScreenPresentation? = nil)
    /// Full-screen handed-over browser turn (`BrowserTurnPage`): checkout, 3-D Secure bank check, works while locked.
    case browserTurn(BrowserTurnPresentation)
    /// One file, full page (his ask's or a card's), the system's Quick Look of it.
    case file(FilePresentation)
    /// One private artifact preview, pushed from a `life:artifact:<id>/<rev>` link (`ArtifactPreviewPage`).
    case artifact(ArtifactPresentation)
    /// His archived chats, pushed on Messaging from "Archived (N)" (`ArchivedChats`).
    case archivedChats
    /// A chat page, pushed on Messaging from a chat row or a `chat:` link (`ChatPage`).
    case chatPage(ChatPagePresentation)
    /// A draft-ready notification's or a `msg:` ref's tap while its read resolves (`DraftLandingPage`): then its chat
    /// page, else the card or the message's evidence.
    case draftLanding(DraftLandingPresentation)
    /// A chat's info, a sheet over its page from a tap on its head (`ChatInfoSheet`).
    case chatInfo(ChatPageTarget)
    /// An edited message's versions, oldest first: a small sheet from its "Edited" (`MessageVersionsSheet`).
    case messageVersions(MessageRef)
    /// A plugin annotation's detail sheet, opened by tapping an inline annotation pill (`PluginAnnotationSheet`).
    case pluginAnnotation(PluginAnnotation)
    case pluginChat(PluginChatSession)
    case leavePluginChat(PluginChatSession, keep: () -> Void)
    /// Forward…: his chats, then the picked one's preview and Send, a sheet over a chat page (`ForwardSheet`).
    case forward(ForwardPresentation)
    /// Pair again or a sign-in's PIN over Forward…, which keeps its message and chat under it (`SendRecoveryButton`).
    case sendRecovery(SendRecovery)
    /// Alternative pairing options sheet (iPhone Camera app or paste pairing link).
    case pairOtherOptions
    /// The component gallery, as its own screen (Settings → Computer → Connection and setup → Developer).
    case gallery
    /// A project he found: its goal, where it stands and its matters (`ProjectPage`).
    case project(ProjectPresentation)

    struct SetupStepOpening {
        /// `MacStep.id`.
        let id: String
        /// It worked before: said as a fix, never as a first setup.
        var isRepair = false
        /// It is done, and he asks to do it again (Google, to allow more).
        var asksAgain = false
        /// It is back within a week of its last fix.
        var didNotHold = false
        /// From Google accounts: the account to sign in to again, empty for one more.
        var googleAddress: String?
        /// From a draft macOS refused to send: the app Life must be allowed to use.
        var automationTarget: AnswerResult.AutomationTarget?
        /// From a draft that didn't go, for `googleAddress` or `automationTarget`, and back to it.
        var isForDraft = false
    }

    struct Confirmation {
        let title: String
        let message: String
        /// The act's button, and the act.
        let action: String
        /// The act can't be taken back: its button in red.
        var isDestructive = false
        var cancel = PhoneCopy.cancel
        var cancelled: () -> Void = {}
        let act: () -> Void
    }
}

/// How the door's bookkeeping sees each case: the one place `OutsideThread` meets `TabbedPages`.
extension OutsideThread: TabbedPage {
    var modalNavigation: ModalNavigation? {
        switch self {
        // A network's sign-in alone has no stack to open a page of Settings in.
        case .settings(.some(.reconnectNetwork)): nil
        case .settings(.some): .settings
        case .forward: .forward
        default: nil
        }
    }
    /// Messaging's own pages open on it; every other page on the tab it is opened from.
    var tab: AppTab? {
        switch self {
        case .archivedChats, .chatPage: .messaging
        case .draftLanding(let landing): landing.isOnMessaging ? .messaging : nil
        default: nil
        }
    }

    var coversRoot: Bool {
        switch self {
        case .settings(nil), .pendant, .pluginChat: true
        default: false
        }
    }

    /// Pages pushed on a tab's `NavigationStack`, beneath the persistent `AskField`.
    var isPushed: Bool {
        switch self {
        case .ask, .matter, .matterHistory, .profile, .chatInfo, .file, .artifact, .archivedChats, .chatPage,
            .pluginChat, .draftLanding, .pendant, .settings(nil), .settingsPage, .project:
            true
        case .settings(.some),
            .ownerVoiceClips, .voiceNamePicker, .settingInfo, .settingDetail, .voiceLanguages,
            .computerSleepNow, .computerBackup, .computerEncryption, .computerUnlock, .computerSpeechModels,
            .finishAtComputer, .settingsWaiting, .setupStep, .reachComputer, .aiSheet,
            .ownWords, .savedWords, .privacySheet, .phoneSheet, .pendantSheet, .settingsAsk,
            .pendantPair, .pendantReplace, .pendantLightGuide, .confirm, .filesPicker,
            .loginSources, .loginSource, .loginImport, .addCard, .photos, .camera, .computerScreen, .browserTurn,
            .messageVersions, .pluginAnnotation, .leavePluginChat, .forward, .sendRecovery, .pairOtherOptions, .gallery:
            false
        }
    }

    /// Every page but a chat (its composer is its own), chat info, file, artifact, Pendant, or Settings screen, which
    /// keeps the field's words, attachments and draft edit untouched below it.
    var isFieldPage: Bool {
        switch self {
        case .file, .artifact, .pendant, .settings, .settingsPage, .settingDetail, .aiSheet, .ownWords, .savedWords,
            .settingsAsk, .privacySheet, .computerSleepNow, .computerBackup, .computerEncryption, .computerUnlock,
            .computerSpeechModels,
            .finishAtComputer, .settingsWaiting, .setupStep, .reachComputer, .phoneSheet, .pendantSheet,
            .voiceNamePicker, .voiceLanguages, .chatPage, .chatInfo, .matterHistory, .pluginAnnotation, .pluginChat:
            false
        default: true
        }
    }

    /// An Ask page's id: `ThreadRequests` reads the top one's ask from them (`openRef(onTop:)`).
    var askID: UUID? { if case .ask(let page) = self { page.id } else { nil } }

    /// Only the tabs' roots and `ChatPage` show bottom `CompactTabs` (all share a bottom
    /// composer + `BottomTabBlurOverlay`). Every other pushed detail page hides bottom tabs cleanly (owner, 26 Dec 2026).
    var hidesTabs: Bool {
        if case .chatPage = self { return false }
        return isPushed
    }

    var isLanding: Bool { if case .draftLanding = self { true } else { false } }
}

/// What is open over each tab, kept by `TabbedPages` (Kit, where it is tested); the door adds only SwiftUI's animation.
@Observable final class OutsideThreadDoor {
    typealias Shown = TabbedPages<OutsideThread>.Shown

    private let pages = TabbedPages<OutsideThread>()
    /// How many times he asked for setup's questions from Settings: the thread asks them after his last words
    /// (`ThreadView`). Zero once he said "Later".
    var interviewAsks = 0
    /// Setup fills the window, over every tab and its pages (`RootView`).
    var isInSetup = false
    /// How many times he tapped Search while already there: its field then takes the keyboard (`SearchTab`).
    private(set) var searchFocusAsks = 0
    /// His words carried from Search to Messaging's own field; it takes them and leaves nil.
    var chatSearchWords: String?
    /// The side chat's own pill is open (`PluginChatPage`): it closes before the page asks to go, and Escape closes it alone.
    var isPluginChatPillOpen = false
    /// Queued settings place waiting for the first settings read on Mac cold-start deep links.
    var pendingSettingsPlace: SettingsPlace?
    var settingsPath: [SettingsStep] {
        get { pages.settingsPath }
        set { pages.settingsPath = newValue }
    }
    var forwardPath: [ChatRef] {
        get { pages.forwardPath }
        set { pages.forwardPath = newValue }
    }

    init() {
        #if DEBUG
            if let limit = E2E.awayLimit { pages.awayLimit = limit }
        #endif
    }

    var shown: [Shown] { pages.shown }
    var modals: [Shown] { pages.modals }
    var selectedTab: AppTab {
        get { pages.selectedTab }
        set { pages.selectedTab = newValue }
    }
    /// The app went to the background; back, it opens on the tab `launchTab` picks (`TabbedPages.cameBack`).
    func wentAway(at now: Date) { pages.wentAway(at: now) }
    func cameBack(at now: Date) { pages.cameBack(at: now) }
    /// Life's `NavigationStack` path: the system's back and swipe set it shorter.
    var lifePath: [Shown] {
        get { pages.lifePath }
        set {
            if newValue.count < pages.lifePath.count, askToLeavePluginChat() { return }
            pages.lifePath = newValue
        }
    }
    /// Messaging's `NavigationStack` path (`MessagingTab`).
    var messagingPath: [Shown] {
        get { pages.messagingPath }
        set { pages.messagingPath = newValue }
    }
    /// Search's `NavigationStack` path (`SearchTab`).
    var searchPath: [Shown] {
        get { pages.searchPath }
        set { pages.searchPath = newValue }
    }
    /// `tab`'s pushed pages (oldest -> newest).
    func path(of tab: AppTab) -> [Shown] { pages.pages(in: tab) }
    /// The Ask/Matter/Profile pages `AskField` speaks to on Life's tab.
    var fieldPages: [Shown] { pages.fieldPages }
    var askPages: [UUID] { pages.askPages }
    /// The top Life page (Ask, Matter, or Profile) `AskField` speaks to.
    var topField: OutsideThread? { pages.topField }
    /// Whether the visible destination currently shows Life's shared composer.
    var hasLifeComposer: Bool {
        if RootView.showsDetailBesideRoot {
            return isRootVisible(.life) || (isLifeRootCovered && pages.hasLifeComposer)
        }
        return pages.hasLifeComposer
    }

    /// Pushing and popping a preview beside Search leaves its field in place.
    var keepsSearchFocus: Bool { RootView.showsDetailBesideRoot && isRootVisible(.search) }

    func prepareListSelection() {
        guard RootView.showsDetailBesideRoot else { return }
        pages.keepPages(coverIndex.map { $0 + 1 } ?? 0, in: selectedTab)
    }

    func selectSidebar(_ tab: AppTab, focusSearch: Bool = false) {
        if askToLeavePluginChat(then: { [weak self] in self?.selectSidebar(tab, focusSearch: focusSearch) }) { return }
        pages.selectSidebar(tab, settingsIndex: coverIndex)
        if focusSearch { searchFocusAsks += 1 }
    }

    func keepPages(_ count: Int, in tab: AppTab) {
        if tab == .life, count < lifePath.count, askToLeavePluginChat() { return }
        pages.keepPages(count, in: tab)
    }

    func askToLeavePluginChat(then: (() -> Void)? = nil) -> Bool {
        guard selectedTab == .life, let top = lifePath.last, case .pluginChat(let session) = top.what,
            session.asksBeforeLeaving
        else { return false }
        guard modals.isEmpty else { return true }
        isPluginChatPillOpen = false
        self.open(
            .leavePluginChat(session) { [weak self] in
                guard let self, lifePath.last?.id == top.id else { return }
                pages.keepPages(lifePath.count - 1, in: .life)
                then?()
            }, zoom: .system)
        return true
    }

    var visibleChatIndex: Int? {
        guard selectedTab == .messaging, coverIndex == nil else { return nil }
        return messagingPath.lastIndex { if case .chatPage = $0.what { true } else { false } }
    }

    var isLifeRootCovered = false
    var isChatCovered = false

    func isTopLayer(_ page: UUID?, in tab: AppTab) -> Bool {
        if pages.isTopLayer(page, in: tab) { return true }
        guard RootView.showsDetailBesideRoot, tab == .messaging, modals.isEmpty, !isChatCovered,
            let index = visibleChatIndex
        else { return false }
        return messagingPath[index].id == page
    }
    var coverIndex: Int? { pages.coverIndex }
    var settingsHomeIndex: Int? {
        path(of: selectedTab).lastIndex { if case .settings(nil) = $0.what { true } else { false } }
    }

    func isRootVisible(_ tab: AppTab) -> Bool {
        // Settings replaces the root, so a hidden thread must still receive notifications.
        let beside = RootView.showsDetailBesideRoot && coverIndex == nil && !(tab == .life && isLifeRootCovered)
        return pages.isTopLayer(nil, in: tab, besideRoot: beside)
    }

    func isUncovered(_ path: SettingsPath) -> Bool { pages.isUncovered(path) }
    /// The very page in front, to compare with a later read (`TabbedPages.front`).
    var front: AnyHashable { pages.front }
    /// Nothing over Settings' pages: no modal, or only the Settings sheet holding them.
    var isSettingsUncovered: Bool { modals.last.map { $0.what.modalNavigation == .settings } ?? true }
    /// Whether `layer` (a tab's root by its name, a page by its id) is on top of its own tab, in front or beside it: its
    /// room for the tabs is live (`CompactTabsSlot`).
    func isFrontLayer(_ layer: String) -> Bool {
        AppTab.allCases.contains { layer == path(of: $0).last?.id.uuidString ?? $0.rawValue }
    }
    /// The page in front of him, nothing over it.
    private var pageInFront: OutsideThread? { modals.isEmpty ? path(of: selectedTab).last?.what : nil }
    /// The chat in front of him, nothing over it.
    var chatInFront: ChatPageTarget? {
        if RootView.showsDetailBesideRoot, modals.isEmpty, !isChatCovered, let index = visibleChatIndex,
            case .chatPage(let chat) = messagingPath[index].what
        {
            return chat.target
        }
        if case .chatPage(let shown) = pageInFront { return shown.target }
        return nil
    }
    /// The chat open in the Messaging detail column, even while a person page covers it (for row selection).
    var selectedChatTarget: ChatPageTarget? {
        if RootView.showsDetailBesideRoot, let index = visibleChatIndex,
            case .chatPage(let chat) = messagingPath[index].what
        {
            return chat.target
        }
        return chatInFront
    }
    /// What stands in front of him, sent with his words: the thread's rows only with nothing over them, a page by its ref
    /// alone, and nothing at all from a locked phone or another app.
    func screenInFront(cards: ThreadRequests) -> MainSessionScreen {
        guard UIApplication.shared.applicationState == .active else { return .init() }
        if isTopLayer(nil, in: .life) { return cards.threadScreen() }
        switch pageInFront {
        case .ask(let shown):
            let ref = cards.shownAsk(for: shown.id)
            return MainSessionScreen(open: ref, visible: ref.map { [$0] })
        case .matter(let shown): return MainSessionScreen(open: shown.matterId)
        case .profile(let shown): return MainSessionScreen(open: shown.ref)
        case .chatPage(let shown):
            return switch shown.target {
            case .chat(let chat): MainSessionScreen(open: chat.description)
            case .person(let person): MainSessionScreen(open: person)
            }
        default: return .init()
        }
    }
    /// Whether what is in front of him shows requests: Life's thread, a card or a matter.
    var isRequestInFront: Bool {
        if isRootVisible(.life) { return true }
        return switch pageInFront {
        case .ask, .matter: true
        default: false
        }
    }
    /// The Ask page in front of him, nothing over it.
    var askInFront: AskPresentation? { if case .ask(let shown) = pageInFront { shown } else { nil } }
    /// Whether the Pendant screen is currently the top layer.
    var isPendantInFront: Bool { if case .pendant = pageInFront { true } else { false } }
    /// Whether the Settings Updates page is currently uncovered in front.
    var isHostUpdatesInFront: Bool {
        if let top = modals.last {
            return top.what.modalNavigation == .settings && settingsPath.last?.page == .updates
        }
        if case .settingsPage(.updates) = pageInFront { return true }
        return false
    }
    /// Which tabs show (`TabbedPages.tabsShown`).
    func tabsShown(isTabBarAtBottom: Bool, isKeyboardUp: Bool, isFieldFocused: Bool) -> TabsShown {
        pages.tabsShown(isTabBarAtBottom: isTabBarAtBottom, isKeyboardUp: isKeyboardUp, isFieldFocused: isFieldFocused)
    }

    /// Opens `what` over whatever is open. Pass `animated: false` for instant notification launches.
    func open(
        _ what: OutsideThread, animated: Bool = true, zoom: ZoomOrigin,
        closed: (() -> Void)? = nil
    ) {
        if openSettingsOnPlatform(what, animated: animated, zoom: zoom, closed: closed) { return }
        openRaw(what, animated: animated, zoom: zoom, closed: closed)
    }

    func openRaw(
        _ what: OutsideThread, animated: Bool = true, zoom: ZoomOrigin = .system,
        closed: (() -> Void)? = nil
    ) {
        if what.isPushed && !keepsSearchFocus {
            UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
        }
        animate(animated) { pages.open(what, zoomFrom: zoom.sourceID, closed: closed) }
    }

    /// Leave Settings or chat info for a request's page, keeping the current tab and its conversation underneath.
    func openAsk(_ ask: AskPresentation, zoom: ZoomOrigin) {
        pages.closeModal(from: 0)
        open(.ask(ask), zoom: zoom)
    }

    /// Pair again stands over Forward…: a scanned code goes on there, and Forward… waits under it.
    var isPairingOverForward: Bool {
        if case .sendRecovery(.pair) = modals.last?.what { true } else { false }
    }

    /// Opens a hidden person's profile from Settings → Privacy → Hidden as its neutral private route.
    func openHiddenPerson(ref: String, name: String, zoom: ZoomOrigin, closed: (() -> Void)? = nil) {
        pages.closeModal(from: 0)
        open(.profile(ProfilePresentation(ref: ref, name: name)), zoom: zoom, closed: closed)
    }

    /// Opens a hidden chat from Settings → Privacy → Hidden as its neutral private route.
    func openHiddenChat(ref: ChatRef, name: String, zoom: ZoomOrigin, closed: (() -> Void)? = nil) {
        pages.closeModal(from: 0)
        open(.chatPage(ChatPagePresentation(target: .chat(ref), name: name)), zoom: zoom, closed: closed)
    }

    /// Opens a hidden Matter from Settings → Privacy → Hidden as its neutral private route.
    func openHiddenMatter(
        id: String, name: String, pairing: Int, zoom: ZoomOrigin, closed: (() -> Void)? = nil
    ) {
        pages.closeModal(from: 0)
        open(
            .matter(MatterPresentation(matterId: id, title: name, origin: nil, client: nil, pairing: pairing)),
            zoom: zoom, closed: closed)
    }

    /// External deep links and pushes: opens `what` in place of what its tab shows, with zero animation.
    func replace(with what: OutsideThread) {
        if replaceSettingsOnPlatform(with: what) { return }
        replaceRaw(with: what)
    }

    func replaceRaw(with what: OutsideThread) {
        animate(false) { pages.replace(with: what) }
    }

    /// `what` in place of the page `id`, on its tab, with zero animation; nothing once that page has gone.
    func swap(_ id: UUID?, for what: OutsideThread) {
        animate(false) { pages.swap(id, for: what) }
    }

    /// Pops the selected tab's pages.
    func closeOverlays(animated: Bool = true) {
        animate(animated) { pages.closeOverlays() }
    }

    /// Selects `tab`, pops its pushed pages if already selected, and does nothing when already at root.
    @discardableResult
    func selectOrReselect(_ tab: AppTab, animated: Bool = true) -> TabReselectAction {
        var action: TabReselectAction = .noChange
        let again: () -> Void = { [weak self] in self?.selectOrReselect(tab, animated: animated) }
        if askToLeavePluginChat(then: again) { return action }
        animate(animated) { action = pages.selectOrReselect(tab) }
        if action == .focusField { searchFocusAsks += 1 }
        return action
    }

    /// Back to `tab`: closes every modal and `tab`'s pages, then selects it.
    func closeAll(in tab: AppTab, animated: Bool = true) {
        animate(animated) { pages.closeAll(in: tab) }
    }

    /// Leaves Search for Messaging's own search, with the words he typed.
    func searchChats(for words: String) {
        chatSearchWords = words
        closeAll(in: .messaging, animated: false)
    }

    /// Closes everything on every tab: only for another pairing.
    func closeAll(animated: Bool = true) {
        animate(animated) { pages.closeAll() }
    }

    /// Every chat target currently mounted on a tab's stack.
    var openChatTargets: Set<ChatPageTarget> {
        Set(shown.compactMap { if case .chatPage(let page) = $0.what { page.target } else { nil } })
    }

    /// Dismisses hidden pushed pages, modals, and `Settings → Privacy → Hidden` without animation on background reset.
    @discardableResult
    func dismissHiddenPages(isHidden: (OutsideThread) -> Bool) -> Bool {
        var didDismiss = false
        animate(false) {
            didDismiss = pages.dismissPages(where: isHidden, popHiddenSettingsPath: { $0 == .privacy(.hidden) })
        }
        return didDismiss
    }

    /// Updates, for a side proven too old: on the page he is on, or over setup or his computer's screen, which cover
    /// the tabs' pages and wait under it.
    func openUpdates() {
        let isOverScreen = if case .computerScreen = modals.last?.what { true } else { false }
        if pages.makeWayForUpdates(isOverCover: isInSetup || isOverScreen) {
            openRaw(.settings(.setting("computer/updates")))
        } else {
            openSettings(.updates, zoom: .system)
        }
    }

    fileprivate func closeModal(from level: Int) { pages.closeModal(from: level) }

    /// The choice of a password app, its guide or an earlier import goes, with all above it.
    func closeLoginPages() {
        let first = modals.firstIndex {
            switch $0.what {
            case .loginSources, .loginSource, .loginImport, .addCard: true
            default: false
            }
        }
        if let first { pages.closeModal(from: first) }
    }

    private func animate(_ animated: Bool, _ change: () -> Void) {
        var transaction = Transaction()
        transaction.disablesAnimations = !animated
        withTransaction(transaction, change)
    }
}

/// Where a screen transition originates: either a tapped UI element (`pageZoomSource`) or a non-tapped system event
/// (push notification, deep link, confirmation, picker, programmatic redirect). Required on `door.open*` so no new
/// user-tapped screen transition can accidentally omit native zoom.
enum ZoomOrigin: Hashable, Sendable {
    case from(String)
    case system

    var sourceID: String? {
        switch self {
        case .from(let id): id
        case .system: nil
        }
    }

    static func of(_ id: String?) -> ZoomOrigin { id.map(ZoomOrigin.from) ?? .system }
}

extension View {
    /// Attaches root-level modal presentation (Settings, Pendant, confirmations, pickers) and shares the door.
    func outsideThreadDoor(_ door: OutsideThreadDoor) -> some View {
        modifier(ModalLevel(level: 0))
            .environment(door)
    }
}

struct PageTransition: ViewModifier {
    let source: String?
    @Environment(\.pageZoom) private var zoom

    func body(content: Content) -> some View {
        if let source, let zoom {
            content.navigationTransition(.zoom(sourceID: source, in: zoom))
        } else {
            content
        }
    }
}

/// One page pushed over the thread: an Ask, Matter or Profile, on the thread's ground. It keeps what it shows while
/// the system slides it away, after the door has let it go.
struct OverlayPage: View {
    let door: OutsideThreadDoor
    let page: OutsideThreadDoor.Shown
    @Environment(LifeStore.self) private var life

    var body: some View {
        content.modifier(PageTransition(source: page.zoomFrom))
    }

    private var content: some View {
        RoutePageContent.view(for: page.what, life: life)
            // A link puts a page in another's place: under the old one's identity it would never read.
            .id(page.id)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background(Palette.bg.ignoresSafeArea())
            .scrollEdgeEffectStyle(.soft, for: .vertical)
            .toastsUnderHeader()
            .environment(\.isTopLayer, door.isTopLayer(page.id, in: page.tab))
            .environment(\.pageID, page.id)
            // Not over their own pages, nor a file's or web page's, whose bar is its own.
            .phoneControls(keepsPhoneControls ? page.id : nil)
    }

    private var keepsPhoneControls: Bool {
        if case .chatPage = page.what { true } else { page.what.isFieldPage }
    }
}

extension View {
    /// The Pendant and Settings in the Duo's rail on a pushed page; nil: a page that keeps none.
    @ViewBuilder fileprivate func phoneControls(_ page: UUID?) -> some View {
        if let page { modifier(PhoneControls(scope: page.uuidString, isRailOnly: true)) } else { self }
    }
}

private struct ModalLevel: ViewModifier {
    let level: Int
    @Environment(OutsideThreadDoor.self) private var door
    @Environment(\.pageZoom) private var zoom
    @Environment(LifeStore.self) private var life
    private let sheetEnvironment = ModalSheetEnvironment()

    private var top: OutsideThreadDoor.Shown? {
        let list = door.modals
        return list.indices.contains(level) ? list[level] : nil
    }

    private var confirmation: OutsideThread.Confirmation? {
        if case .confirm(let c)? = top?.what { c } else { nil }
    }

    private var files: (types: [UTType], picked: (Result<[URL], any Error>) -> Void)? {
        if case .filesPicker(let types, let picked)? = top?.what { (types, picked) } else { nil }
    }

    private var fullScreen: OutsideThreadDoor.Shown? {
        guard let top else { return nil }
        switch top.what {
        case .camera, .computerScreen, .browserTurn: return top
        default: return nil
        }
    }

    private var sheet: OutsideThreadDoor.Shown? {
        guard let top else { return nil }
        switch top.what {
        case .camera, .computerScreen, .browserTurn, .confirm, .filesPicker: return nil
        default: return top
        }
    }

    private func isShown(_ shown: Bool) -> Binding<Bool> {
        Binding(get: { shown }, set: { if !$0 { door.closeModal(from: level) } })
    }

    func body(content: Content) -> some View {
        let files = files
        return
            content
            .fullScreenCover(
                item: Binding(get: { fullScreen }, set: { if $0 == nil { door.closeModal(from: level) } })
            ) { shown in
                let page = AnyView(
                    sheetEnvironment.apply(
                        to: sheetPage(shown.what)
                            .presentedPage(shown.what) { door.closeModal(from: level) }
                            .scrollEdgeEffectStyle(.soft, for: .vertical)
                            .modifier(Self(level: level + 1)),
                        life: life, door: door, pageZoom: zoom))
                if let id = shown.zoomFrom, let zoom {
                    page.navigationTransition(.zoom(sourceID: id, in: zoom))
                } else {
                    page
                }
            }
            .sheet(item: Binding(get: { sheet }, set: { if $0 == nil { door.closeModal(from: level) } })) { shown in
                if case .photos(let picked) = shown.what {
                    sheetEnvironment.apply(
                        to: AttachmentPhotos { attachments in
                            guard top?.id == shown.id else { return }
                            door.closeModal(from: level)
                            if !attachments.isEmpty { picked(attachments) }
                        }
                        .id(shown.id)
                        .modifier(Self(level: level + 1)),
                        life: life, door: door, pageZoom: zoom)
                } else {
                    let page = AnyView(
                        sheetEnvironment.apply(
                            to: sheetPage(shown.what)
                                // A link that replaces an open sheet starts afresh, never on the old one's state.
                                .id(shown.id)
                                .presentedPage(shown.what) { door.closeModal(from: level) }
                                .scrollEdgeEffectStyle(.soft, for: .vertical)
                                .modifier(Self(level: level + 1)),
                            life: life, door: door, pageZoom: zoom))
                    if let id = shown.zoomFrom, let zoom {
                        page.navigationTransition(.zoom(sourceID: id, in: zoom))
                    } else {
                        page
                    }
                }
            }
            .alert(confirmation?.title ?? "", isPresented: isShown(confirmation != nil), presenting: confirmation) {
                c in
                Button(c.cancel, role: .cancel) { c.cancelled() }.accessibilityIdentifier("confirm.cancel")
                Button(c.action, role: c.isDestructive ? .destructive : nil) { c.act() }
                    .accessibilityIdentifier("confirm.act")
            } message: { c in
                Text(c.message)
            }
            .fileImporter(
                isPresented: isShown(files != nil), allowedContentTypes: files?.types ?? [],
                allowsMultipleSelection: files?.types != [.folder]
            ) { result in
                files?.picked(result)
            }
    }

    @ViewBuilder private func sheetPage(_ what: OutsideThread) -> some View {
        switch what {
        case .settings(let initial): SettingsScreen(initial: initial)
        case .ownerVoiceClips(let presentation):
            OwnerVoiceClipsSheet(presentation: presentation) { door.closeModal(from: level) }
                .sheetStack()
        case .settingInfo(let info): SettingInfoSheet(info: info)
        case .voiceLanguages(let languages):
            VoiceLanguageSheet(languages: languages) { door.closeModal(from: level) }
        case .settingDetail(let detail): SettingDetailSheet(detail: detail) { door.closeModal(from: level) }
        case .computerSleepNow(let slept): ComputerSleepSheet(slept: slept) { door.closeModal(from: level) }
        case .computerEncryption: EncryptionSheet(life: life) { door.closeModal(from: level) }
        case .computerBackup: BackupSheet { door.closeModal(from: level) }
        case .computerUnlock: UnlockSheet { door.closeModal(from: level) }
        case .computerSpeechModels: SpeechModelsSheet { door.closeModal(from: level) }
        case .finishAtComputer(let step): FinishAtComputerSheet(step: step) { door.closeModal(from: level) }
        case .settingsWaiting: SettingsWaitingSheet { door.closeModal(from: level) }
        case .reachComputer: ReachSheet { door.closeModal(from: level) }
        case .setupStep(let opening): SetupStepSheet(opening: opening) { door.closeModal(from: level) }
        case .aiSheet(let sheet): AISheetView(sheet: sheet) { door.closeModal(from: level) }
        case .ownWords(let own): OwnWordsSheet(own: own) { door.closeModal(from: level) }
        case .savedWords(let words, let ref):
            SavedWordsSheet(words: words, ref: ref, api: life.api, removed: life.forgetSearch) {
                door.closeModal(from: level)
            }
        case .privacySheet(let sheet): PrivacySheetView(sheet: sheet) { door.closeModal(from: level) }
        case .phoneSheet(let sheet): PhoneSheetView(sheet: sheet) { door.closeModal(from: level) }
        case .pendantSheet(let sheet): PendantSheetView(sheet: sheet) { door.closeModal(from: level) }
        case .settingsAsk(let ask):
            SettingsAskScreen(ask: ask) { door.closeModal(from: level) }
        case .pendantPair: PairPendantSheet().sheetStack()
        case .pendantLightGuide: LightGuide().sheetStack()
        case .pendantReplace:
            ReplaceSheet {
                door.closeModal(from: level)
                door.open(.pendantPair, zoom: .system)
            }
            .sheetStack()
        case .pairOtherOptions:
            PairOtherOptionsSheet { door.closeModal(from: level) }
                .presentationDetents([.medium])
                .presentationDragIndicator(.visible)
                .presentationBackground(Palette.sheet)
        case .camera(let picked):
            CameraPicker { image in
                door.closeModal(from: level)
                if let image { picked(image) }
            }
            .ignoresSafeArea()
        case .computerScreen(let presentation):
            ComputerScreenPage(
                api: life.api,
                presentation: presentation,
                answerRequest: { request, onState in
                    await life.answerOnComputerScreen(request, for: life.pairedLife, settled: onState)
                },
                refreshItems: { await life.refreshItemsChecked(onlyNews: true) }
            ) { door.closeModal(from: level) }
        case .browserTurn(let presentation):
            BrowserTurnPage(
                presentation: presentation,
                paired: life.pairedLife,
                savedCards: BrowserTurnSavedCards(
                    saved: life.savedCards, additions: { life.vaultAdditions }, now: life.now),
                send: { try await life.browserTurn($0, for: $1) },
                sendCard: { await life.fillBrowserTurnCard($0, for: $1) },
                answerRequest: { request, paired, onState in
                    await life.answerOnComputerScreen(request, for: paired, settled: onState)
                }
            ) { door.closeModal(from: level) }
        case .messageVersions(let message):
            MessageVersionsSheet(message: message).fittedSheet()
        case .leavePluginChat(let session, let keep):
            LeavePluginChat(session: session, close: { door.closeModal(from: level) }, keep: keep)
        case .pluginAnnotation(let annotation):
            PluginAnnotationSheet(
                annotation: annotation,
                isOutOfReach: life.isOutOfReach,
                propose: { try await life.proposePluginAction(annotation) }
            ).fittedSheet()
        case .forward(let presentation):
            ForwardSheet(presentation: presentation, refreshIntegrations: life.refreshIntegrations) {
                door.closeModal(from: level)
            }
        case .sendRecovery(let recovery):
            SendRecoverySheet(recovery: recovery) { door.closeModal(from: level) }
        case .voiceNamePicker(let presentation):
            VoiceNamePickerSheet(presentation: presentation) { door.closeModal(from: level) }
        case .loginSources: LoginSourcesSheet { door.closeModal(from: level) }
        case .loginSource(let source): LoginSourceSheet(source: source) { door.closeModal(from: level) }
        case .loginImport(let run):
            LoginImportSheet(
                run: run, savedLogins: life.savedLogins, savedCards: life.savedCards,
                onSaved: { life.vaultAdditions += 1 }
            ) { door.closeModal(from: level) }
            .id(ObjectIdentifier(run))
        case .addCard:
            AddCardSheet(savedCards: life.savedCards, now: life.now, onSaved: { life.vaultAdditions += 1 }) {
                door.closeModal(from: level)
            }
        case .ask, .matter, .matterHistory, .profile, .chatInfo, .file, .artifact, .archivedChats, .chatPage,
            .pluginChat, .draftLanding, .pendant, .settingsPage, .confirm, .filesPicker, .photos, .project:
            EmptyView()
        case .gallery: CatalogView { door.closeModal(from: level) }
        }
    }
}

/// The detail sheet for a plugin annotation tapped on any surface.
private struct PluginAnnotationSheet: View {
    let annotation: PluginAnnotation
    let isOutOfReach: Bool
    let proposeAction: () async throws -> PluginActionProposalResponse
    @Environment(\.dismiss) private var dismiss
    @State private var isSubmitting = false
    @State private var isProposed = false
    @State private var failure: String?

    init(
        annotation: PluginAnnotation,
        isOutOfReach: Bool,
        propose: @escaping () async throws -> PluginActionProposalResponse
    ) {
        (self.annotation, self.isOutOfReach, self.proposeAction) = (annotation, isOutOfReach, propose)
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
                VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                    Caps("Plugin")
                    Text(annotation.pluginId).font(.meta).foregroundStyle(Palette.muted)
                }
                if let detail = annotation.detail, !detail.isEmpty {
                    MarkdownView(text: detail, isAnswer: true)
                        .textSelection(.enabled)
                }
                if let action = annotation.action {
                    VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
                        if isProposed {
                            Text("Card ready")
                                .font(.body15)
                                .foregroundStyle(Palette.ok)
                        } else {
                            Button(action.label) { propose() }
                                .buttonStyle(.pill(.filled, isBusy: isSubmitting))
                                .disabled(isOutOfReach || isSubmitting)
                        }
                        if let failure {
                            Text(failure)
                                .font(.meta)
                                .foregroundStyle(Palette.flag)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                    }
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal, Metrics.gutter)
            .padding(.vertical, Metrics.Spacing.m)
        }
        .navigationTitle(annotation.label)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar { CloseItem { dismiss() } }
        .sheetStack()
    }

    private func propose() {
        guard !isSubmitting else { return }
        isSubmitting = true
        failure = nil
        Task {
            do {
                _ = try await proposeAction()
                isProposed = true
            } catch {
                failure = error.localizedDescription
            }
            isSubmitting = false
        }
    }
}

/// The system camera, taking one photo.
private struct CameraPicker: UIViewControllerRepresentable {
    let taken: (UIImage?) -> Void

    func makeUIViewController(context: Context) -> UIImagePickerController {
        let picker = UIImagePickerController()
        picker.sourceType = .camera
        picker.delegate = context.coordinator
        return picker
    }

    func updateUIViewController(_: UIImagePickerController, context _: Context) {}

    func makeCoordinator() -> Coordinator { Coordinator(taken: taken) }

    final class Coordinator: NSObject, UIImagePickerControllerDelegate, UINavigationControllerDelegate {
        let taken: (UIImage?) -> Void
        init(taken: @escaping (UIImage?) -> Void) { self.taken = taken }

        func imagePickerController(
            _: UIImagePickerController,
            didFinishPickingMediaWithInfo info: [UIImagePickerController.InfoKey: Any]
        ) {
            taken(info[.originalImage] as? UIImage)
        }

        func imagePickerControllerDidCancel(_: UIImagePickerController) { taken(nil) }
    }
}

extension View {
    /// When to be reminded of what a card's ✕ puts off: the system's own menu, out of that ✕. Presented from here,
    /// the one file that draws over anything.
    func putAwayMenu(
        _ title: String, isOpen: Binding<Bool>, choose: @escaping (SettingsReminders.Choice) -> Void
    ) -> some View {
        confirmationDialog(title, isPresented: isOpen, titleVisibility: .visible) {
            ForEach(SettingsReminders.Choice.allCases, id: \.self) { choice in
                Button(choice.words) { choose(choice) }.accessibilityIdentifier(AID.settingsPutAway("\(choice)"))
            }
            // Without a role: a menu out of a button leaves a cancel role out, and Cancel is drawn.
            Button(PhoneCopy.cancel) { /* the system closes it */  }
        }
    }

    /// Which maps app opens an address tapped in a chat: the system's own menu.
    func mapsMenu(_ address: Binding<String?>, opens: [MapsApp], open: @escaping (MapsApp, String) -> Void) -> some View
    {
        confirmationDialog(
            address.wrappedValue ?? "",
            isPresented: Binding(get: { address.wrappedValue != nil }, set: { if !$0 { address.wrappedValue = nil } }),
            titleVisibility: .visible, presenting: address.wrappedValue
        ) { address in
            ForEach(opens, id: \.self) { app in Button("Open in \(app.name)") { open(app, address) } }
            Button(PhoneCopy.cancel, role: .cancel) { /* the system closes it */  }
        }
    }
}
