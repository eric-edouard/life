import LifeConnector
import SwiftUI
import UniformTypeIdentifiers

// Everything presented over the chat thread goes through `OutsideThreadDoor` and is presented here by
// `outsideThreadDoor(_:zoomNamespace:)` on the root; `scripts/thread-covers.test.ts` enforces that no other file under
// `Life/` calls `.sheet`, `.fullScreenCover`, `.alert`, `.popover`, `.confirmationDialog`, `.inspector`, or file pickers.

/// What may open over the thread: sheets (Settings, Pendant, Pairing options), full-screen zoom views (Ask, Matter,
/// Profile), confirmations, and iOS system pickers.
enum OutsideThread {
    /// Native Settings sheet (root or pushed to Connection / Diagnostics / Backup / Pair).
    case settings(SettingsDestination?)
    /// Full-screen Ask view (zoomed from a chat link, or opened immediately from a push notification).
    case ask(AskPresentation)
    /// Full-screen Matter view (zoomed from a chat link or profile).
    case matter(MatterPresentation)
    /// Full-screen Person profile view (zoomed from a face or link).
    case profile(ProfilePresentation)
    /// The Pendant's sheet, from the top-right control.
    case pendant
    /// Over the Pendant: pairing a pendant, and replacing it (which then pairs).
    case pendantPair, pendantReplace
    /// "Are you sure?" before an act that can't be taken back.
    case confirm(Confirmation)
    /// iOS's Files picker, for a folder.
    case filesPicker(picked: (Result<URL, any Error>) -> Void)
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

    /// Full-screen covers use `.fullScreenCover` (supporting `.navigationTransition(.zoom)` and instant notification launch).
    var isFullScreen: Bool {
        switch self {
        case .ask, .matter, .profile: true
        default: false
        }
    }

    /// The matched zoom source id for native `.navigationTransition(.zoom)`, if opened from a chat row.
    var zoomSourceID: String? {
        switch self {
        case .ask(let p): p.sourceID
        case .matter(let p): p.sourceID
        case .profile(let p): p.sourceID
        default: nil
        }
    }
}

/// What is open over the thread, bottom to top: each level is presented over the one under it.
@Observable final class OutsideThreadDoor {
    struct Shown: Identifiable {
        let id = UUID()
        let what: OutsideThread
        /// Called once it has gone, however it went.
        let closed: (() -> Void)?
    }

    private(set) var shown: [Shown] = []

    /// Opens `what` over whatever is open; its id closes it. Pass `animated: false` for instant notification launches.
    @discardableResult func open(
        _ what: OutsideThread, animated: Bool = true, closed: (() -> Void)? = nil
    ) -> UUID {
        let new = Shown(what: what, closed: closed)
        if animated {
            shown.append(new)
        } else {
            var transaction = Transaction()
            transaction.disablesAnimations = true
            withTransaction(transaction) { shown.append(new) }
        }
        return new.id
    }

    /// Closes `id` and everything over it.
    func close(_ id: UUID) {
        if let at = shown.firstIndex(where: { $0.id == id }) { close(from: at) }
    }

    /// Replaces the current presentation stack with `what` (used when switching from one sheet to another, e.g. Pendant -> Settings).
    @discardableResult func replaceAll(
        with what: OutsideThread, closed: (() -> Void)? = nil
    ) -> UUID {
        let gone = shown
        let new = Shown(what: what, closed: closed)
        shown = [new]
        gone.reversed().forEach { $0.closed?() }
        return new.id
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

    fileprivate func close(from level: Int) {
        guard shown.indices.contains(level) else { return }
        let gone = shown[level...]
        shown.removeSubrange(level...)
        gone.reversed().forEach { $0.closed?() }
    }
}

extension View {
    /// The one place anything is presented over the thread: on the root, holding the door and zoom namespace.
    func outsideThreadDoor(_ door: OutsideThreadDoor, zoomNamespace: Namespace.ID) -> some View {
        modifier(DoorLevel(level: 0, zoomNamespace: zoomNamespace))
            .environment(door)
            .environment(\.zoomNamespace, zoomNamespace)
    }
}

/// One level of the door: what is open at `level`, presented as its kind; each presentation carries the next level.
private struct DoorLevel: ViewModifier {
    let level: Int
    let zoomNamespace: Namespace.ID
    @Environment(OutsideThreadDoor.self) private var door

