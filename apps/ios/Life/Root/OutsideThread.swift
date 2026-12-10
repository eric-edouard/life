import LifeNavigation
import LifeWire
import LifeUI
import PhotosUI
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
    /// Over Settings: what one setting is (its "i").
    case settingInfo(Setting.Info)
    /// Full-screen Ask view (pushed from a chat link, or opened immediately from a push notification).
    case ask(AskPresentation)
    /// Full-screen Matter view (from a chat link, ask breadcrumb, or profile).
    case matter(MatterPresentation)
    /// Full-screen Person profile view (from a face or link).
    case profile(ProfilePresentation)
    /// The Pendant's sheet, from the top-right control.
    case pendant
    /// Over the Pendant: pairing a pendant, and replacing it (which then pairs).
    case pendantPair, pendantReplace
    /// "Are you sure?" before an act that can't be taken back.
    case confirm(Confirmation)
    /// iOS's Files picker: one folder, or any files, several at once.
    case filesPicker(types: [UTType], picked: (Result<[URL], any Error>) -> Void)
    /// iOS's photo library picker, several at once.
    case photos(limit: Int, picked: ([PhotosPickerItem]) -> Void)
    /// The camera, for one photo.
    case camera(picked: (UIImage) -> Void)
    /// One file, full page (his ask's or a card's), the system's Quick Look of it.
    case file(FilePresentation)
    /// His archived chats, pushed on Messaging from "Archived (N)" (`ArchivedChats`).
    case archivedChats
    /// A chat page, pushed on Messaging from a chat row or a `chat:` link (`ChatPage`).
    case chatPage(ChatPagePresentation)
    /// A draft-ready notification's tap while its read resolves (`DraftLandingPage`): then its chat page, or the card.
    case draftLanding(DraftLandingPresentation)
    /// A chat's info, a sheet over its page from a tap on its head (`ChatInfoSheet`).
    case chatInfo(ChatPageTarget)
    /// An edited message's versions, oldest first: a small sheet from its "Edited" (`MessageVersionsSheet`).
    case messageVersions(MessageRef)
    /// Forward…: his chats, then the picked one's preview and Send, a sheet over a chat page (`ForwardSheet`).
    case forward(ForwardPresentation)
    /// Alternative pairing options sheet (iPhone Camera app or paste pairing link).
    case pairOtherOptions(onPreviewFlow: (() -> Void)?)
    #if DEBUG
        /// The component gallery, as its own screen.
        case gallery
    #endif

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
        case .settings: .settings
        case .forward: .forward
        default: nil
        }
    }
    /// Messaging's own pages open on it; every other page on the tab it is opened from.
    var tab: AppTab? {
        switch self {
        case .archivedChats, .chatPage: .messaging
        // A suggestion resolves on Messaging; a card on the tab it is tapped from (spec §9.1).
        case .draftLanding(let landing): landing.kind == .card ? nil : .messaging
        default: nil
        }
    }

    /// Pages pushed on a tab's `NavigationStack`, beneath the persistent `AskField`.
    var isPushed: Bool {
        switch self {
        case .ask, .matter, .profile, .file, .archivedChats, .chatPage, .draftLanding: true
        default: false
        }
    }

    /// Every page but a file's, which only shows the file over the page below it, so opening one keeps the field's
    /// words, attachments and draft edit.
    var isFieldPage: Bool { if case .file = self { false } else { true } }

    /// An Ask page's id: `ThreadCards` reads the top one's ask from them (`openRef(onTop:)`).
    var askID: UUID? { if case .ask(let page) = self { page.id } else { nil } }

    /// A chat page: its composer at the bottom, the tabs hide (in regular width the page hides the system's itself,
    /// `ChatPage`'s `.toolbar(.hidden, for: .tabBar)`).
    var hidesTabs: Bool { if case .chatPage = self { true } else { false } }
}

/// What is open over each tab, kept by `TabbedPages` (Kit, where it is tested); the door adds only SwiftUI's animation.
@Observable final class OutsideThreadDoor {
    typealias Shown = TabbedPages<OutsideThread>.Shown

