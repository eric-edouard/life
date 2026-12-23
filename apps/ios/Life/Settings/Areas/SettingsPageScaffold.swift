import LifeUI
import SwiftUI

/// A Settings page: its title and question at the top of one scroll, "Ask for any change" floating under it. The bar
/// names the page only once its big title has scrolled away.
struct SettingsPageScaffold<Content: View>: View {
    let title: String
    var titleFont = TypeStep.settingsTitle
    var question: String?
    /// The bar's own words, kept there whatever is scrolled (the first screen's "Settings").
    var bar: String?
    /// What the pill asks about; nil draws none.
    var ask: SettingsAsk?
    @ViewBuilder let content: Content

    @State private var isTitleAway = false

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: Metrics.Spacing.zero) {
                VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                    Text(title).font(titleFont).foregroundStyle(Palette.fg)
                        .fixedSize(horizontal: false, vertical: true).accessibilityAddTraits(.isHeader)
                    if let question {
                        Text(question).font(.titleLight).foregroundStyle(Palette.muted)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }
                .padding(.bottom, Metrics.Spacing.l)
                content
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal, Metrics.gutter)
            .padding(.bottom, Metrics.Spacing.xl)
            .readingWidth()
        }
        .onScrollGeometryChange(for: Bool.self) { scroll in
            scroll.contentOffset.y + scroll.contentInsets.top > Metrics.tapTarget
        } action: { _, isAway in
            isTitleAway = isAway
        }
        .scrollEdgeEffectStyle(.soft, for: .vertical)
        .background(Palette.bg)
        .navigationTitle(bar ?? title)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .principal) {
                Text(bar ?? title).font(.rowTitle).foregroundStyle(Palette.fg)
                    .opacity(bar != nil || isTitleAway ? 1 : 0)
                    .motion(Motion.standard, value: isTitleAway)
                    .accessibilityHidden(bar == nil && !isTitleAway)
            }
        }
        .safeAreaBar(edge: .bottom, spacing: Metrics.Spacing.zero) {
            if let ask { AskForChangePill(ask: ask) }
        }
    }
}
