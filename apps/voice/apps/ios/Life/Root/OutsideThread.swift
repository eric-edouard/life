import LifeConnector
import PhotosUI
import QuickLook
import SwiftUI
import UniformTypeIdentifiers

// Everything presented over the chat thread goes through `OutsideThreadDoor` and is presented here alone:
// - Contextual thread overlays (`.ask`, `.matter`, `.profile`) render directly inside `RootView`'s chat `ZStack`
//   via `InChatOverlayStack` (strictly above `ThreadView`, strictly below the ONE persistent `AskField`), with
//   120fps progressive backdrop blur (`ZoomOverlayStage`) and zero UIKit modal hacks or environment forwarding.
// - Modal sheets and system dialogs (`.settings`, `.pendant`, `.confirm`, `.filesPicker`, etc.) present over the root
//   window and cover `AskField`.
// `scripts/thread-covers.test.ts` enforces that no other file under `Life/` calls `.sheet`, `.fullScreenCover`,
// `.alert`, `.popover`, `.confirmationDialog`, `.inspector`, or file pickers.

/// What may open over the thread: contextual in-chat overlays (Ask, Matter, Profile — beneath the persistent `AskField`),
/// modal sheets (Settings, Pendant, Pairing options — over `AskField`), confirmations, and iOS system pickers.
enum OutsideThread {
    /// Native Settings sheet, opened on Connection / Diagnostics / Backup / Pair (its root is inside the Pendant).
    case settings(SettingsDestination)
    /// Full-screen Ask view (zoomed from a chat link, or opened immediately from a push notification).
    case ask(AskPresentation)
    /// Full-screen Matter view (zoomed from a chat link, ask breadcrumb, or profile).
    case matter(MatterPresentation)
    /// Full-screen Person profile view (zoomed from a face or link).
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
    /// Quick Look, on a photo or file of his asks kept on the phone.
    case quickLook(URL)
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

    /// Contextual thread overlays render inside `InChatOverlayStack` beneath the persistent `AskField`.
    var isOverlay: Bool {
        switch self {
        case .ask, .matter, .profile: true
        default: false
        }
    }

    /// The source-frame id if opened from a link/card on screen.
    var zoomSourceID: String? {
        switch self {
        case .ask(let p): p.sourceID
        case .matter(let p): p.sourceID
        case .profile(let p): p.sourceID
        default: nil
        }
    }
}

/// What is open over the thread, split into in-chat overlays (`.ask`, `.matter`, `.profile`) and root-level modals
/// (`.settings`, `.pendant`, confirmations, pickers).
@Observable final class OutsideThreadDoor {
    struct Shown: Identifiable {
        let id = UUID()
        let what: OutsideThread
        let animated: Bool
        /// Called once it has gone, however it went.
        let closed: (() -> Void)?
    }

    private(set) var shown: [Shown] = []
    /// Overlay IDs currently running their smooth zoom-out + progressive unblur animation before removal.
    private(set) var closingOverlayIDs: Set<UUID> = []

    /// Contextual overlays currently open inside the chat screen beneath `AskField` (oldest -> newest).
    var overlays: [Shown] { shown.filter { $0.what.isOverlay } }

    /// Root-level modal sheets/alerts currently open over `AskField`.
    var modals: [Shown] { shown.filter { !$0.what.isOverlay } }

    /// The topmost non-closing overlay (Ask, Matter, or Profile), used to scope `RootView`'s persistent `AskField`.
    var topOverlay: OutsideThread? {
        overlays.last { !closingOverlayIDs.contains($0.id) }?.what
    }

    /// Opens `what` over whatever is open; its id closes it. Pass `animated: false` for instant notification launches.
    @discardableResult func open(
        _ what: OutsideThread, animated: Bool = true, closed: (() -> Void)? = nil
    ) -> UUID {
        let new = Shown(what: what, animated: animated, closed: closed)
        if animated {
            shown.append(new)
        } else {
            var transaction = Transaction()
            transaction.disablesAnimations = true
            withTransaction(transaction) { shown.append(new) }
        }
        return new.id
    }