    private let pages = TabbedPages<OutsideThread>()
    var settingsPath: [SettingsPath] {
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
    /// A draft-ready tap's ending words, on the Messaging screen it ended on (`DraftLandingNotice`).
    var draftLandingLine: DraftLandingLine?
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
    /// The Life pages `AskField` speaks to, whatever tab is selected.
    var fieldPages: [Shown] { pages.fieldPages }
    var askPages: [UUID] { pages.askPages }
    /// The top Life page (Ask, Matter, or Profile) `AskField` speaks to.
    var topField: OutsideThread? { pages.topField }

    func isTopLayer(_ page: UUID?, in tab: AppTab) -> Bool { pages.isTopLayer(page, in: tab) }
    /// Which tabs show (`TabbedPages.tabsShown`).
    func tabsShown(isTabBarAtBottom: Bool, isKeyboardUp: Bool, isFieldFocused: Bool) -> TabsShown {
        pages.tabsShown(isTabBarAtBottom: isTabBarAtBottom, isKeyboardUp: isKeyboardUp, isFieldFocused: isFieldFocused)
    }

    /// Opens `what` over whatever is open. Pass `animated: false` for instant notification launches.
    func open(_ what: OutsideThread, animated: Bool = true, zoomFrom: String? = nil, closed: (() -> Void)? = nil) {
        animate(animated) { pages.open(what, zoomFrom: zoomFrom, closed: closed) }
    }

    /// External deep links and pushes: opens `what` in place of what its tab shows, with zero animation.
    func replace(with what: OutsideThread) {
        animate(false) { pages.replace(with: what) }
    }

    /// Pops the selected tab's pages.
    func closeOverlays(animated: Bool = true) {
        animate(animated) { pages.closeOverlays() }
    }

    /// Back to `tab`: closes every modal and `tab`'s pages, then selects it.
    func closeAll(in tab: AppTab, animated: Bool = true) {
        animate(animated) { pages.closeAll(in: tab) }
    }

    /// Closes everything on both tabs: only for another pairing.
    func closeAll(animated: Bool = true) {
        animate(animated) { pages.closeAll() }
    }

    fileprivate func closeModal(from level: Int) { pages.closeModal(from: level) }

    private func animate(_ animated: Bool, _ change: () -> Void) {
        var transaction = Transaction()
        transaction.disablesAnimations = !animated
        withTransaction(transaction, change)
    }
}

extension View {
    /// Attaches root-level modal presentation (Settings, Pendant, confirmations, pickers) and shares the door.
    func outsideThreadDoor(_ door: OutsideThreadDoor) -> some View {
        modifier(ModalLevel(level: 0))
            .environment(door)
    }
}

/// One page pushed over the thread: an Ask, Matter or Profile, on the thread's ground. It keeps what it shows while
/// the system slides it away, after the door has let it go.
struct OverlayPage: View {
    let door: OutsideThreadDoor
    let page: OutsideThreadDoor.Shown
    @Environment(\.pageZoom) private var zoom

    var body: some View {
        if let id = page.zoomFrom, let zoom {
            content.navigationTransition(.zoom(sourceID: id, in: zoom))
        } else {
            content
        }
    }

    private var content: some View {
        Group {
            switch page.what {
            case .ask(let presentation): CardFullScreenView(presentation: presentation)
            case .matter(let presentation): MatterFullScreenView(presentation: presentation)
            case .profile(let presentation): ProfileFullScreenView(presentation: presentation)
            case .file(let presentation): FilePage(presentation: presentation)
            case .archivedChats: ArchivedChats()
            case .chatPage(let presentation): ChatPage(presentation: presentation)
            case .draftLanding(let presentation): DraftLandingPage(presentation: presentation)
            default: EmptyView()
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Palette.bg.ignoresSafeArea())
        .environment(\.isTopLayer, door.isTopLayer(page.id, in: page.tab))
        .environment(\.pageID, page.id)
    }
}

private struct ModalLevel: ViewModifier {
    let level: Int
    @Environment(OutsideThreadDoor.self) private var door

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

