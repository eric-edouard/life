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
    /// Minimum content width for two columns (SPEC §2).
    public static let twoColumnContentThreshold: Double = 700
    /// Horizontal padding on each side of a Mac Settings page inside its pane (matches Overview's x = 36).
    public static let horizontalInset: Double = 36

    /// The narrowest a tile of an area page's named place may be drawn before fewer stand across.
    public static let minimumTileWidth: Double = 170

    /// How many tiles stand across in a named place drawn on its area's page: three for a group of three, else four,
    /// two on a page of one column, one at accessibility type sizes.
    public static func tilesAcross(
        count: Int, paneWidth: Double, spacing: Double, isAccessibilitySize: Bool
    ) -> Int {
        if isAccessibilitySize { return 1 }
        let page = resolve(paneWidth: paneWidth, isWidePage: true)
        guard page.isTwoColumns else { return 2 }
        let most = count == 3 ? 3 : 4
        let fits = Int((page.contentWidth + spacing) / (minimumTileWidth + spacing))
        return max(2, min(most, fits))
    }

    public struct Layout: Equatable, Sendable {
        public let columns: Int
        public let maxContentWidth: Double
        public let contentWidth: Double
        public let columnWidth: Double
        public let columnGap: Double

        public var isTwoColumns: Bool { columns == 2 }
    }

    /// Resolves page column count and widths for a Mac Settings pane width.
    public static func resolve(
        paneWidth: Double,
        isWidePage: Bool,
        forcesSingleColumnForTypeSize: Bool = false
    ) -> Layout {
        let safePane = paneWidth.isFinite ? max(0, paneWidth) : 0
        let availableContent = max(0, safePane - 2 * horizontalInset)
        if isWidePage, !forcesSingleColumnForTypeSize, availableContent >= twoColumnContentThreshold {
            let content = min(availableContent, twoColumnMaxWidth)
            let each = max(0, (content - twoColumnGap) / 2)
            return Layout(
                columns: 2,
                maxContentWidth: twoColumnMaxWidth,
                contentWidth: content,
                columnWidth: each,
                columnGap: twoColumnGap
            )
        }
        let content = min(availableContent, singleColumnMaxWidth)
        return Layout(
            columns: 1,
            maxContentWidth: singleColumnMaxWidth,
            contentWidth: content,
            columnWidth: content,
            columnGap: 0
        )
    }
}
