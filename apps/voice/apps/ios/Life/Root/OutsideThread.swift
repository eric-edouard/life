import LifeConnector
import SwiftUI
import UIKit
import UniformTypeIdentifiers

// Everything presented over the chat thread goes through `OutsideThreadDoor` and is presented here alone:
// - Contextual thread overlays (`.ask`, `.matter`, `.profile`) live inside `ZoomOverlayHost` (`definesPresentationContext`
//   + `.overCurrentContext` + UIKit's `UIViewController.Transition.zoom(options:)` with `dimmingVisualEffect` progressive
//   backdrop blur), keeping `RootView`'s single persistent `AskField` visible and floating at the bottom.
// - Modal sheets and system dialogs (`.settings`, `.pendant`, `.confirm`, `.filesPicker`, etc.) present over the root
//   window and cover `AskField`.
// `scripts/thread-covers.test.ts` enforces that no other file under `Life/` calls `.sheet`, `.fullScreenCover`,
// `.alert`, `.popover`, `.confirmationDialog`, `.inspector`, or file pickers.

/// What may open over the thread: contextual zoom overlays (Ask, Matter, Profile — beneath the persistent `AskField`),
/// modal sheets (Settings, Pendant, Pairing options — over `AskField`), confirmations, and iOS system pickers.
enum OutsideThread {
    /// Native Settings sheet (root or pushed to Connection / Diagnostics / Backup / Pair).
    case settings(SettingsDestination?)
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

    /// Contextual thread overlays present inside `ZoomOverlayHost` beneath the persistent `AskField`.
    var isOverlay: Bool {
        switch self {
        case .ask, .matter, .profile: true
        default: false
        }
    }

    /// The UIKit zoom source anchor id, if opened from a link/card on screen.
    var zoomSourceID: String? {
        switch self {
        case .ask(let p): p.sourceID
        case .matter(let p): p.sourceID
        case .profile(let p): p.sourceID
        default: nil
        }
    }
}

