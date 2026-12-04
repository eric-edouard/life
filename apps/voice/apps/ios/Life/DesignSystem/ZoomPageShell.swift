import SwiftUI

extension EnvironmentValues {
    /// Shared namespace owned by `RootView` so chat links and `.fullScreenCover` pair for native `.navigationTransition(.zoom)`.
    @Entry var zoomNamespace: Namespace.ID?
}

/// Reusable full-screen page shell for focused views over the thread (Asks, Matters, People):
/// - Uses a native `NavigationStack` + `.toolbar` back chevron so regular iPhones show it top-left and iPhone Duo
///   automatically places it on the right-side vertical system bar reachable with one thumb.
/// - When `sourceID` is provided (zoom transition), uses `.containerBackground(.clear, for: .navigation)` so the
///   `.fullScreenCover`'s native `.presentationBackground(.regularMaterial)` blurs cleanly and interpolates
///   progressively with iOS's interactive zoom-dismiss gesture (and stacks cleanly from Ask -> Matter).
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
            .scrollBounceBehavior(.basedOnSize)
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
    /// Marks this view as a `.matchedTransitionSource` when a zoom namespace is present.
    @ViewBuilder func zoomSource(_ id: String, in namespace: Namespace.ID?) -> some View {
        if let namespace {
            matchedTransitionSource(id: id, in: namespace)
        } else {
            self
        }
    }
}
