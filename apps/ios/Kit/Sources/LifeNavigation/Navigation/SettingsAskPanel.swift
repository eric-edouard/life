import Foundation

/// What the in-place Settings composer shows above the field: hidden while idle, examples and A to Z when focused and
/// empty, or matching settings while searching.
public enum SettingsAskPanel: Equatable, Sendable {
    case hidden
    case suggestions
    case matches

    public static func current(isFocused: Bool, text: String, hasMatches: Bool) -> Self {
        let isEmpty = text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        if isEmpty { return isFocused ? .suggestions : .hidden }
        return hasMatches ? .matches : .hidden
    }
}
