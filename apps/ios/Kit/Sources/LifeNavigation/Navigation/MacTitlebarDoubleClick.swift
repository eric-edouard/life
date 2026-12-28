import Foundation

/// Pure hit-region and preference rules for double-clicking the Mac window's top bar strip.
public enum MacTitlebarDoubleClick {
    public enum Action: Equatable, Sendable {
        case zoom
        case minimize
        case none
    }

    /// Standard top bar strip height covering the hidden titlebar and inline navigation/header bars.
    public static let stripHeight: Double = 52
    /// Half-width exclusion around each active column resize divider (`ColumnResizeEdge.hitWidth / 2` + 2 pt margin).
    public static let dividerHalfWidth: Double = 6

    /// Maps macOS's `AppleActionOnDoubleClick` global preference to the window action.
    public static func action(for preference: String?) -> Action {
        switch preference?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() {
        case "minimize":
            .minimize
        case "none":
            .none
        case nil, "", "maximize", "fill":
            .zoom
        default:
            .zoom
        }
    }

    /// Active column divider x-coordinates in window space, so double-clicking a divider resets its column instead of zooming.
    public static func dividerPositions(
        canExpandSidebar: Bool,
        sidebarWidth: Double,
        isListMode: Bool,
        rootWidth: Double
    ) -> [Double] {
        var positions: [Double] = []
        if canExpandSidebar {
            positions.append(sidebarWidth)
        }
        if isListMode {
            positions.append(sidebarWidth + rootWidth)
        }
        return positions
    }

    /// Returns whether a pointer location in window coordinates belongs to the empty top bar strip.
    public static func shouldHandle(
        x: Double,
        y: Double,
        topSafeArea: Double,
        isFullScreen: Bool,
        dividerXs: [Double]
    ) -> Bool {
        guard !isFullScreen, x.isFinite, y.isFinite else { return false }
        let safeTop = topSafeArea.isFinite ? max(0, topSafeArea) : 0
        let height = max(stripHeight, safeTop)
        guard y >= 0, y <= height else { return false }
        return !dividerXs.contains { abs(x - $0) <= dividerHalfWidth }
    }
}
