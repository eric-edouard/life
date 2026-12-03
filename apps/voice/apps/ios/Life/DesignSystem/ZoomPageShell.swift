import SwiftUI
import UIKit

extension EnvironmentValues {
    /// Shared namespace owned by `RootView` so chat links and `.fullScreenCover` pair for native `.navigationTransition(.zoom)`.
    @Entry var zoomNamespace: Namespace.ID?
}

/// Reusable full-screen page shell for focused views over the thread (Asks, Matters, People):
/// - Uses a native `NavigationStack` + `.toolbar` back chevron so regular iPhones show it top-left and iPhone Duo
///   automatically places it on the right-side vertical system bar reachable with one thumb.
/// - When `sourceID` is provided (opened from chat), renders transparently over `RootView`'s static `ZoomBackdropBlur`
///   while `OutsideThread` attaches native iOS `.navigationTransition(.zoom)` for hero expand + interactive
///   sideways/drag scale-down dismiss.
/// - When `sourceID` is `nil` (e.g. instant launch from a push notification), renders on solid `Palette.bg` with zero
///   chat flash underneath.
struct ZoomPageShell<Content: View, BottomBar: View>: View {
    var sourceID: String?
    var namespace: Namespace.ID?
    var trailingLabel: String?
    @ViewBuilder var bottomBar: () -> BottomBar
    @ViewBuilder var content: () -> Content
    @Environment(\.dismiss) private var dismiss
    @State private var contentSettled = false

    private var usesZoomBlur: Bool { sourceID != nil }

    init(
        sourceID: String? = nil,
        namespace: Namespace.ID? = nil,
        trailingLabel: String? = nil,
        @ViewBuilder bottomBar: @escaping () -> BottomBar = { EmptyView() },
        @ViewBuilder content: @escaping () -> Content
    ) {
        self.sourceID = sourceID
        self.namespace = namespace
        self.trailingLabel = trailingLabel
        self.bottomBar = bottomBar
        self.content = content
    }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
                    if let trailingLabel, !trailingLabel.isEmpty {
                        Text(trailingLabel)
                            .font(.line)
                            .foregroundStyle(Palette.muted)
                    }
                    content()
                        .opacity(usesZoomBlur ? (contentSettled ? 1 : 0) : 1)
                        .animation(Motion.standard.delay(0.06), value: contentSettled)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.horizontal, Metrics.Spacing.l)
                .padding(.top, Metrics.Spacing.s)
                .padding(.bottom, Metrics.Spacing.xl)
            }
            .scrollBounceBehavior(.basedOnSize)
            .scrollContentBackground(.hidden)
            .scrollEdgeEffectStyle(.soft, for: .vertical)
            .scrollDismissesKeyboard(.interactively)
            .safeAreaBar(edge: .bottom, spacing: 0) {
                bottomBar()
            }
            .toolbarBackgroundVisibility(.hidden, for: .navigationBar)
            .toolbar {
                if #available(iOS 27.1, *) {
                    backToolbarItem.axisBehavior(.verticalPreferred)
                } else {
                    backToolbarItem
                }
            }
            .background {
                if usesZoomBlur {
                    ClearZoomModalHost()
                } else {
                    Palette.bg.ignoresSafeArea()
                }
            }
        }
        .onAppear { contentSettled = true }
        .onDisappear { contentSettled = false }
    }

    @ToolbarContentBuilder private var backToolbarItem: some ToolbarContent {
        ToolbarItem(placement: .cancellationAction) {
            Button {
                dismiss()
            } label: {
                Label {
                    Text("Back")
                } icon: {
                    Glyph(.back, size: 17)
                }
                .labelStyle(.iconOnly)
                .foregroundStyle(Palette.fg)
            }
            .accessibilityLabel("Back")
        }
    }
}

/// Clears the UIKit hosting view background and zoom-transition container shadow/fill so ONLY the static global
/// `ZoomBackdropBlur` behind the presentation forms the background (zero opaque screen edge while open or dragging).
private struct ClearZoomModalHost: UIViewRepresentable {
    func makeUIView(context: Context) -> ProbeView { ProbeView() }
    func updateUIView(_ uiView: ProbeView, context: Context) { uiView.clearHostChain() }

    final class ProbeView: UIView {
        override init(frame: CGRect) {
            super.init(frame: frame)
            backgroundColor = .clear
            isOpaque = false
            isUserInteractionEnabled = false
        }

        @available(*, unavailable)
        required init?(coder: NSCoder) { fatalError() }

        override func didMoveToWindow() {
            super.didMoveToWindow()
            clearHostChain()
            DispatchQueue.main.async { [weak self] in self?.clearHostChain() }
        }

        override func layoutSubviews() {
            super.layoutSubviews()
            clearHostChain()
        }

        func clearHostChain() {
            var current = superview
            while let view = current {
                if view is UIWindow { break }
                let typeName = String(describing: type(of: view))
                if typeName.contains("TransitionView") { break }
                view.backgroundColor = .clear
                view.isOpaque = false
                view.layer.shadowOpacity = 0
                current = view.superview
            }
        }
    }
}

/// Global static backdrop blur rendered over the thread while a zoom page is open
/// (fades cleanly in place rather than scaling/moving with the zoomed element).
struct ZoomBackdropBlur: View {
    let isPresented: Bool
    @Environment(\.colorScheme) private var colorScheme

    var body: some View {
        ZStack {
            Rectangle().fill(.ultraThinMaterial)
            Palette.bg.opacity(colorScheme == .dark ? 0.30 : 0.24)
        }
        .ignoresSafeArea()
        .opacity(isPresented ? 1 : 0)
        .allowsHitTesting(false)
        .animation(Motion.standard, value: isPresented)
    }
}
