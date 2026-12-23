import Foundation

/// Ask Life's field's rules (`AskComposer` draws them).
public enum Composer {
    /// What its keys are: Stop while Life answers and nothing is written or attached (outside a draft's hand-edit), else
    /// Send. He can always type: words turn Stop back into Send, which steers the answer under way.
    public enum Keys: Equatable, Sendable {
        case stop
        /// Lit by words, or, with files, once every file is up.
        case send(isLit: Bool)
    }

    /// `filesUp`: whether each attached file is up (its upload done); `takesFiles`: whether this send takes them (not his
    /// hand-edit of a draft, nor his words into a matter's conversation); `canSend`: false while a loading or failed
    /// overlay cannot receive a follow-up yet.
    public static func keys(
        isWorking: Bool, isEditingDraft: Bool, text: String, filesUp: [Bool], takesFiles: Bool, canSend: Bool = true
    ) -> Keys {
        if isWorking, !isEditingDraft, text.isEmpty, filesUp.isEmpty { return .stop }
        guard canSend || isEditingDraft else { return .send(isLit: false) }
        if takesFiles, !filesUp.isEmpty { return .send(isLit: !filesUp.contains(false)) }
        return .send(isLit: !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
    }

    /// Focus alone and restoring a draft do not signal a new ask.
    public static func isComposing(isDictating: Bool, isFocused: Bool, text: String) -> Bool {
        isDictating || (isFocused && !text.isEmpty)
    }

    /// Whether the words take their own full-width row over the + and the keys: once he is in the field, holds words,
    /// or dictates with live preview (without preview, an empty composer stays folded in one row for the sound meter).
    public static func isStacked(showsDictationPreview: Bool, isFocused: Bool, text: String) -> Bool {
        showsDictationPreview || isFocused || !text.isEmpty
    }

    /// The predicted follow-up to offer in an empty composer when no overlay, draft edit, or dictation owns it.
    public static func offeredPromptSuggestion(_ suggestion: String?, text: String, canOffer: Bool) -> String? {
        guard canOffer, text.isEmpty, let suggestion else { return nil }
        let trimmed = suggestion.trimmingCharacters(in: .whitespacesAndNewlines)
        return trimmed.isEmpty ? nil : trimmed
    }

    /// A leading space typed into an empty, non-dictating composer accepts the offered prompt suggestion (matching T3 mobile).
    /// Evaluates eligibility against `old` (before the space was inserted), never the updated binding.
    public static func acceptingPromptSuggestion(
        old: String, new: String, suggestion: String?, isDictating: Bool
    ) -> String? {
        guard new == " ",
            let offered = offeredPromptSuggestion(suggestion, text: old, canOffer: !isDictating)
        else { return nil }
        return offered
    }
}

/// What he is doing in Ask Life's field, read when Life might speak first (`LifeThread.opened`).
public struct ComposerRest: Equatable, Sendable {
    let text: String
    let isFocused: Bool
    let isDictating: Bool
    let hasAttachments: Bool

    public init(text: String, isFocused: Bool, isDictating: Bool, hasAttachments: Bool) {
        (self.text, self.isFocused) = (text, isFocused)
        (self.isDictating, self.hasAttachments) = (isDictating, hasAttachments)
    }

    /// Empty, unfocused, nothing attached, nothing being said.
    public var isAtRest: Bool { text.isEmpty && !isFocused && !isDictating && !hasAttachments }
}
