import Foundation

/// Pure selection, keyboard navigation, and Escape ordering for the Mac Settings column's "Search or ask" field.
/// Stores what is selected (`.none`, `.result(id)`, or `.askLife`) instead of a raw index, so dynamic match updates
/// never silently select "Ask Life" or jump off "Ask Life" onto a setting.
public struct SettingsSearchSelection<ID: Hashable>: Equatable {
    public enum Selection: Hashable {
        case unselected
        case result(ID)
        case askLife
    }

    public enum ReturnAction: Equatable {
        case ignore
        case open(ID)
        case selectAskLife
        case sendAskLife
    }

    public var query: String
    public var selection: Selection

    public init(query: String = "", selection: Selection = .unselected) {
        self.query = query
        self.selection = selection
    }

    public var trimmedQuery: String {
        query.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    public var isActive: Bool {
        !trimmedQuery.isEmpty
    }

    /// Resolves the active highlight against the current match IDs:
    /// - With matches: defaults to the first match; if a selected match disappears, falls back to the first remaining
    ///   match (never falls through to `.askLife`).
    /// - With no matches: defaults to `.none` (`.askLife` is never selected by default).
    /// - If `.askLife` was explicitly chosen, it stays selected even if matches appear or change.
    public func resolved(in ids: [ID]) -> Selection {
        guard isActive else { return .unselected }
        switch selection {
        case .askLife:
            return .askLife
        case .result(let id):
            if ids.contains(id) { return .result(id) }
            return ids.first.map(Selection.result) ?? .unselected
        case .unselected:
            return ids.first.map(Selection.result) ?? .unselected
        }
    }

    public mutating func move(_ delta: Int, in ids: [ID]) {
        guard isActive, delta != 0 else { return }
        let current = resolved(in: ids)
        let slots: [Selection] = ids.map(Selection.result) + [.askLife]
        guard let currentIndex = slots.firstIndex(of: current) else {
            // Only reachable when `ids` is empty and `current == .unselected`: Up or Down selects Ask Life.
            selection = .askLife
            return
        }
        let nextIndex = min(slots.count - 1, max(0, currentIndex + delta))
        selection = slots[nextIndex]
    }

    public mutating func updateQuery(_ next: String) {
        guard next != query else { return }
        query = next
        selection = .unselected
    }

    /// Handles Return on the search field. A held/repeating Return (`isRepeat == true`) never acts.
    /// With no matches, the first Return only selects and highlights Ask Life; a second non-repeat Return sends.
    public mutating func submit(in ids: [ID], isRepeat: Bool = false) -> ReturnAction {
        guard isActive, !isRepeat else { return .ignore }
        switch resolved(in: ids) {
        case .result(let id):
            return .open(id)
        case .askLife:
            return .sendAskLife
        case .unselected:
            selection = .askLife
            return .selectAskLife
        }
    }

    /// Clears the search query if non-empty. Returns `true` when Escape was consumed by clearing search.
    @discardableResult
    public mutating func clearIfActive() -> Bool {
        guard !query.isEmpty else { return false }
        query = ""
        selection = .unselected
        return true
    }
}

extension SettingsSearchSelection: Sendable where ID: Sendable {}
extension SettingsSearchSelection.Selection: Sendable where ID: Sendable {}
extension SettingsSearchSelection.ReturnAction: Sendable where ID: Sendable {}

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
