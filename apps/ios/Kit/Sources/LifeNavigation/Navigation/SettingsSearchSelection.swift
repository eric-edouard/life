import Foundation

/// Pure selection, keyboard navigation, and Escape ordering for the Mac Settings column's "Search or ask" field.
/// Matching setting rows occupy indices `0..<matchCount`; the "Ask Life" row is always last at index `matchCount`.
public struct SettingsSearchSelection: Equatable, Sendable {
    public var query: String
    public var selectedIndex: Int

    public init(query: String = "", selectedIndex: Int = 0) {
        self.query = query
        self.selectedIndex = selectedIndex
    }

    public var trimmedQuery: String {
        query.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    public var isActive: Bool {
        !trimmedQuery.isEmpty
    }

    /// Total rows shown when searching: `matchCount` matches plus the trailing "Ask Life" row.
    public func rowCount(matchCount: Int) -> Int {
        isActive ? max(0, matchCount) + 1 : 0
    }

    /// Clamps `selectedIndex` into `0...matchCount` (when `matchCount == 0`, index `0` is the "Ask Life" row).
    public func clampedIndex(matchCount: Int) -> Int {
        guard isActive else { return 0 }
        return min(max(0, selectedIndex), max(0, matchCount))
    }

    /// Whether the trailing "Ask Life" row is currently selected.
    public func isAskRowSelected(matchCount: Int) -> Bool {
        isActive && clampedIndex(matchCount: matchCount) == max(0, matchCount)
    }

    public mutating func move(_ delta: Int, matchCount: Int) {
        guard isActive else { return }
        let maxIndex = max(0, matchCount)
        selectedIndex = min(maxIndex, max(0, clampedIndex(matchCount: matchCount) + delta))
    }

    public mutating func updateQuery(_ next: String) {
        guard next != query else { return }
        query = next
        selectedIndex = 0
    }

    /// Clears the search query if non-empty. Returns `true` when Escape was consumed by clearing search.
    @discardableResult
    public mutating func clearIfActive() -> Bool {
        guard !query.isEmpty else { return false }
        query = ""
        selectedIndex = 0
        return true
    }
}

/// Pure single-owner Escape decision for Mac Settings.
public enum SettingsEscapeAction: Equatable, Sendable {
    case clearSearch
    case closeFloatingColumn
    case closeOverviewOverlay
    case popPage
    case leaveSettings

    public static func next(
        hasSearchText: Bool,
        isFloatingColumnOpen: Bool,
        hasPushedPages: Bool,
        showsOutOfReachCard: Bool,
        overviewHasOpenOverlay: Bool
    ) -> Self {
        if hasSearchText { return .clearSearch }
        if isFloatingColumnOpen { return .closeFloatingColumn }
        if !hasPushedPages && !showsOutOfReachCard && overviewHasOpenOverlay { return .closeOverviewOverlay }
        return hasPushedPages ? .popPage : .leaveSettings
    }
}
