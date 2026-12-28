import LifeNavigation
import LifeUI
import SwiftUI

extension EnvironmentValues {
    /// Current Settings pane width supplied by `MacSettingsShell` (Mac-only; never compiled into iOS).
    @Entry var macSettingsPaneWidth: CGFloat = 0
}

extension View {
    /// Desktop Settings page width: leading-aligned in the pane, x = 36 inset (`Metrics.gutter` + 16), capped at
    /// 1000 pt content for two-column pages and 560 pt for single-column pages.
    func settingsPageColumn(wide: Bool) -> some View {
        modifier(MacSettingsPageColumnModifier(isWide: wide))
    }
}

private struct MacSettingsPageColumnModifier: ViewModifier {
    let isWide: Bool
    @Environment(\.macSettingsPaneWidth) private var paneWidth
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @State private var measuredWidth: CGFloat = 0
    @State private var wasSingleColumnCollapsed = false

    /// Extra horizontal inset added on top of `SettingsPageScaffold`'s `Metrics.gutter` (20 + 16 = 36).
    private static var extraHorizontalInset: CGFloat {
        max(0, SettingsPageLayout.horizontalInset - Metrics.gutter)
    }

    private var effectivePaneWidth: Double {
        Double(paneWidth > 0 ? paneWidth : measuredWidth)
    }

    func body(content: Content) -> some View {
        let resolved = SettingsPageLayout.resolve(
            paneWidth: effectivePaneWidth,
            isWidePage: isWide,
            forcesSingleColumnForTypeSize: dynamicTypeSize.isAccessibilitySize,
            wasSingleColumnCollapsed: wasSingleColumnCollapsed
        )
        let maxContent: Double =
            if effectivePaneWidth > 0 {
                resolved.maxContentWidth
            } else {
                isWide ? SettingsPageLayout.twoColumnMaxWidth : SettingsPageLayout.singleColumnMaxWidth
            }
        let outerMaxWidth = maxContent + 2 * SettingsPageLayout.horizontalInset
        content
            .padding(.horizontal, Self.extraHorizontalInset)
            .frame(maxWidth: outerMaxWidth, alignment: .leading)
            .frame(maxWidth: .infinity, alignment: .leading)
            .environment(\.macSettingsPaneWidth, CGFloat(effectivePaneWidth))
            .onGeometryChange(for: CGFloat.self, of: \.size.width) { width in
                if paneWidth <= 0, abs(measuredWidth - width) > 0.5 {
                    measuredWidth = width
                }
            }
            .onChange(of: effectivePaneWidth) { _, next in
                guard next > 0 else { return }
                let updated = SettingsPageLayout.resolve(
                    paneWidth: next,
                    isWidePage: isWide,
                    forcesSingleColumnForTypeSize: dynamicTypeSize.isAccessibilitySize,
                    wasSingleColumnCollapsed: wasSingleColumnCollapsed
                )
                if updated.isSingleColumnCollapsed != wasSingleColumnCollapsed {
                    wasSingleColumnCollapsed = updated.isSingleColumnCollapsed
                }
            }
    }
}

/// Desktop two-column pair: equal columns separated by 56 pt and top-aligned when content width is at least 700 pt
/// (with 24 pt hysteresis), collapsing cleanly to one column below that or at accessibility type sizes.
/// Reading order and keyboard Tab order move down the first column, then the second.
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
    @State private var measuredWidth: CGFloat = 0
    @State private var wasSingleColumnCollapsed = false

    private var effectivePaneWidth: Double {
        if paneWidth > 0 { return Double(paneWidth) }
        // `measuredWidth` is already inside the page's horizontal insets.
        return Double(measuredWidth) + 2 * SettingsPageLayout.horizontalInset
    }

    var body: some View {
        let resolved = SettingsPageLayout.resolve(
            paneWidth: effectivePaneWidth,
            isWidePage: true,
            forcesSingleColumnForTypeSize: dynamicTypeSize.isAccessibilitySize,
            wasSingleColumnCollapsed: wasSingleColumnCollapsed
        )
        Group(subviews: first) { firstViews in
            Group(subviews: second) { secondViews in
                if resolved.isTwoColumns, !firstViews.isEmpty, !secondViews.isEmpty {
                    HStack(alignment: .top, spacing: SettingsPageLayout.twoColumnGap) {
                        VStack(alignment: .leading, spacing: Metrics.Spacing.zero) { firstViews }
                            .frame(maxWidth: .infinity, alignment: .leading)
                        VStack(alignment: .leading, spacing: Metrics.Spacing.zero) { secondViews }
                            .frame(maxWidth: .infinity, alignment: .leading)
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                } else {
                    VStack(alignment: .leading, spacing: Metrics.Spacing.zero) {
                        if !firstViews.isEmpty {
                            VStack(alignment: .leading, spacing: Metrics.Spacing.zero) { firstViews }
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .padding(.bottom, firstGap)
                        }
                        if !secondViews.isEmpty {
                            VStack(alignment: .leading, spacing: Metrics.Spacing.zero) { secondViews }
                                .frame(maxWidth: .infinity, alignment: .leading)
                        }
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
            }
        }
        .onGeometryChange(for: CGFloat.self, of: \.size.width) { width in
            if paneWidth <= 0, abs(measuredWidth - width) > 0.5 {
                measuredWidth = width
            }
        }
        .onChange(of: effectivePaneWidth) { _, next in
            let updated = SettingsPageLayout.resolve(
                paneWidth: next,
                isWidePage: true,
                forcesSingleColumnForTypeSize: dynamicTypeSize.isAccessibilitySize,
                wasSingleColumnCollapsed: wasSingleColumnCollapsed
            )
            if updated.isSingleColumnCollapsed != wasSingleColumnCollapsed {
                wasSingleColumnCollapsed = updated.isSingleColumnCollapsed
            }
        }
    }
}
