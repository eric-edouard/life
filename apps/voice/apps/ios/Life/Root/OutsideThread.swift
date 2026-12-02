import LifeConnector
import SwiftUI
import UniformTypeIdentifiers

// The thread is continuous (docs/design/philosophy.md, "The thread"): nothing draws over it but this file's cases.
// Everything outside the thread is opened through `OutsideThreadDoor` and presented here, by `outsideThreadDoor()` on
// the root; `scripts/thread-covers.test.ts` fails on a sheet, cover, alert, dialog, popover or inspector anywhere else
// under `Life/`. Adding something outside the thread means adding a case here, with the owner's yes. Pairing,
// settings, a profile and Life out of reach are turns, never here; the share sheet (`ShareLink`) and the Camera are
// iOS's own.

/// What may open over the thread: the closed list.
enum OutsideThread {
    /// The Pendant's sheet, from the top control.
    case pendant
    /// Over the Pendant: pairing a pendant, and replacing it (which then pairs).
    case pendantPair, pendantReplace
    /// "Are you sure?" before an act that can't be taken back.
    case confirm(Confirmation)
    /// iOS's Files picker, for a folder.
    case filesPicker(picked: (Result<URL, any Error>) -> Void)
    /// In-app QR scanner for pairing with Life on Mac during onboarding.
    case qrScanner(scanned: (URL) -> Void)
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

    /// Opens `what` over whatever is open; its id closes it.
    @discardableResult func open(_ what: OutsideThread, closed: (() -> Void)? = nil) -> UUID {
        let new = Shown(what: what, closed: closed)
        shown.append(new)
        return new.id
    }

    /// Closes `id` and everything over it.
    func close(_ id: UUID) {
        if let at = shown.firstIndex(where: { $0.id == id }) { close(from: at) }
    }

    /// Closes everything: back to the thread alone.
    func closeAll() { close(from: 0) }

    fileprivate func close(from level: Int) {
        guard shown.indices.contains(level) else { return }
        let gone = shown[level...]
        shown.removeSubrange(level...)
        gone.reversed().forEach { $0.closed?() }
    }
}

extension View {
    /// The one place anything is presented over the thread: on the root, holding the door.
    func outsideThreadDoor(_ door: OutsideThreadDoor) -> some View {
        modifier(DoorLevel(level: 0)).environment(door)
    }
}

/// One level of the door: what is open at `level`, presented as its kind; each sheet carries the next level.
private struct DoorLevel: ViewModifier {
    let level: Int
    @Environment(OutsideThreadDoor.self) private var door

    private var top: OutsideThreadDoor.Shown? { door.shown.indices.contains(level) ? door.shown[level] : nil }

    private var confirmation: OutsideThread.Confirmation? {
        if case .confirm(let c)? = top?.what { c } else { nil }
    }

    private var picked: ((Result<URL, any Error>) -> Void)? {
        if case .filesPicker(let picked)? = top?.what { picked } else { nil }
    }

    private var qrScanner: ((URL) -> Void)? {
        if case .qrScanner(let scanned)? = top?.what { scanned } else { nil }
    }

    private var sheet: OutsideThreadDoor.Shown? {
        switch top?.what {
        case .confirm?, .filesPicker?, .qrScanner?, nil: nil
        default: top
        }
    }

    private func isShown(_ shown: Bool) -> Binding<Bool> {
        Binding(get: { shown }, set: { if !$0 { door.close(from: level) } })
    }

    func body(content: Content) -> some View {
        // Taken now: the picker closes its level before it calls back.
        let picked = picked
        let qrScanned = qrScanner
        return
            content
            .sheet(item: Binding(get: { sheet }, set: { if $0 == nil { door.close(from: level) } })) { shown in
                // Type-erased: a level holds the next one.
                AnyView(page(shown.what).modifier(DoorLevel(level: level + 1)))
            }
            .fullScreenCover(isPresented: isShown(qrScanned != nil)) {
                QRScannerView(
                    onScanned: { url in qrScanned?(url) },
                    onClose: { door.close(from: level) }
                )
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

    @ViewBuilder private func page(_ what: OutsideThread) -> some View {
        switch what {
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
        case .confirm, .filesPicker, .qrScanner: EmptyView()
        #if DEBUG
            case .gallery: CatalogView { door.close(from: level) }
        #endif
        }
    }
}
