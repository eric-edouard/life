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
        .scrollEdgeEffectStyle(.soft, for: .vertical)
        .navigationBarTitleDisplayMode(.inline)
        // A row's swipe actions work here too (Vault's saved logins), from iOS 27.
        .swipeActionsHere()
        .background(Palette.sheet)
    }
}

extension View {
    @ViewBuilder fileprivate func swipeActionsHere() -> some View {
        if #available(iOS 27.0, *) { swipeActionsContainer() } else { self }
    }
}
