import Incidents
import LifeConnector
import LifeUI
import PhotosUI
import SwiftUI
import UniformTypeIdentifiers

// Everything presented over the chat thread goes through `OutsideThreadDoor` and is presented here alone:
// - Pages (`.ask`, `.matter`, `.profile`, `.file`) are pushed on `RootView`'s `NavigationStack` (`overlayPath`): the system's
//   push, back button and edge swipe, under the ONE persistent `AskField`.
// - Modal sheets and system dialogs (`.settings`, `.pendant`, `.confirm`, `.filesPicker`, etc.) present over the root
//   window and cover `AskField`.
// `scripts/thread-covers.test.ts` enforces that no other file under `Life/` calls `.sheet`, `.fullScreenCover`,
// `.alert`, `.popover`, `.confirmationDialog`, `.inspector`, or file pickers.

/// What may open over the thread: pages pushed over it (Ask, Matter, Profile — beneath the persistent `AskField`),
/// modal sheets (Settings, Pendant, Pairing options — over `AskField`), confirmations, and iOS system pickers.
enum OutsideThread {
    /// Native Settings sheet, opened at root (`nil`) or on Connection / Diagnostics / Backup / Pair.
    case settings(SettingsKey?)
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
        let act: () -> Void
    }

    /// Pages pushed on the thread's `NavigationStack`, beneath the persistent `AskField`.
    var isOverlay: Bool {
        switch self {
        case .ask, .matter, .profile, .file: true
        default: false
        }
    }

}

/// What is open over the thread, split into pushed pages (`.ask`, `.matter`, `.profile`, `.file`) and root-level modals
/// (`.settings`, `.pendant`, confirmations, pickers).
@Observable final class OutsideThreadDoor {
    struct Shown: Identifiable, Hashable {
        let id = UUID()
        let what: OutsideThread
        /// The view it grows from and shrinks back into (`pageZoomSource`); nil pushes as usual (a notification, a link
        /// inside Life's words).
        var zoomFrom: String?
        /// Called once it has gone, however it went.
        let closed: (() -> Void)?

        static func == (a: Self, b: Self) -> Bool { a.id == b.id }
        func hash(into hasher: inout Hasher) { hasher.combine(id) }
    }

    private(set) var shown: [Shown] = []

    /// Pages pushed over the thread beneath `AskField` (oldest -> newest).
    var overlays: [Shown] { shown.filter { $0.what.isOverlay } }

    /// Root-level modal sheets/alerts currently open over `AskField`.
    var modals: [Shown] { shown.filter { !$0.what.isOverlay } }

    /// The pages `AskField` speaks to: every page but a file's, which only shows the file over the page below it, so
    /// opening one keeps the field's words, attachments and draft edit.
    var fieldPages: [Shown] { overlays.filter { if case .file = $0.what { false } else { true } } }

    /// The Ask pages' ids (oldest -> newest): `ThreadAsks` reads the top one's ask from them (`openRef(onTop:)`).
    var askPages: [UUID] { overlays.compactMap { if case .ask(let page) = $0.what { page.id } else { nil } } }

    /// The top page (Ask, Matter, or Profile) `AskField` speaks to.
    var topOverlay: OutsideThread? { fieldPages.last?.what }

    /// The thread's `NavigationStack` path: the pages' ids. The system's back and swipe set it shorter.
    var overlayPath: [Shown] {
        get { overlays }
        set {
            let kept = Set(newValue.map(\.id))
            let gone = overlays.filter { !kept.contains($0.id) }
            guard !gone.isEmpty else { return }
            let goneIDs = Set(gone.map(\.id))
            shown.removeAll { goneIDs.contains($0.id) }
            gone.reversed().forEach { $0.closed?() }
        }
    }

    /// Opens `what` over whatever is open. Pass `animated: false` for instant notification launches.
    func open(_ what: OutsideThread, animated: Bool = true, zoomFrom: String? = nil, closed: (() -> Void)? = nil) {
        var transaction = Transaction()
        transaction.disablesAnimations = !animated
        withTransaction(transaction) { shown.append(Shown(what: what, zoomFrom: zoomFrom, closed: closed)) }
    }

    /// Closes every open modal/overlay and opens `what` directly with zero animation (external deep links and pushes).
    func replace(with what: OutsideThread) {
        closeAll(animated: false)
        open(what, animated: false)
    }

    /// Pops every page, back to the thread.
    func closeOverlays(animated: Bool = true) {
        var transaction = Transaction()
        transaction.disablesAnimations = !animated
        withTransaction(transaction) { overlayPath = [] }
    }

    /// Closes everything: back to the thread alone.
    func closeAll(animated: Bool = true) {
        if animated {
            close(from: 0)
        } else {
            var transaction = Transaction()
            transaction.disablesAnimations = true
            withTransaction(transaction) { close(from: 0) }
        }
    }

    fileprivate func closeModal(from level: Int) {
        let list = modals
        guard list.indices.contains(level) else { return }
        let gone = Array(list[level...])
        let removeIDs = Set(gone.map(\.id))
        shown.removeAll { removeIDs.contains($0.id) }
        gone.reversed().forEach { $0.closed?() }
    }

    fileprivate func close(from level: Int) {
        guard shown.indices.contains(level) else { return }
        let gone = shown[level...]
        shown.removeSubrange(level...)
        gone.reversed().forEach { $0.closed?() }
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
            case .ask(let presentation): AskFullScreenView(presentation: presentation)
            case .matter(let presentation): MatterFullScreenView(presentation: presentation)
            case .profile(let presentation): ProfileFullScreenView(presentation: presentation)
            case .file(let presentation): FilePage(presentation: presentation)
            default: EmptyView()
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Palette.bg.ignoresSafeArea())
        .environment(\.isTopLayer, page.id == door.shown.last?.id)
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
                Button("Cancel", role: .cancel) {}.accessibilityIdentifier("confirm.cancel")
                Button(c.action) { c.act() }.accessibilityIdentifier("confirm.act")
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
        case .ask, .matter, .profile, .file, .confirm, .filesPicker, .photos: EmptyView()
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
