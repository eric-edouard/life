import LifeUI
import SwiftUI

/// A page's scroll: the gutter, the reading width, the soft edge.
struct SettingsScroll<Content: View>: View {
    var spacing = Metrics.Spacing.xl
    @ViewBuilder var content: Content

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: spacing) { content }
                .padding(.horizontal, Metrics.gutter)
                .padding(.vertical, Metrics.Spacing.l)
                .readingWidth()
        }
        .fadesUnderBar(Palette.sheet)
        .scrollEdgeEffectStyle(.soft, for: .vertical)
        // A row's swipe actions work here too (Vault's saved logins), from iOS 27.
        .swipeActionsHere()
        .background(Palette.sheet)
    }
}

extension View {
    /// What scrolls up is gone before it reaches the bar's title, in both themes: the system's soft edge alone lets a
    /// dark button stand under the title as a slab.
    func fadesUnderBar(_ background: Color) -> some View { modifier(FadesUnderBar(background: background)) }

    @ViewBuilder fileprivate func swipeActionsHere() -> some View {
        if #available(iOS 27.0, *) { swipeActionsContainer() } else { self }
    }
}

private struct FadesUnderBar: ViewModifier {
    let background: Color
    /// The bar's own height; nil while nothing is under it.
    @State private var bar: CGFloat?

    func body(content: Content) -> some View {
        content
            .onScrollGeometryChange(for: CGFloat?.self) { scroll in
                scroll.contentOffset.y + scroll.contentInsets.top > Metrics.Spacing.s ? scroll.contentInsets.top : nil
            } action: { _, height in
                bar = height
            }
            .overlay {
                Color.clear
                    .overlay(alignment: .top) {
                        if let bar {
                            LinearGradient(
                                stops: [
                                    .init(color: background, location: 0),
                                    .init(color: background, location: bar / (bar + Metrics.Spacing.xl)),
                                    .init(color: background.opacity(0), location: 1),
                                ], startPoint: .top, endPoint: .bottom
                            )
                            .frame(height: bar + Metrics.Spacing.xl)
                        }
                    }
                    .ignoresSafeArea()
                    .allowsHitTesting(false)
            }
    }
}
