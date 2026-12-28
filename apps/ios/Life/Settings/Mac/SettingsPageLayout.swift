import LifeNavigation
import LifeUI
import SwiftUI

extension EnvironmentValues {
    /// Current Settings pane width supplied by `MacSettingsShell` (Mac-only; never compiled into iOS).
    @Entry var macSettingsPaneWidth: CGFloat = 0
}

extension View {
    /// Desktop Settings page width: leading-aligned in the pane, x = 36 inset (`Metrics.gutter` + 16), capped at
    /// 1000 pt content for two-column area pages and 560 pt for single-column pages.
    func settingsPageColumn(wide: Bool) -> some View {
        modifier(MacSettingsPageColumnModifier(isWide: wide))
    }
}

private struct MacSettingsPageColumnModifier: ViewModifier {
    let isWide: Bool
    @Environment(\.macSettingsPaneWidth) private var paneWidth
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize

    /// Extra horizontal inset added on top of `SettingsPageScaffold`'s `Metrics.gutter` (20 + 16 = 36).
    private static var extraHorizontalInset: CGFloat {
        max(0, SettingsPageLayout.horizontalInset - Metrics.gutter)
    }

    func body(content: Content) -> some View {
        let resolved = SettingsPageLayout.resolve(
            paneWidth: Double(paneWidth),
            isWidePage: isWide,
            forcesSingleColumnForTypeSize: dynamicTypeSize.isAccessibilitySize
        )
        let outerMaxWidth = resolved.maxContentWidth + 2 * SettingsPageLayout.horizontalInset
        content
            .padding(.horizontal, Self.extraHorizontalInset)
            .frame(maxWidth: outerMaxWidth, alignment: .leading)
            .frame(maxWidth: .infinity, alignment: .leading)
    }
}

/// Desktop two-column pair: equal columns separated by 56 pt and top-aligned when content width is at least 700 pt
/// and both sides have content; otherwise collapses to one column capped at 560 pt. Uses `AnyLayout` so switching
/// between one and two columns (e.g. when a picture loads) preserves view identity and local state.
func settingsColumns<First: View, Second: View>(
    firstGap: CGFloat = Metrics.Spacing.l,
    @ViewBuilder first: () -> First,
    @ViewBuilder second: () -> Second
) -> some View {
    MacSettingsColumns(firstGap: firstGap, first: first(), second: second())
}

private struct MacSettingsColumns<First: View, Second: View>: View {
    let firstGap: CGFloat
    let first: First
    let second: Second

    @Environment(\.macSettingsPaneWidth) private var paneWidth
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize

    var body: some View {
        let resolved = SettingsPageLayout.resolve(
            paneWidth: Double(paneWidth),
            isWidePage: true,
            forcesSingleColumnForTypeSize: dynamicTypeSize.isAccessibilitySize
        )
        Group(subviews: first) { firstViews in
            Group(subviews: second) { secondViews in
                let isTwo = resolved.isTwoColumns && !firstViews.isEmpty && !secondViews.isEmpty
                let layout =
                    isTwo
                    ? AnyLayout(HStackLayout(alignment: .top, spacing: SettingsPageLayout.twoColumnGap))
                    : AnyLayout(VStackLayout(alignment: .leading, spacing: Metrics.Spacing.zero))
                layout {
                    if !firstViews.isEmpty {
                        VStack(alignment: .leading, spacing: Metrics.Spacing.zero) { firstViews }
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .padding(.bottom, isTwo ? Metrics.Spacing.zero : firstGap)
                    }
                    if !secondViews.isEmpty {
                        VStack(alignment: .leading, spacing: Metrics.Spacing.zero) { secondViews }
                            .frame(maxWidth: .infinity, alignment: .leading)
                    }
                }
                .frame(
                    maxWidth: isTwo ? SettingsPageLayout.twoColumnMaxWidth : SettingsPageLayout.singleColumnMaxWidth,
                    alignment: .leading
                )
            }
        }
    }
}
