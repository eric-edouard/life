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

/// A resolved person, single chat, or Matter that can be hidden or shown again in Life (V10).
public enum HiddenInLifeTarget: Hashable, Sendable {
    case person(ref: String, name: String)
    case chat(ref: ChatRef, name: String)
    case matter(id: String, name: String)

    public var scope: ChatMarksChange.Scope {
        switch self {
        case .person(let ref, _): .person(ref)
        case .chat(let ref, _): .chats([ChatMarksChange.Chat(ref)])
        case .matter(let id, _): .matter(id)
        }
    }

    public var name: String {
        switch self {
        case .person(_, let name), .chat(_, let name), .matter(_, let name): name
        }
    }
}

/// The aligned Hide/Show action for a chat row: the read state (`isHidden`) always matches the exact target toggled.
public struct ChatRowHiddenAction: Hashable, Sendable {
    public let target: HiddenInLifeTarget
    public let isHidden: Bool

    public init(target: HiddenInLifeTarget, isHidden: Bool) {
        (self.target, self.isHidden) = (target, isHidden)
    }
}

extension ChatRow {
    /// The page its tap opens, and the key the list dedupes its pages by: its chat, or (merged) its person.
    public var target: ChatPageTarget {
        if let ref { return .chat(ref) }
        return .person(person ?? "")
    }

    /// Resolves the Hide/Show target and state together so the label and write always act on the same scope:
    /// - Single-chat row (`ref != nil`): reads and toggles `.chat(ref)`, except when the row is hidden only via its
    ///   resolved person (under temporary reveal), where Show targets `.person` so unhiding actually works.
    /// - Merged person row (`ref == nil`): reads and toggles `.person(person)`.
    public func hiddenInLifeAction(
        marks: ChatMarks, hidden: SettingsView.HiddenInLife
    ) -> ChatRowHiddenAction? {
        if let ref {
            let isChatHidden = marks.hiddenInLife || hidden.chatRefs.contains(ref.description)
            if isChatHidden {
                return ChatRowHiddenAction(target: .chat(ref: ref, name: name), isHidden: true)
            }
            if let person, person != "person:me", hidden.personRefs.contains(person) {
                return ChatRowHiddenAction(target: .person(ref: person, name: name), isHidden: true)
            }
            return ChatRowHiddenAction(target: .chat(ref: ref, name: name), isHidden: false)
        }
        if let person, !person.isEmpty, person != "person:me" {
            return ChatRowHiddenAction(
                target: .person(ref: person, name: name), isHidden: hidden.personRefs.contains(person))
        }
        return nil
    }
}
