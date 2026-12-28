import Foundation

/// Pure desktop page-width and two-column layout rules for Mac Settings area and deeper pages.
/// Shared by `Settings/Mac/SettingsPageLayout.swift` and unit tests so width thresholds stay in one place.
public enum SettingsPageLayout {
    /// Maximum content width for single-column desktop pages (Preferences, lists, All settings, deeper pages).
    public static let singleColumnMaxWidth: Double = 560
    /// Maximum content width for two-column desktop pages (SPEC §2).
    public static let twoColumnMaxWidth: Double = 1000
    /// Equal-column horizontal gap in two-column mode (SPEC §2).
    public static let twoColumnGap: Double = 56
    /// Minimum content width for two columns; collapses to one below 700 and re-expands at 724 (24 pt hysteresis).
    public static let twoColumnContentThreshold: Double = 700
    /// Horizontal padding on each side of a Mac Settings page inside its pane (matches Overview's x = 36).
    public static let horizontalInset: Double = 36
    /// Hysteresis band preventing flicker when dragging the window across the one/two-column threshold.
    public static let hysteresis: Double = MacColumnLayout.hysteresis

    public struct Layout: Equatable, Sendable {
        public let columns: Int
        public let maxContentWidth: Double
        public let contentWidth: Double
        public let columnWidth: Double
        public let columnGap: Double
        public let isSingleColumnCollapsed: Bool

        public var isTwoColumns: Bool { columns == 2 }
    }

    /// Resolves page column count and widths for a Mac Settings pane width.
    public static func resolve(
        paneWidth: Double,
        isWidePage: Bool,
        forcesSingleColumnForTypeSize: Bool = false,
        wasSingleColumnCollapsed: Bool = false
    ) -> Layout {
        let safePane = paneWidth.isFinite ? max(0, paneWidth) : 0
        let availableContent = max(0, safePane - 2 * horizontalInset)
        guard isWidePage, !forcesSingleColumnForTypeSize else {
            let content = min(availableContent, singleColumnMaxWidth)
            return Layout(
                columns: 1,
                maxContentWidth: singleColumnMaxWidth,
                contentWidth: content,
                columnWidth: content,
                columnGap: 0,
                isSingleColumnCollapsed: false
            )
        }
        let collapseLimit = twoColumnContentThreshold + (wasSingleColumnCollapsed ? hysteresis : 0)
        let collapsed = availableContent < collapseLimit
        if !collapsed {
            let content = min(availableContent, twoColumnMaxWidth)
            let each = max(0, (content - twoColumnGap) / 2)
            return Layout(
                columns: 2,
                maxContentWidth: twoColumnMaxWidth,
                contentWidth: content,
                columnWidth: each,
                columnGap: twoColumnGap,
                isSingleColumnCollapsed: false
            )
        }
        let content = min(availableContent, singleColumnMaxWidth)
        return Layout(
            columns: 1,
            maxContentWidth: singleColumnMaxWidth,
            contentWidth: content,
            columnWidth: content,
            columnGap: 0,
            isSingleColumnCollapsed: true
        )
    }
}