/// What is open over the thread, split into contextual overlays (`.ask`, `.matter`, `.profile`) and root-level modals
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

    /// Contextual zoom overlays currently open beneath the persistent `AskField` (oldest -> newest).
    var overlays: [Shown] { shown.filter { $0.what.isOverlay } }

    /// Root-level modal sheets/alerts currently open over `AskField`.
    var modals: [Shown] { shown.filter { !$0.what.isOverlay } }

    /// The topmost contextual overlay (Ask, Matter, or Profile), used to scope `RootView`'s persistent `AskField`.
    var topOverlay: OutsideThread? { overlays.last?.what }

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

    /// Closes `id` and any same-kind items stacked above it.
    func close(_ id: UUID) {
        guard let idx = shown.firstIndex(where: { $0.id == id }) else { return }
        let isOverlay = shown[idx].what.isOverlay
        let toRemove = shown[idx...].filter { $0.what.isOverlay == isOverlay }
        let removeIDs = Set(toRemove.map(\.id))
        shown.removeAll { removeIDs.contains($0.id) }
        toRemove.reversed().forEach { $0.closed?() }
    }

    /// Closes all contextual overlays (Ask / Matter / Profile), returning cleanly to the main chat thread.
    func closeOverlays(animated: Bool = true) {
        let gone = overlays
        guard !gone.isEmpty else { return }
        let removeIDs = Set(gone.map(\.id))
        if animated {
            shown.removeAll { removeIDs.contains($0.id) }
        } else {
            var transaction = Transaction()
            transaction.disablesAnimations = true
            withTransaction(transaction) { shown.removeAll { removeIDs.contains($0.id) } }
        }
        gone.reversed().forEach { $0.closed?() }
    }

    /// Replaces the current modal stack with `what` (used when switching from one sheet to another, e.g. Pendant -> Settings).
    @discardableResult func replaceAll(
        with what: OutsideThread, closed: (() -> Void)? = nil
    ) -> UUID {
        let gone = modals
        let removeIDs = Set(gone.map(\.id))
        shown.removeAll { removeIDs.contains($0.id) }
        let new = Shown(what: what, animated: true, closed: closed)
        shown.append(new)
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

/// Hosts the main chat thread inside a `definesPresentationContext` UIKit container so `.ask`, `.matter`, and
/// `.profile` overlays present via `.overCurrentContext` + native `UIViewController.Transition.zoom(options:)` with
/// `dimmingVisualEffect` (gesture-interpolated backdrop blur), strictly underneath `RootView`'s persistent `AskField`.
struct ZoomOverlayHost<RootContent: View>: UIViewControllerRepresentable {
    let door: OutsideThreadDoor
    let zoomSources: ZoomSourceRegistry
    let root: () -> RootContent

    @Environment(LifeStore.self) private var life
    @Environment(CaptureStore.self) private var capture
    @Environment(SyncStore.self) private var sync
    @Environment(OnboardingStore.self) private var onboarding
    @Environment(PlaybackStore.self) private var playback
    @Environment(AppleHealthReader.self) private var appleHealth
    @Environment(PictureCache.self) private var pictures
    @Environment(\.library) private var library
    @Environment(\.designCatalog) private var designCatalog
    @Environment(\.sendFlight) private var sendFlight
    @Environment(\.windowSizeClass) private var windowSizeClass
    @Environment(\.openURL) private var openURL
    @AppStorage(Appearance.key) private var appearance = Appearance.auto

    func makeUIViewController(context: Context) -> ContainerController<RootContent> {
        let controller = ContainerController(rootView: root())
        controller.door = door
        controller.zoomSources = zoomSources
        return controller
    }

    func updateUIViewController(_ uiViewController: ContainerController<RootContent>, context: Context) {
        uiViewController.door = door
        uiViewController.zoomSources = zoomSources
        uiViewController.updateRoot(root())
        uiViewController.buildOverlay = {
            [
                life, capture, sync, onboarding, playback, appleHealth, pictures, library,
                designCatalog, sendFlight, windowSizeClass, openURL, appearance, door, zoomSources,
            ] what in
            AnyView(
                overlayView(what)
                    .environment(life)
                    .environment(capture)
                    .environment(sync)
                    .environment(onboarding)
                    .environment(playback)
                    .environment(appleHealth)
                    .environment(pictures)
                    .environment(\.library, library)
                    .environment(door)
                    .environment(\.zoomSources, zoomSources)
                    .environment(\.designCatalog, designCatalog)
                    .environment(\.sendFlight, sendFlight)
                    .environment(\.windowSizeClass, windowSizeClass)
                    .environment(\.openURL, openURL)
                    .preferredColorScheme(appearance.scheme)
                    .font(.body15)
                    .tint(Palette.fg)
            )
        }
        uiViewController.sync(overlays: door.overlays)
    }

    @ViewBuilder private func overlayView(_ what: OutsideThread) -> some View {
        switch what {
        case .ask(let presentation): AskFullScreenView(presentation: presentation)
        case .matter(let presentation): MatterFullScreenView(presentation: presentation)
        case .profile(let presentation): ProfileFullScreenView(presentation: presentation)
        default: EmptyView()
        }
    }

    final class ContainerController<Content: View>: UIViewController {
        weak var door: OutsideThreadDoor?
        weak var zoomSources: ZoomSourceRegistry?
        var buildOverlay: ((OutsideThread) -> AnyView)?

        private let rootHost: UIHostingController<Content>
        private var stack: [(id: UUID, vc: OverlayHostingController)] = []
        private var desired: [OutsideThreadDoor.Shown] = []
        private var isTransitioning = false

        init(rootView: Content) {
            rootHost = UIHostingController(rootView: rootView)
            super.init(nibName: nil, bundle: nil)
            definesPresentationContext = true
        }

        @available(*, unavailable)
        required init?(coder: NSCoder) { fatalError() }

        override func viewDidLoad() {
            super.viewDidLoad()
            view.backgroundColor = .clear
            rootHost.view.backgroundColor = .clear
            addChild(rootHost)
            rootHost.view.translatesAutoresizingMaskIntoConstraints = false
            view.addSubview(rootHost.view)
            NSLayoutConstraint.activate([
                rootHost.view.topAnchor.constraint(equalTo: view.topAnchor),
                rootHost.view.bottomAnchor.constraint(equalTo: view.bottomAnchor),
                rootHost.view.leadingAnchor.constraint(equalTo: view.leadingAnchor),
                rootHost.view.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            ])
            rootHost.didMove(toParent: self)
        }

        override func viewSafeAreaInsetsDidChange() {
            super.viewSafeAreaInsetsDidChange()
            propagateSafeAreaToOverlays()
        }

        func updateRoot(_ rootView: Content) {
            rootHost.rootView = rootView
        }

        func sync(overlays: [OutsideThreadDoor.Shown]) {
            desired = overlays
            stepSync()
        }

        /// Ensures every `.overCurrentContext` overlay receives the same bottom safe area as `ContainerController`
        /// (including `RootView`'s persistent `AskField` bar and keyboard) without ever double-counting if UIKit
        /// already propagated it into the presented view.
        private func propagateSafeAreaToOverlays() {
            let targetBottom = view.safeAreaInsets.bottom
            for entry in stack {
                let currentBase = entry.vc.view.safeAreaInsets.bottom - entry.vc.additionalSafeAreaInsets.bottom
                let needed = max(0, targetBottom - currentBase)
                if abs(entry.vc.additionalSafeAreaInsets.bottom - needed) > 0.5 {
                    entry.vc.additionalSafeAreaInsets.bottom = needed
                }
            }
        }

        private func stepSync() {
            guard !isTransitioning else { return }

            // Find first mismatch between presented UIKit stack and desired `door.overlays`.
            var common = 0
            while common < stack.count, common < desired.count, stack[common].id == desired[common].id {
                common += 1
            }

            // Dismiss any removed tail starting at `common`.
            if common < stack.count {
                let targetVC = stack[common].vc
                let removed = Array(stack[common...])
                for entry in removed { entry.vc.isProgrammaticDismiss = true }
                stack.removeSubrange(common...)
                let presenter: UIViewController = common == 0 ? self : stack[common - 1].vc
                guard targetVC.presentingViewController != nil else {
                    stepSync()
                    return
                }
                isTransitioning = true
                presenter.dismiss(animated: true) { [weak self] in
                    self?.isTransitioning = false
                    self?.stepSync()
                }
                return
            }

            // Present the next missing overlay at `common`.
            if common < desired.count {
                let item = desired[common]
                guard let buildOverlay else { return }
                let presenter: UIViewController = common == 0 ? self : stack[common - 1].vc
                guard presenter.presentedViewController == nil else { return }

                let vc = OverlayHostingController(rootView: buildOverlay(item.what))
                let hasZoomSource = item.what.zoomSourceID != nil
                vc.view.backgroundColor = hasZoomSource ? .clear : UIColor(Palette.bg)
                vc.modalPresentationStyle = .overCurrentContext
                vc.definesPresentationContext = true

                if let sourceID = item.what.zoomSourceID {
                    let options = UIViewController.Transition.ZoomOptions()
                    options.dimmingVisualEffect = UIBlurEffect(style: .systemUltraThinMaterial)
                    options.dimmingColor = UIColor { trait in
                        trait.userInterfaceStyle == .dark
                            ? UIColor.black.withAlphaComponent(0.26)
                            : UIColor.white.withAlphaComponent(0.20)
                    }
                    vc.preferredTransition = .zoom(options: options) { [weak zoomSources] _ in
                        zoomSources?.view(for: sourceID)
                    }
                }

                let itemID = item.id
                vc.onInteractiveDismiss = { [weak self] in
                    guard let self else { return }
                    if let idx = self.stack.firstIndex(where: { $0.id == itemID }) {
                        self.stack.removeSubrange(idx...)
                    }
                    self.door?.close(itemID)
                }

                stack.append((id: itemID, vc: vc))
                isTransitioning = true
                presenter.present(vc, animated: item.animated) { [weak self] in
                    self?.isTransitioning = false
                    self?.propagateSafeAreaToOverlays()
                    self?.stepSync()
                }
            }
        }
    }

    final class OverlayHostingController: UIHostingController<AnyView> {
        var isProgrammaticDismiss = false
        var onInteractiveDismiss: (() -> Void)?

        override func viewDidDisappear(_ animated: Bool) {
            super.viewDidDisappear(animated)
            if isBeingDismissed && !isProgrammaticDismiss {
                onInteractiveDismiss?()
            }
        }
    }
}

/// One level of root-level modal presentation (sheets, confirmations, system pickers — covering `AskField`).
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

    private var picked: ((Result<URL, any Error>) -> Void)? {
        if case .filesPicker(let picked)? = top?.what { picked } else { nil }
    }

    private var sheet: OutsideThreadDoor.Shown? {
        guard let top else { return nil }
        switch top.what {
        case .confirm, .filesPicker: return nil
        default: return top
        }
    }

    private func isShown(_ shown: Bool) -> Binding<Bool> {
        Binding(get: { shown }, set: { if !$0 { door.closeModal(from: level) } })
    }

    func body(content: Content) -> some View {
        let picked = picked
        return
            content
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
            .fileImporter(isPresented: isShown(picked != nil), allowedContentTypes: [.folder]) { result in
                picked?(result)
            }
    }

    @ViewBuilder private func sheetPage(_ what: OutsideThread) -> some View {
        switch what {
        case .settings(let initial): SettingsScreen(initial: initial)
        case .pendant: PendantView().sheetStack()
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
        case .ask, .matter, .profile, .confirm, .filesPicker: EmptyView()
        #if DEBUG
            case .gallery: CatalogView { door.closeModal(from: level) }
        #endif
        }
    }
}