    private var top: OutsideThreadDoor.Shown? { door.shown.indices.contains(level) ? door.shown[level] : nil }

    private var confirmation: OutsideThread.Confirmation? {
        if case .confirm(let c)? = top?.what { c } else { nil }
    }

    private var picked: ((Result<URL, any Error>) -> Void)? {
        if case .filesPicker(let picked)? = top?.what { picked } else { nil }
    }

    private var fullScreen: OutsideThreadDoor.Shown? {
        guard let top, top.what.isFullScreen else { return nil }
        return top
    }

    private var sheet: OutsideThreadDoor.Shown? {
        guard let top, !top.what.isFullScreen else { return nil }
        switch top.what {
        case .confirm, .filesPicker: return nil
        default: return top
        }
    }

    private func isShown(_ shown: Bool) -> Binding<Bool> {
        Binding(get: { shown }, set: { if !$0 { door.close(from: level) } })
    }

    func body(content: Content) -> some View {
        // Taken now: the picker closes its level before it calls back.
        let picked = picked
        return
            content
            .fullScreenCover(item: Binding(get: { fullScreen }, set: { if $0 == nil { door.close(from: level) } })) {
                shown in
                // Apply `.navigationTransition(.zoom)` and `.presentationBackground` directly on the cover root
                // (never inside `AnyView`) so native iOS zoom expand + interactive swipe/drag scale-down work reliably.
                fullScreenPage(shown.what)
                    .modifier(DoorLevel(level: level + 1, zoomNamespace: zoomNamespace))
                    .modifier(CoverZoomPresentation(sourceID: shown.what.zoomSourceID, namespace: zoomNamespace))
            }
            .sheet(item: Binding(get: { sheet }, set: { if $0 == nil { door.close(from: level) } })) { shown in
                // Type-erased: a level holds the next one.
                AnyView(sheetPage(shown.what).modifier(DoorLevel(level: level + 1, zoomNamespace: zoomNamespace)))
            }
            .alert(confirmation?.title ?? "", isPresented: isShown(confirmation != nil), presenting: confirmation) {
                c in
                Button("Cancel", role: .cancel) {}.accessibilityIdentifier("confirm.cancel")
                Button(c.action) { c.act() }.accessibilityIdentifier("confirm.act")
            } message: { c in
                Text(c.message)
            }
            .fileImporter(isPresented: isShown(picked != nil), allowedContentTypes: [.folder]) { result in
                picked?(result)
            }
    }

    @ViewBuilder private func fullScreenPage(_ what: OutsideThread) -> some View {
        switch what {
        case .ask(let presentation): AskFullScreenView(presentation: presentation)
        case .matter(let presentation): MatterFullScreenView(presentation: presentation)
        case .profile(let presentation): ProfileFullScreenView(presentation: presentation)
        default: EmptyView()
        }
    }

    @ViewBuilder private func sheetPage(_ what: OutsideThread) -> some View {
        switch what {
        case .settings(let initial): SettingsScreen(initial: initial)
        case .pendant: PendantView().sheetStack()
        case .pendantPair: PairPendantSheet().sheetStack()
        case .pendantReplace:
            ReplaceSheet {
                door.close(from: level)
                door.open(.pendantPair)
            }
            .sheetStack()
        case .pairOtherOptions(let onPreviewFlow):
            PairOtherOptionsSheet(onPreviewFlow: onPreviewFlow) { door.close(from: level) }
                .presentationDetents([.medium])
                .presentationDragIndicator(.visible)
                .presentationBackground(Palette.sheet)
        case .ask, .matter, .profile, .confirm, .filesPicker: EmptyView()
        #if DEBUG
            case .gallery: CatalogView { door.close(from: level) }
        #endif
        }
    }
}

private struct CoverZoomPresentation: ViewModifier {
    let sourceID: String?
    let namespace: Namespace.ID

    func body(content: Content) -> some View {
        if let sourceID {
            content
                .presentationBackground(.regularMaterial)
                .navigationTransition(.zoom(sourceID: sourceID, in: namespace))
        } else {
            content
                .presentationBackground(Palette.bg)
        }
    }
}
