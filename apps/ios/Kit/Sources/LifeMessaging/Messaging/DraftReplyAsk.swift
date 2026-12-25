import Foundation
import LifeWire

/// A chat page's "Draft a reply" ask: shown when no open agent draft card exists, whoever wrote last (a follow-up to a
/// quiet contact is a reply too; Life suggests what it could be about when nothing is obvious), sending an ordinary Ask Life turn
/// naming the chat on the Messaging tab.
public enum DraftReplyAsk {
    /// The Ask Life words for drafting a reply in the open chat.
    public static let words: String = "Draft a reply"
    /// The Messaging tab id carried with the ask's screen context.
    public static let tab: String = "messaging"

    /// The chat ref to draft a reply for, when the page holds the newest message, no agent draft is open, and nothing
    /// of the owner's is on its way; nil otherwise.
    public static func chatRef(
        target: ChatPageTarget, newest: ChatMessage?, hasLater: Bool, hasDraft: Bool, hasOutgoing: Bool
    ) -> ChatRef? {
        guard !hasDraft, !hasLater, !hasOutgoing, let newest else { return nil }
        return target.chatRef ?? newest.chat
    }

    /// The screen context carried by `ask_life` for `chat`.
    public static func screen(for chat: ChatRef) -> MainSessionScreen {
        MainSessionScreen(open: chat.description, tab: tab)
    }
}