    /// Triggers smooth zoom-out + progressive unblur on a specific overlay.
    func requestCloseOverlay(_ id: UUID) {
        guard overlays.contains(where: { $0.id == id }) else { return }
        closingOverlayIDs.insert(id)
    }

    /// Triggers smooth zoom-out + progressive unblur on the topmost overlay.
    func requestCloseTopOverlay() {
        guard let top = overlays.last(where: { !closingOverlayIDs.contains($0.id) }) else { return }
        closingOverlayIDs.insert(top.id)
    }

    /// Triggers smooth zoom-out + progressive unblur on all open overlays, returning cleanly to the chat thread.
    func requestCloseOverlays() {
        for item in overlays {
            closingOverlayIDs.insert(item.id)
        }
    }

    /// Removes `id` once its exit animation finishes (for overlays, never wipes a newly opened overlay stacked above it).
    func close(_ id: UUID) {
        closingOverlayIDs.remove(id)
        guard let idx = shown.firstIndex(where: { $0.id == id }) else { return }
        let item = shown[idx]
        if item.what.isOverlay {
            shown.remove(at: idx)
            item.closed?()
            return
        }
        let toRemove = shown[idx...].filter { !$0.what.isOverlay }
        let removeIDs = Set(toRemove.map(\.id))
        shown.removeAll { removeIDs.contains($0.id) }
        toRemove.reversed().forEach { $0.closed?() }
    }

    /// Immediately closes all contextual overlays (e.g. instant push-notification switch).
    func closeOverlays(animated: Bool = true) {
        if animated {
            requestCloseOverlays()
            return
        }
        let gone = overlays
        guard !gone.isEmpty else { return }
        let removeIDs = Set(gone.map(\.id))
        closingOverlayIDs.subtract(removeIDs)
        var transaction = Transaction()
        transaction.disablesAnimations = true
        withTransaction(transaction) { shown.removeAll { removeIDs.contains($0.id) } }
        gone.reversed().forEach { $0.closed?() }
    }

    /// Closes everything: back to the thread alone.
    func closeAll(animated: Bool = true) {
        closingOverlayIDs.removeAll()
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
    /// Attaches root-level modal presentation (Settings, Pendant, confirmations, pickers) and shares the door + zoom
    /// source registry across the view tree.
    func outsideThreadDoor(_ door: OutsideThreadDoor, zoomSources: ZoomSourceRegistry) -> some View {
        modifier(ModalLevel(level: 0))
            .environment(door)
            .environment(\.zoomSources, zoomSources)
    }
}

/// Renders active `.ask`, `.matter`, and `.profile` overlays directly inside `RootView`'s chat `ZStack` —
/// strictly above `ThreadView` and strictly below the ONE persistent `AskField`.
struct InChatOverlayStack: View {
    let door: OutsideThreadDoor

    var body: some View {
        ForEach(door.overlays) { item in
            overlayView(item.what)
                .zoomOverlayStage(
                    sourceID: item.what.zoomSourceID,
                    animated: item.animated,
                    isClosing: door.closingOverlayIDs.contains(item.id),
                    onBeginClose: { door.requestCloseOverlay(item.id) }
                ) {
                    door.close(item.id)
                }
                .environment(\.isTopLayer, item.id == door.shown.last?.id)
        }
    }

    @ViewBuilder private func overlayView(_ what: OutsideThread) -> some View {
        switch what {
        case .ask(let presentation): AskFullScreenView(presentation: presentation)
        case .matter(let presentation): MatterFullScreenView(presentation: presentation)
        case .profile(let presentation): ProfileFullScreenView(presentation: presentation)
        default: EmptyView()
        }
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

    private var lookedAt: URL? {
        if case .quickLook(let url)? = top?.what { url } else { nil }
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
        case .pendant, .camera, .confirm, .filesPicker, .photos, .quickLook: return nil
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
            .quickLookPreview(Binding(get: { lookedAt }, set: { if $0 == nil { door.closeModal(from: level) } }))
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
        case .ask, .matter, .profile, .confirm, .filesPicker, .photos, .quickLook: EmptyView()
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
