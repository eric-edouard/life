import LifeNavigation
import LifeWire
import LifeThreadState
import LifeUI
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
    /// Over Computer: putting it to sleep, `slept` once it went; its backup; its updates; Unlock from iPhone.
    case computerSleepNow(slept: () -> Void)
    case computerBackup, computerUnlock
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
    /// Over the phone's settings: what iOS allows, signing in to a messaging app (`PhoneSheetView`).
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
    /// iOS's photo library picker, several at once.
    case photos(picked: ([AskAttachment]) -> Void)
    /// The camera, for one photo.
    case camera(picked: (UIImage) -> Void)
    /// His computer's screen and his hands on it, over everything (`ComputerScreenPage`); opened for a card, framed on what
    /// it asks him to do there.
    case computerScreen(ComputerScreenPresentation? = nil)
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
    /// Forward…: his chats, then the picked one's preview and Send, a sheet over a chat page (`ForwardSheet`).
    case forward(ForwardPresentation)
    /// Alternative pairing options sheet (iPhone Camera app or paste pairing link).
    case pairOtherOptions
    /// The component gallery, as its own screen (Settings → Computer → Connection and setup → Developer).
    case gallery
    /// "Working on": what his agents are doing now, zoomed out of the agents' pill (`AgentWorkPage`).
    case agentWork
    /// Global search, what is his on the tab it is opened from first (`SearchPage`).
    case search(SearchPresentation)

    struct SetupStepOpening {
        /// `MacStep.id`.
        let id: String
        /// It worked before: said as a fix, never as a first setup.
        var isRepair = false
        /// It is back within a week of its last fix.
        var didNotHold = false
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

    /// Pages pushed on a tab's `NavigationStack`, beneath the persistent `AskField`.
    var isPushed: Bool {
        switch self {
        case .ask, .matter, .matterHistory, .profile, .chatInfo, .file, .artifact, .archivedChats, .chatPage,
            .draftLanding, .agentWork, .pendant, .settings(nil), .settingsPage, .search:
            true
        default: false
        }
    }

    /// Every page but a chat (its composer is its own), chat info, file, artifact, Pendant, or Settings screen, which
    /// keeps the field's words, attachments and draft edit untouched below it.
    var isFieldPage: Bool {
        switch self {
        case .file, .artifact, .pendant, .settings, .settingsPage, .settingDetail, .aiSheet, .ownWords, .savedWords,
            .settingsAsk, .privacySheet, .computerSleepNow, .computerBackup, .computerUnlock,
            .finishAtComputer, .settingsWaiting, .setupStep, .reachComputer, .phoneSheet, .pendantSheet, .search,
            .voiceNamePicker, .chatPage, .chatInfo, .matterHistory, .pluginAnnotation:
            false
        default: true
        }
    }

    /// An Ask page's id: `ThreadRequests` reads the top one's ask from them (`openRef(onTop:)`).
    var askID: UUID? { if case .ask(let page) = self { page.id } else { nil } }

    /// Only the two root tabs (`Life`, `Messaging`) and `ChatPage` show bottom `CompactTabs` (all three share a bottom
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
    /// Screen-space center of the detached bottom-right Search button in `CompactTabs`, read by
    /// `CompactSearchZoomSource` inside each `NavigationStack` layer so native `.zoom` survives tab hiding.
    var compactSearchCenter: CGPoint?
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
        set { pages.lifePath = newValue }
    }
    /// Messaging's `NavigationStack` path (`MessagingTab`).
    var messagingPath: [Shown] {
        get { pages.messagingPath }
        set { pages.messagingPath = newValue }
    }
    /// The Ask/Matter/Profile pages `AskField` speaks to on Life's tab.
    var fieldPages: [Shown] { pages.fieldPages }
    var askPages: [UUID] { pages.askPages }
    /// The top Life page (Ask, Matter, or Profile) `AskField` speaks to.
    var topField: OutsideThread? { pages.topField }
    /// Whether the visible destination currently shows Life's shared composer.
    var hasLifeComposer: Bool { pages.hasLifeComposer }

    func isTopLayer(_ page: UUID?, in tab: AppTab) -> Bool { pages.isTopLayer(page, in: tab) }
    func isUncovered(_ path: SettingsPath) -> Bool { pages.isUncovered(path) }
    /// Nothing over Settings' pages: no modal, or only the Settings sheet holding them.
    var isSettingsUncovered: Bool { modals.last.map { $0.what.modalNavigation == .settings } ?? true }
    /// Whether `layer` (a tab's root by its name, a page by its id) is on top of its own tab, in front or beside it: its
    /// room for the tabs is live (`CompactTabsSlot`).
    func isFrontLayer(_ layer: String) -> Bool {
        layer == lifePath.last?.id.uuidString ?? AppTab.life.rawValue
            || layer == messagingPath.last?.id.uuidString ?? AppTab.messaging.rawValue
    }
    /// The zoom-source scope of whichever root or pushed page is currently on top of the active tab.
    var frontScope: String {
        let path = selectedTab == .life ? lifePath : messagingPath
        return path.last?.id.uuidString ?? selectedTab.rawValue
    }
    /// The chat in front of him, nothing over it.
    var chatInFront: ChatPageTarget? {
        let path = selectedTab == .life ? lifePath : messagingPath
        guard let top = path.last, isTopLayer(top.id, in: selectedTab), case .chatPage(let shown) = top.what
        else { return nil }
        return shown.target
    }
    /// What stands in front of him, sent with his words: the thread's rows only with nothing over them, a page by its ref
    /// alone, and nothing at all from a locked phone or another app.
    func screenInFront(cards: ThreadRequests) -> MainSessionScreen {
        guard UIApplication.shared.applicationState == .active else { return .init() }
        if isTopLayer(nil, in: .life) { return cards.threadScreen() }
        let path = selectedTab == .life ? lifePath : messagingPath
        guard let top = path.last, isTopLayer(top.id, in: selectedTab) else { return .init() }
        switch top.what {
        case .ask(let shown):
            let ref = cards.openedAsk(for: shown.id)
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
    /// The Ask page in front of him, nothing over it.
    var askInFront: AskPresentation? {
        let path = selectedTab == .life ? lifePath : messagingPath
        guard let top = path.last, isTopLayer(top.id, in: selectedTab), case .ask(let shown) = top.what else {
            return nil
        }
        return shown
    }
    /// Whether the Pendant screen is currently the top layer.
    var isPendantInFront: Bool {
        let path = selectedTab == .life ? lifePath : messagingPath
        guard let top = path.last, isTopLayer(top.id, in: selectedTab), case .pendant = top.what else { return false }
        return true
    }
    /// Whether Search is the top pushed page on the active tab.
    var isSearchInFront: Bool {
        let path = selectedTab == .life ? lifePath : messagingPath
        guard let top = path.last, case .search = top.what else { return false }
        return true
    }
    /// Whether the Settings Updates page is currently uncovered in front.
    var isHostUpdatesInFront: Bool {
        if let top = modals.last {
            return top.what.modalNavigation == .settings && settingsPath.last?.page == .updates
        }
        let path = selectedTab == .life ? lifePath : messagingPath
        guard let top = path.last, isTopLayer(top.id, in: selectedTab), case .settingsPage(.updates) = top.what else {
            return false
        }
        return true
    }
    /// Which tabs show (`TabbedPages.tabsShown`).
    func tabsShown(isTabBarAtBottom: Bool, isKeyboardUp: Bool, isFieldFocused: Bool) -> TabsShown {
        pages.tabsShown(isTabBarAtBottom: isTabBarAtBottom, isKeyboardUp: isKeyboardUp, isFieldFocused: isFieldFocused)
    }

    /// Opens `what` over whatever is open. Pass `animated: false` for instant notification launches.
    func open(
        _ what: OutsideThread, on tab: AppTab? = nil, animated: Bool = true, zoom: ZoomOrigin,
        closed: (() -> Void)? = nil
    ) {
        if what.isPushed {
            UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
        }
        animate(animated) { pages.open(what, on: tab, zoomFrom: zoom.sourceID, closed: closed) }
    }

    /// Leave Settings or chat info for a request's page, keeping the current tab and its conversation underneath.
    func openAsk(_ ask: AskPresentation, zoom: ZoomOrigin) {
        pages.closeModal(from: 0)
        open(.ask(ask), zoom: zoom)
    }

    /// Opens Search with the same native zoom transition as Settings and Pendant.
    func openSearch(zoom: ZoomOrigin = .system) {
        self.open(.search(SearchPresentation(origin: selectedTab)), zoom: zoom)
    }

    /// Leaves a search that is on top for the page it was asked from.
    func closeSearch() {
        let path = selectedTab == .life ? lifePath : messagingPath
        guard case .search = path.last?.what else { return }
        animate(false) {
            if selectedTab == .life { lifePath.removeLast() } else { messagingPath.removeLast() }
        }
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
        animate(animated) { action = pages.selectOrReselect(tab) }
        return action
    }

    /// Back to `tab`: closes every modal and `tab`'s pages, then selects it.
    func closeAll(in tab: AppTab, animated: Bool = true) {
        animate(animated) { pages.closeAll(in: tab) }
    }

    /// Closes everything on both tabs: only for another pairing.
    func closeAll(animated: Bool = true) {
        animate(animated) { pages.closeAll() }
    }

    /// Every chat target currently mounted on either tab's stack.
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

    fileprivate func closeModal(from level: Int) { pages.closeModal(from: level) }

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
    var body: some View {
        content.modifier(PageTransition(source: page.zoomFrom))
    }

    private var content: some View {
        Group {
            switch page.what {
            case .ask(let presentation): CardFullScreenView(presentation: presentation)
            case .matter(let presentation): MatterFullScreenView(presentation: presentation)
            case .matterHistory(let presentation): MatterHistoryView(presentation: presentation)
            case .profile(let presentation): ProfileFullScreenView(presentation: presentation)
            case .file(let presentation): FilePage(presentation: presentation)
            case .artifact(let presentation): ArtifactPreviewPage(presentation: presentation)
            case .archivedChats: ArchivedChats()
            case .chatPage(let presentation): ChatPage(presentation: presentation)
            case .chatInfo(let target): ChatInfoSheet(target: target)
            case .draftLanding(let presentation): DraftLandingPage(presentation: presentation)
            case .agentWork: AgentWorkPage()
            case .search(let presentation): SearchPage(presentation: presentation)
            case .pendant: PendantView()
            case .settings(let initial): SettingsScreen(initial: initial, isPushed: true)
            case .settingsPage(let page): SettingsPageView(page: page)
            default: EmptyView()
            }
        }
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
        .compactSearchZoomSource(scope: page.id.uuidString)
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
        case .camera, .computerScreen: return top
        default: return nil
        }
    }

    private var sheet: OutsideThreadDoor.Shown? {
        guard let top else { return nil }
        switch top.what {
        case .camera, .computerScreen, .confirm, .filesPicker: return nil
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
                    sheetPage(shown.what)
                        .scrollEdgeEffectStyle(.soft, for: .vertical)
                        .modifier(Self(level: level + 1)))
                if let id = shown.zoomFrom, let zoom {
                    page.navigationTransition(.zoom(sourceID: id, in: zoom))
                } else {
                    page
                }
            }
            .sheet(item: Binding(get: { sheet }, set: { if $0 == nil { door.closeModal(from: level) } })) { shown in
                if case .photos(let picked) = shown.what {
                    AttachmentPhotos { attachments in
                        guard top?.id == shown.id else { return }
                        door.closeModal(from: level)
                        if !attachments.isEmpty { picked(attachments) }
                    }
                    .id(shown.id)
                    .modifier(Self(level: level + 1))
                } else {
                    let page = AnyView(
                        sheetPage(shown.what)
                            .scrollEdgeEffectStyle(.soft, for: .vertical)
                            .modifier(Self(level: level + 1)))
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
        case .settingDetail(let detail): SettingDetailSheet(detail: detail) { door.closeModal(from: level) }
        case .computerSleepNow(let slept): ComputerSleepSheet(slept: slept) { door.closeModal(from: level) }
        case .computerBackup: BackupSheet { door.closeModal(from: level) }
        case .computerUnlock: UnlockSheet { door.closeModal(from: level) }
        case .finishAtComputer(let step): FinishAtComputerSheet(step: step) { door.closeModal(from: level) }
        case .settingsWaiting: SettingsWaitingSheet { door.closeModal(from: level) }
        case .reachComputer: ReachSheet { door.closeModal(from: level) }
        case .setupStep(let opening): SetupStepSheet(opening: opening) { door.closeModal(from: level) }
        case .aiSheet(let sheet): AISheetView(sheet: sheet) { door.closeModal(from: level) }
        case .ownWords(let own): OwnWordsSheet(own: own) { door.closeModal(from: level) }
        case .savedWords(let words, let ref):
            SavedWordsSheet(words: words, ref: ref, api: life.api) { door.closeModal(from: level) }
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
        case .messageVersions(let message):
            MessageVersionsSheet(message: message).fittedSheet()
        case .pluginAnnotation(let annotation):
            PluginAnnotationSheet(
                annotation: annotation,
                isOutOfReach: life.isOutOfReach,
                propose: { try await life.proposePluginAction(annotation) }
            ).fittedSheet()
        case .forward(let presentation):
            ForwardSheet(presentation: presentation) { door.closeModal(from: level) }
        case .voiceNamePicker(let presentation):
            VoiceNamePickerSheet(presentation: presentation) { door.closeModal(from: level) }
        case .ask, .matter, .matterHistory, .profile, .chatInfo, .file, .artifact, .archivedChats, .chatPage,
            .draftLanding, .agentWork, .pendant, .settingsPage, .confirm, .filesPicker, .photos, .search:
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
}
