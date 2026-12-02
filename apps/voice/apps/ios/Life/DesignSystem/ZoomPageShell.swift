import SwiftUI
import UIKit

/// Reusable zoom-transition page shell for full-focus pages over the thread (e.g. People's Page):
/// - Native iOS `.navigationTransition(.zoom)` hero expand + interactive drag-from-anywhere scale-down & drop-back
/// - Truly transparent full-screen cover (`.presentationBackground(.clear)`) so ONLY the static global backdrop blur
///   behind the presentation forms the background (zero opaque screen edge while open or dragging back)
/// - Body content fades softly in as the hero settles
/// - Full vertical scroll when content overflows
/// - Retains a live bottom bar (such as `AskField`) anchored via `.safeAreaBar(edge: .bottom)`
struct ZoomPageShell<Content: View, BottomBar: View>: View {
    let sourceID: String
    let namespace: Namespace.ID
    @ViewBuilder var bottomBar: () -> BottomBar
    @ViewBuilder var content: () -> Content
    @Environment(\.dismiss) private var dismiss
    @State private var contentSettled = false

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
                content()
                    .opacity(contentSettled ? 1 : 0)
                    .animation(Motion.standard.delay(0.10), value: contentSettled)
            }
            .padding(.horizontal, Metrics.Spacing.l)
            .padding(.top, Metrics.Spacing.s)
            .padding(.bottom, Metrics.Spacing.xl)
        }
        .scrollContentBackground(.hidden)
        .scrollEdgeEffectStyle(.soft, for: .vertical)
        .scrollDismissesKeyboard(.interactively)
        .safeAreaBar(edge: .top, spacing: 0) {
            HStack {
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
                Spacer(minLength: 0)
            }
            .padding(.horizontal, Metrics.Spacing.l)
            .padding(.vertical, Metrics.Spacing.xs)
        }
        .safeAreaBar(edge: .bottom, spacing: 0) {
            bottomBar()
        }
        .background(ClearZoomModalHost())
        .onAppear { contentSettled = true }
        .onDisappear { contentSettled = false }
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
