import SwiftUI
import UIKit

extension EnvironmentValues {
    /// Shared namespace owned by `RootView` so chat links and `ZoomPageShell` pair for native `.navigationTransition(.zoom)`.
    @Entry var zoomNamespace: Namespace.ID?
}

/// Reusable full-screen page shell for focused views over the thread (Asks, Matters, People):
/// - When `sourceID` and `namespace` are provided (opened from chat), applies native iOS `.navigationTransition(.zoom)`
///   hero expand + interactive sideways/drag scale-down dismiss over `RootView`'s global static `ZoomBackdropBlur`.
/// - When `sourceID` is `nil` (e.g. instant launch from a push notification), renders on solid `Palette.bg` with zero
///   chat flash underneath.
/// - Body content fades softly in as the zoom hero settles; supports full vertical scroll and a floating bottom bar.
struct ZoomPageShell<Content: View, BottomBar: View>: View {
    var sourceID: String?
    var namespace: Namespace.ID?
    var title: String?
    @ViewBuilder var bottomBar: () -> BottomBar
    @ViewBuilder var content: () -> Content
    @Environment(\.dismiss) private var dismiss
    @State private var contentSettled = false

    private var usesZoomBlur: Bool { sourceID != nil && namespace != nil }

    init(
        sourceID: String? = nil,
        namespace: Namespace.ID? = nil,
        title: String? = nil,
        @ViewBuilder bottomBar: @escaping () -> BottomBar = { EmptyView() },
        @ViewBuilder content: @escaping () -> Content
    ) {
        self.sourceID = sourceID
        self.namespace = namespace
        self.title = title
        self.bottomBar = bottomBar
        self.content = content
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
                content()
                    .opacity(usesZoomBlur ? (contentSettled ? 1 : 0) : 1)
                    .animation(Motion.standard.delay(0.08), value: contentSettled)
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
        .safeAreaBar(edge: .top, spacing: 0) {
            HStack(spacing: Metrics.Spacing.m) {
                Button {
                    dismiss()
                } label: {
                    Glyph(.close, size: 15)
                        .foregroundStyle(Palette.fg)
                        .frame(width: Metrics.tapTarget, height: Metrics.tapTarget)
                }
                .buttonStyle(.glass)
                .buttonBorderShape(.circle)
                .accessibilityLabel("Close")
                if let title, !title.isEmpty {
                    Text(title)
                        .font(.bodyStrong)
                        .foregroundStyle(Palette.muted)
                        .lineLimit(1)
                }
                Spacer(minLength: 0)
            }
            .padding(.horizontal, Metrics.Spacing.l)
            .padding(.vertical, Metrics.Spacing.xs)
        }
        .safeAreaBar(edge: .bottom, spacing: 0) {
            bottomBar()
        }
        .background {
            if usesZoomBlur {
                ClearZoomModalHost()
            } else {
                Palette.bg.ignoresSafeArea()
            }
        }
        .modifier(ZoomTransitionModifier(sourceID: sourceID, namespace: namespace))
        .onAppear { contentSettled = true }
        .onDisappear { contentSettled = false }
    }
}

private struct ZoomTransitionModifier: ViewModifier {
    let sourceID: String?
    let namespace: Namespace.ID?

    func body(content: Content) -> some View {
        if let sourceID, let namespace {
            content
                .presentationBackground(.clear)
                .navigationTransition(.zoom(sourceID: sourceID, in: namespace))
        } else {
            content
                .presentationBackground(Palette.bg)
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
