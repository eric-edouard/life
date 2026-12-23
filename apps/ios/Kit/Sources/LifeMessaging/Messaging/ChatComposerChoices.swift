import Foundation
import LifeWire

extension ChatPageChat {
    /// The chats he can pick between for a new send; none on a page of one chat, or with one he can send through.
    public var sendChoices: [ChatRef] { sendVia.flatMap { $0.count > 1 ? $0 : nil } ?? [] }

    /// The chat a new send goes through until he picks one. Words begun (`seen`, the newest message he had seen then)
    /// keep their chat, so a message arriving elsewhere never moves them; else where their latest message came, else
    /// the newest chat.
    public func sendsThrough(begun seen: MessageRef?) -> ChatRef? {
        guard let chats = sendVia else { return nil }
        if let seen, let begun = chats.first(where: { $0.holds(seen) }) { return begun }
        let latest = (merged ?? []).filter { $0.lastIncoming != nil && chats.contains($0.ref) }
            .max { ($0.lastIncoming?.at ?? .distantPast) < ($1.lastIncoming?.at ?? .distantPast) }
        return latest?.ref ?? chats.first
    }
}

extension ChatRow {
    /// The chat a merged person's next send goes through, and the ones he can pick, as the list already knows them: the
    /// same answer as the page's once it is read. Nil on a row of one chat.
    public var sendVia: (choices: [ChatRef], into: ChatRef)? {
        guard let merged, merged.count > 1 else { return nil }
        let latest = merged.filter { $0.lastIncoming != nil }
            .max { ($0.lastIncoming?.at ?? .distantPast) < ($1.lastIncoming?.at ?? .distantPast) }
        return (merged.map(\.ref), (latest ?? merged[0]).ref)
    }
}

extension ChatRef {
    /// Whether `message` is one of this chat's, by its id (`<source>:<chat key>/<id in the chat>`).
    fileprivate func holds(_ message: MessageRef) -> Bool {
        message.source == source && message.id.hasPrefix("\(source):\(key)/")
    }
}

/// What the sparkle in a chat's empty field does; nil: nothing now, so it is dim.
public enum ChatSparkle: Equatable, Sendable {
    /// Life drafts a reply.
    case draft
    /// He tells Life what to change in this draft.
    case change(ChatPage.DraftCard)

    /// `isAnswering`: an answer to the card with this ref is on its way.
    public static func of(
        canDraft: Bool, isDrafting: Bool, drafts: [ChatPage.DraftCard], isAnswering: (String) -> Bool,
        isOutOfReach: Bool
    ) -> Self? {
        guard !isOutOfReach, !isDrafting else { return nil }
        if let open = drafts.first(where: { $0.canRevise && !isAnswering($0.requestForOwner) }) { return .change(open) }
        return canDraft && drafts.isEmpty ? .draft : nil
    }
}
