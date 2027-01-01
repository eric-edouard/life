import Foundation
import Wire

// The Messaging tab's writes and change polls on the wire (`change_local_chat_state`, `host/chat-changes.ts`), beside
// `ChatWire.swift`'s reads.

/// How a chat, a person or a network notifies of a draft ready: as usual, quietly, or not at all.
public enum ChatNotify: String, UnknownTolerant, Encodable, Sendable {
    case on, quiet, off
    case unknown
}

/// A chat filter (glossary): his words for what to keep out of his chat list (`ChatFilter` in `records/chat-mark.ts`).
public struct ChatFilter: Decodable, Sendable, Equatable {
    public let id: String
    public let on: Bool
    public let words: String
}

/// One change of one chat filter (`ChatFilterChange` in `host/messaging/chat-filter-change.ts`).
public enum ChatFilterChange: Encodable, Sendable, Equatable {
    case add(words: String)
    case reword(id: String, words: String)
    case turn(id: String, on: Bool)
    case remove(id: String)

    /// The filter it changes; nil: a new one.
    public var id: String? {
        switch self {
        case .add: nil
        case .reword(let id, _), .turn(let id, _), .remove(let id): id
        }
    }

    public func encode(to encoder: any Encoder) throws {
        var container = encoder.container(keyedBy: Key.self)
        try container.encodeIfPresent(id, forKey: .id)
        switch self {
        case .add(let words), .reword(_, let words): try container.encode(words, forKey: .words)
        case .turn(_, let on): try container.encode(on, forKey: .on)
        case .remove: try container.encode(true, forKey: .remove)
        }
    }

    private enum Key: String, CodingKey { case id, on, remove, words }
}

/// One change of chat marks (`change_local_chat_state`, `ChatMarksChange` in `records/chat-mark.ts`): exactly one scope, and
/// each field absent while untouched. Each applies to every chat listed but `readInLifeThrough`, which each chat carries;
/// `hide` and `unhide` take exactly one chat; a network takes `notify` and `sound` alone; `filter` is a scope alone.
public struct ChatMarksChange: Encodable, Sendable, Equatable {
    public enum Scope: Sendable, Equatable {
        /// One chat, or every member chat of a merged row.
        case chats([Chat])
        /// A `person:` ref.
        case person(String)
        /// A `matter_` id (Hide in Life visibility only).
        case matter(String)
        /// A network, by its source name.
        case source(String)
        /// The whole list: one chat filter added, changed or removed.
        case filter(ChatFilterChange)
    }

    public struct Chat: Encodable, Sendable, Equatable {
        public let chat: ChatRef
        public let readInLifeThrough: MessageRef?

        public init(_ chat: ChatRef, readInLifeThrough: MessageRef? = nil) {
            (self.chat, self.readInLifeThrough) = (chat, readInLifeThrough)
        }
    }

    /// A pin or a mute set, or cleared (`null` on the wire).
    public enum Edit<Value: Encodable & Sendable & Equatable>: Sendable, Equatable {
        case set(Value)
        case clear
    }

    public var scope: Scope
    public var pinned: Edit<Int>?
    public var mutedUntil: Edit<ChatMute>?
    public var archived: Bool?
    public var markedUnread: Bool?
    public var hide: [MessageRef]?
    public var unhide: [MessageRef]?
    /// Reversible visibility toggle (V10 Hide in Life) for chats, people or matters; omitted when untouched.
    public var hiddenInLife: Bool?
    /// A level set, or cleared back to the default (its person's, then its network's, then on).
    public var notify: Edit<ChatNotify>?
    /// What its notifications play: a sound’s id or `default`; cleared, back to the wider choice.
    public var sound: Edit<String>?

    public init(
        _ scope: Scope, pinned: Edit<Int>? = nil, mutedUntil: Edit<ChatMute>? = nil, archived: Bool? = nil,
        markedUnread: Bool? = nil, hide: [MessageRef]? = nil, unhide: [MessageRef]? = nil,
        hiddenInLife: Bool? = nil, notify: Edit<ChatNotify>? = nil, sound: Edit<String>? = nil
    ) {
        (self.scope, self.pinned, self.mutedUntil, self.archived) = (scope, pinned, mutedUntil, archived)
        (self.markedUnread, self.hide, self.unhide, self.hiddenInLife, self.notify, self.sound) =
            (markedUnread, hide, unhide, hiddenInLife, notify, sound)
    }

