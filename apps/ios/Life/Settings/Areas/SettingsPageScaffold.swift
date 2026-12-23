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

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: Metrics.Spacing.zero) {
                SettingsPageHeader(title: title, titleFont: titleFont, question: question)
                    .padding(.bottom, Metrics.Spacing.l)
                content
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal, Metrics.gutter)
            .padding(.bottom, Metrics.Spacing.xl)
            .readingWidth()
        }
        .settingsPageChrome(title: title, bar: bar, ask: ask)
    }
}

/// A page's title and the question under it.
struct SettingsPageHeader: View {
    let title: String
    var titleFont = TypeStep.settingsTitle
    var question: String?

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
            Text(title).font(titleFont).foregroundStyle(Palette.fg)
                .fixedSize(horizontal: false, vertical: true).accessibilityAddTraits(.isHeader)
            if let question {
                Text(question).font(.titleLight).foregroundStyle(Palette.muted)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

extension View {
    /// What every Settings page's scroll shares: the soft edges, the bar that names the page once its title has scrolled
    /// away, and "Ask for any change" under it. The field is a bar of the scroll, so its real height, whatever the text
    /// size, is room the last line scrolls clear of.
    func settingsPageChrome(
        title: String, bar: String? = nil, ask: SettingsAsk?, askColumn: AskColumn? = nil, titleStays: Bool = false
    ) -> some View {
        modifier(
            SettingsPageChrome(title: title, bar: bar, ask: ask, askColumn: askColumn, titleStays: titleStays))
    }
}

private struct SettingsPageChrome: ViewModifier {
    let title: String
    let bar: String?
    let ask: SettingsAsk?
    let askColumn: AskColumn?
    /// The big title never scrolls away (beside a picture page's choices), so the bar never repeats it.
    let titleStays: Bool
    @State private var isTitleAway = false

    private var isNamedInBar: Bool { bar != nil || (isTitleAway && !titleStays) }

    func body(content: Content) -> some View {
        content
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
                        .opacity(isNamedInBar ? 1 : 0)
                        .motion(Motion.standard, value: isNamedInBar)
                        .accessibilityHidden(!isNamedInBar)
                }
            }
            .safeAreaBar(edge: .bottom, spacing: Metrics.Spacing.zero) {
                if let ask { AskForChangePill(ask: ask, column: askColumn) }
            }
    }
}
