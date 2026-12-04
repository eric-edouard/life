import SwiftUI
import UIKit

/// Weak registry mapping `sourceID` strings to live `UIView` anchors on screen for UIKit's native
/// `UIViewController.Transition.zoom(options:)` (`dimmingVisualEffect` progressive backdrop blur).
@MainActor final class ZoomSourceRegistry {
    private final class WeakBox {
        weak var view: UIView?
        init(_ view: UIView) { self.view = view }
    }

    private var boxes: [String: WeakBox] = [:]

    func register(_ view: UIView, for id: String) {
        boxes[id] = WeakBox(view)
    }

    func unregister(_ view: UIView, for id: String) {
        if boxes[id]?.view === view { boxes.removeValue(forKey: id) }
    }

    func view(for id: String) -> UIView? {
        guard let view = boxes[id]?.view, view.window != nil else { return nil }
        return view
    }
}

extension EnvironmentValues {
    /// Shared UIKit zoom-source registry owned by `RootView` so chat links, matter breadcrumbs, and faces pair with
    /// UIKit's `UIViewController.Transition.zoom(options:)` (`dimmingVisualEffect` blur).
    @Entry var zoomSources: ZoomSourceRegistry?
}

/// Reusable full-screen page shell for focused views over the thread (Asks, Matters, People):
/// - Uses a native `NavigationStack` + `.toolbar` back chevron so regular iPhones show it top-left and iPhone Duo
///   automatically places it on the right-side vertical system bar reachable with one thumb.
/// - When `sourceID` is provided (zoom transition), renders transparently (`.containerBackground(.clear, for: .navigation)`)
///   over UIKit's gesture-interpolated `UIZoomTransitionOptions.dimmingVisualEffect` backdrop blur while `RootView`'s
///   single persistent `AskField` remains floating at the bottom.
/// - When `sourceID` is `nil` (e.g. instant launch from a push notification), uses solid `Palette.bg` with zero
///   chat flash underneath.
struct ZoomPageShell<Content: View, BottomBar: View>: View {
    var sourceID: String?
    var trailingLabel: String?
    @ViewBuilder var bottomBar: () -> BottomBar
    @ViewBuilder var content: () -> Content
    @Environment(\.dismiss) private var dismiss

    private var usesNativeBlur: Bool { sourceID != nil }

    init(
        sourceID: String? = nil,
        trailingLabel: String? = nil,
        @ViewBuilder bottomBar: @escaping () -> BottomBar = { EmptyView() },
        @ViewBuilder content: @escaping () -> Content
    ) {
        self.sourceID = sourceID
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
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.horizontal, Metrics.Spacing.l)
                .padding(.top, Metrics.Spacing.s)
                .padding(.bottom, Metrics.Spacing.xl)
            }
            .scrollBounceBehavior(.always, axes: .vertical)
            .scrollContentBackground(.hidden)
            .scrollEdgeEffectStyle(.soft, for: .vertical)
            .scrollDismissesKeyboard(.interactively)
            .containerBackground(
                usesNativeBlur ? AnyShapeStyle(.clear) : AnyShapeStyle(Palette.bg),
                for: .navigation
            )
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
        }
    }

    @ToolbarContentBuilder private var backToolbarItem: some ToolbarContent {
        ToolbarItem(placement: .topBarLeading) {
            Button {
                dismiss()
            } label: {
                Glyph(.back, size: 17)
                    .foregroundStyle(Palette.fg)
                    .frame(width: Metrics.tapTarget, height: Metrics.tapTarget)
            }
            .accessibilityLabel("Back")
        }
    }
}

extension View {
    /// Registers this view's frame as a UIKit zoom-transition source view for `sourceID`.
    func zoomSource(_ id: String) -> some View {
        modifier(ZoomSourceModifier(id: id))
    }
}

private struct ZoomSourceModifier: ViewModifier {
    let id: String
    @Environment(\.zoomSources) private var registry

    func body(content: Content) -> some View {
        if let registry {
            content.background {
                ZoomSourceAnchor(id: id, registry: registry)
            }
        } else {
            content
        }
    }
}

private struct ZoomSourceAnchor: UIViewRepresentable {
    let id: String
    let registry: ZoomSourceRegistry

    func makeUIView(context: Context) -> AnchorView {
        let view = AnchorView()
        view.backgroundColor = .clear
        view.isUserInteractionEnabled = false
        view.registry = registry
        view.sourceID = id
        registry.register(view, for: id)
        return view
    }

    func updateUIView(_ uiView: AnchorView, context: Context) {
        if uiView.sourceID != id {
            if let old = uiView.sourceID { registry.unregister(uiView, for: old) }
            uiView.sourceID = id
        }
        uiView.registry = registry
        registry.register(uiView, for: id)
    }

    static func dismantleUIView(_ uiView: AnchorView, coordinator: ()) {
        if let id = uiView.sourceID { uiView.registry?.unregister(uiView, for: id) }
    }

    final class AnchorView: UIView {
        weak var registry: ZoomSourceRegistry?
        var sourceID: String?
    }
}
