import LifeNavigation
import LifeReadState
import LifeWire
import LifeUI
import SwiftUI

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
        .background(Palette.sheet)
    }
}