    private var photos: (limit: Int, picked: ([PhotosPickerItem]) -> Void)? {
        if case .photos(let limit, let picked)? = top?.what { (limit, picked) } else { nil }
    }

    private var fullScreen: OutsideThreadDoor.Shown? {
        guard let top else { return nil }
        switch top.what {
        case .pendant, .camera: return top
        default: return nil
        }
    }

    private var sheet: OutsideThreadDoor.Shown? {
        guard let top else { return nil }
        switch top.what {
        case .pendant, .camera, .confirm, .filesPicker, .photos: return nil
        default: return top
        }
    }

    private func isShown(_ shown: Bool) -> Binding<Bool> {
        Binding(get: { shown }, set: { if !$0 { door.closeModal(from: level) } })
    }

    func body(content: Content) -> some View {
        let files = files
        let photos = photos
        return
            content
            .fullScreenCover(
                item: Binding(get: { fullScreen }, set: { if $0 == nil { door.closeModal(from: level) } })
            ) { shown in
                AnyView(sheetPage(shown.what).modifier(ModalLevel(level: level + 1)))
            }
            .sheet(item: Binding(get: { sheet }, set: { if $0 == nil { door.closeModal(from: level) } })) { shown in
                AnyView(sheetPage(shown.what).modifier(ModalLevel(level: level + 1)))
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
            .photosPicker(
                isPresented: isShown(photos != nil),
                // A pick dismisses the picker without clearing its entry here: close it, or the next Photos opens nothing.
                selection: Binding(
                    get: { [] },
                    set: {
                        photos?.picked($0)
                        door.closeModal(from: level)
                    }),
                maxSelectionCount: photos?.limit ?? 1, selectionBehavior: .ordered, matching: .images
            )
    }

    @ViewBuilder private func sheetPage(_ what: OutsideThread) -> some View {
        switch what {
        case .settings(let initial): SettingsScreen(initial: initial)
        case .settingInfo(let info): SettingInfoSheet(info: info)
        case .pendant: PendantView()
        case .pendantPair: PairPendantSheet().sheetStack()
        case .pendantReplace:
            ReplaceSheet {
                door.closeModal(from: level)
                door.open(.pendantPair)
            }
            .sheetStack()
        case .pairOtherOptions(let onPreviewFlow):
            PairOtherOptionsSheet(onPreviewFlow: onPreviewFlow) { door.closeModal(from: level) }
                .presentationDetents([.medium])
                .presentationDragIndicator(.visible)
                .presentationBackground(Palette.sheet)
        case .camera(let picked):
            CameraPicker { image in
                door.closeModal(from: level)
                if let image { picked(image) }
            }
            .ignoresSafeArea()
        case .chatInfo(let target):
            ChatInfoSheet(target: target).fittedSheet()
        case .messageVersions(let message):
            MessageVersionsSheet(message: message).fittedSheet()
        case .forward(let presentation):
            ForwardSheet(presentation: presentation) { door.closeModal(from: level) }
        case .ask, .matter, .profile, .file, .archivedChats, .chatPage, .draftLanding, .confirm, .filesPicker, .photos:
            EmptyView()
        #if DEBUG
            case .gallery: CatalogView { door.closeModal(from: level) }
        #endif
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

    func updateUIViewController(_ picker: UIImagePickerController, context: Context) {}

    func makeCoordinator() -> Coordinator { Coordinator(taken: taken) }

    final class Coordinator: NSObject, UIImagePickerControllerDelegate, UINavigationControllerDelegate {
        let taken: (UIImage?) -> Void
        init(taken: @escaping (UIImage?) -> Void) { self.taken = taken }

        func imagePickerController(
            _ picker: UIImagePickerController,
            didFinishPickingMediaWithInfo info: [UIImagePickerController.InfoKey: Any]
        ) {
            taken(info[.originalImage] as? UIImage)
        }

        func imagePickerControllerDidCancel(_ picker: UIImagePickerController) { taken(nil) }
    }
}