    public func encode(to encoder: any Encoder) throws {
        var container = encoder.container(keyedBy: Key.self)
        switch scope {
        case .chats(let chats): try container.encode(chats, forKey: .chats)
        case .person(let person): try container.encode(person, forKey: .person)
        case .matter(let matter): try container.encode(matter, forKey: .matter)
        case .source(let source): try container.encode(source, forKey: .source)
        case .filter(let filter): try container.encode(filter, forKey: .filter)
        }
        try Self.encode(pinned, .pinned, in: &container)
        try Self.encode(mutedUntil, .mutedUntil, in: &container)
        try container.encodeIfPresent(archived, forKey: .archived)
        try container.encodeIfPresent(markedUnread, forKey: .markedUnread)
        try container.encodeIfPresent(hide, forKey: .hide)
        try container.encodeIfPresent(unhide, forKey: .unhide)
        try container.encodeIfPresent(hiddenInLife, forKey: .hiddenInLife)
        try Self.encode(notify, .notify, in: &container)
        try Self.encode(sound, .sound, in: &container)
    }

    private static func encode<Value>(
        _ edit: Edit<Value>?, _ key: Key, in container: inout KeyedEncodingContainer<Key>
    ) throws {
        switch edit {
        case .set(let value): try container.encode(value, forKey: key)
        case .clear: try container.encodeNil(forKey: key)
        case nil: break
        }
    }

    private enum Key: String, CodingKey {
        case chats, person, matter, source, filter, pinned, mutedUntil, archived, markedUnread, hide, unhide,
            hiddenInLife, notify, sound
    }
}

/// `change_local_chat_state`' answer: each scope's Life-only marks as they now stand, each absent while unset.
public struct ChatMarksResult: Decodable, Sendable, Equatable {
    public struct Scope: Decodable, Sendable, Equatable {
        /// A `chat:`, `person:`, `matter_` or source name, or `list` for `filter`.
        public let scope: String
        /// With the `list` scope: his chat filters as they now stand.
        public let filters: [ChatFilter]?
        public let pinned: Int?
        public let mutedUntil: ChatMute?
        public let archived: Bool?
        public let markedUnread: Bool?
        /// The read ids of his hidden messages.
        public let hidden: [String]?
        public let hiddenInLife: Bool?
        public let notify: ChatNotify?
        public let sound: String?
    }

    public let marks: [Scope]
}

/// `change_setting`'s answer as the phone reads it: each setting changed, as Life now keeps it. A signal's value is by
/// source (absent: off); an answer without the signal's key (`{}` included) says nothing was kept.
public struct ChatSignalsResult: Decodable, Sendable, Equatable {
    struct Kept: Decodable, Sendable, Equatable {
        let key: String
        let value: [String: Bool]?
    }

    let settings: [Kept]

    public init(from decoder: any Decoder) throws { settings = try [Kept](from: decoder) }

    /// Whether Life now keeps `signal` on in `source`'s chats; nil when the answer doesn't name the signal.
    public func isOn(_ signal: ChatSignal, source: String) -> Bool? {
        settings.first { $0.key == signal.settingKey }.map { $0.value?[source] ?? false }
    }
}

/// One `chat.changed` fact of the held poll (`events/poll`): a chat moved. Facts only; the phone re-reads what it shows.
public struct ChatChanged: Decodable, Sendable, Equatable {
    public enum Change: String, UnknownTolerant, Sendable {
        case annotations, message, edit, receipt, typing, marks, draft, networkReach
        /// The cursor can't be continued: read everything again.
        case reread
        case unknown
    }

    /// His read point as the other side moved it (a receipt).
    public struct Receipt: Decodable, Sendable, Equatable {
        public let theirs: MessageRef?
        public let delivered: MessageRef?
    }

    public let at: Date
    public let changes: [Change]
    /// Nil for a fact of no one chat (a network reach, a reread).
    public let chat: ChatRef?
    public let source: String?
    /// The chat's newest message, with `message`.
    public let newest: ChatCursor?
    /// Server-decided push level ("active" / "passive" / "time-sensitive") when this change notifies on Mac.
    public let notify: String?
    /// With `receipt`.
    public let readThrough: Receipt?
    /// Who is typing now, with `typing` (empty: no one).
    public let typing: [String]?
}

/// The held poll's answer for `chat.changed`: its facts and the cursor to ask past them.
public struct ChatChangedPoll: Decodable, Sendable, Equatable, ParsedRead {
    public struct Event: Decodable, Sendable, Equatable {
        public let data: ChatChanged
    }

    public let cursor: String
    public let events: [Event]
    /// More facts wait past `cursor`: poll again at once.
    public let hasMore: Bool
    public let nextPollMs: Int
}
