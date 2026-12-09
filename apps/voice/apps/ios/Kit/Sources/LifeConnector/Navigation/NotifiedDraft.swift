import Foundation

/// Where a draft-ready notification's tap lands once its read answers (spec §9.1, `DraftLanding`'s `Landing`): the
/// chat page, with a suggestion's bubbles for its composer or the line why none (`notice`), the card itself when it has
/// no chat draft, or Messaging's list (another pairing's notification reads nothing).
public enum NotifiedDraft: Sendable, Equatable {
    case chat(ChatPageTarget, name: String, composer: Composer?, notice: String? = nil)
    case card
    case list

    /// A suggestion's words as the chat's composer takes them, and the message it answers.
    public struct Composer: Sendable, Equatable {
        public let suggestion: QuickSuggestions.Suggestion
        public let seenUpTo: MessageRef?
    }

    /// A suggestion push's read: its chat, the kept suggestion in the composer while its bubbles are the ones shown
    /// (none otherwise, or when Life made none); gone, its chat with "That draft was already handled"; nil when the
    /// read names no chat.
    public static func of(_ read: QuickSuggestions, kept: DraftReadyNotification.Kept?) -> NotifiedDraft? {
        guard let chat = read.chat else { return nil }
        if read.state == .gone {
            return .chat(.chat(chat.ref), name: chat.name, composer: nil, notice: DraftReadyNotification.handled)
        }
        let suggestion = read.suggestion(kept?.suggestion).flatMap { suggestion in
            kept.map { DraftReadyNotification.isUnchanged(suggestion.bubbles, kept: $0) } == true ? suggestion : nil
        }
        return .chat(
            .chat(chat.ref), name: chat.name,
            composer: suggestion.map { Composer(suggestion: $0, seenUpTo: read.forMessage.flatMap(MessageRef.init)) })
    }

    /// A card read by its push: its chat's page when it is a chat draft (the page draws the draft and its options),
    /// else the card.
    public static func of(_ decision: Decision) -> NotifiedDraft {
        guard let draft = decision.draft, !draft.isMail, let source = draft.channel,
            let key = decision.networkIdentity?.chat
        else { return .card }
        return .chat(.chat(ChatRef(source: source, key: key)), name: draft.to, composer: nil)
    }
}

extension NotifiedDraft {
    /// Where a draft-ready tap goes on once its landing ends: a landing (the chat page, the card), or Messaging's list
    /// with the line why.
    public enum End: Equatable, Sendable {
        case to(NotifiedDraft)
        case list(line: String)
    }
}

extension DraftLanding where Landing == NotifiedDraft {
    /// Where the tap goes on now; nil while it resolves or waits for reach (spec §9.1: a card out of reach waits too).
    /// A card the read couldn't give, gone or ended, opens as every notified card does, whose page says why.
    public func end(isCard: Bool) -> NotifiedDraft.End? {
        switch (isCard, state) {
        case (_, .landed(let to)): .to(to)
        case (true, .gone), (true, .ended): .to(.card)
        case (false, .gone): .list(line: DraftReadyNotification.handled)
        case (false, .ended(let why)): .list(line: why)
        case (_, .resolving), (_, .outOfReach): nil
        }
    }
}
