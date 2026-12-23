import Foundation

/// How the chat list shows his chats (the phone setting `phone.messagingRows`, picked in the list's own menu, "By app" or
/// "By person"): one row per chat, or one per person, their 1:1 chats merged.
public enum MessagingRows: String, Sendable, CaseIterable {
    case chat, person

    /// Where the phone keeps it (`@AppStorage`).
    public static let key = "messaging.rows"

    /// The choice kept in `defaults` (`@AppStorage`'s store), the shape the app starts in; unset: one row per chat.
    public static func kept(in defaults: UserDefaults = .standard) -> MessagingRows {
        defaults.string(forKey: key).flatMap(MessagingRows.init(rawValue:)) ?? .chat
    }
}

extension ChatRow {
    /// The page its tap opens, and the key the list dedupes its pages by: its chat, or (merged) its person.
    public var target: ChatPageTarget {
        if let ref { return .chat(ref) }
        return .person(person ?? "")
    }
}
