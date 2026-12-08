import Foundation

/// A chat ref (glossary): `chat:<source>|<chat key>`, as Messaging, the connector and links name a chat (`chatRefOf`,
/// `memory/refs.ts`). Split once at the first `|`, so the key may hold anything. Not a message ref (`MessageRef`).
public struct ChatRef: Hashable, Sendable, Codable, CustomStringConvertible {
    public let source: String
    public let key: String

    public init?(_ ref: String) {
        guard let (source, key) = sourcedOf(ref, prefix: "chat:") else { return nil }
        self.source = source
        self.key = key
    }

    public init(source: String, key: String) {
        self.source = source
        self.key = key
    }

    /// The ref as the server writes it.
    public var description: String { "chat:\(source)|\(key)" }

    public init(from decoder: any Decoder) throws {
        let text = try decoder.singleValueContainer().decode(String.self)
        guard let ref = Self(text) else {
            throw DecodingError.dataCorrupted(.init(codingPath: decoder.codingPath, debugDescription: text))
        }
        self = ref
    }

    public func encode(to encoder: any Encoder) throws {
        var container = encoder.singleValueContainer()
        try container.encode(description)
    }
}

/// A message ref: `msg:<source>|<read id>` (`messageRefOf`, `memory/deletions.ts`), the one id every Messaging answer,
/// cursor and request names a message by.
public struct MessageRef: Hashable, Sendable, Codable, CustomStringConvertible {
    public let source: String
    /// The id as `read` gives it: `<source>:<chat key>/<id in the chat>` (`idPartsOf`, `sources/chat-reads.ts`).
    public let id: String

    public init?(_ ref: String) {
        guard let (source, id) = sourcedOf(ref, prefix: "msg:") else { return nil }
        self.source = source
        self.id = id
    }

    public var description: String { "msg:\(source)|\(id)" }

    /// The chat it is in, read off its id (a chat key holds no `/`); nil for an id of another shape.
    public var chat: ChatRef? {
        let head = "\(source):"
        guard id.hasPrefix(head) else { return nil }
        let rest = id.dropFirst(head.count)
        guard let slash = rest.firstIndex(of: "/"), slash > rest.startIndex else { return nil }
        return ChatRef(source: source, key: String(rest[..<slash]))
    }

    public init(from decoder: any Decoder) throws {
        let text = try decoder.singleValueContainer().decode(String.self)
        guard let ref = Self(text) else {
            throw DecodingError.dataCorrupted(.init(codingPath: decoder.codingPath, debugDescription: text))
        }
        self = ref
    }

    public func encode(to encoder: any Encoder) throws {
        var container = encoder.singleValueContainer()
        try container.encode(description)
    }
}

/// What a chat page shows: one chat, or one person's 1:1 chats merged (`read_chat_page`'s `chat` or `person`).
public enum ChatPageTarget: Hashable, Sendable {
    case chat(ChatRef)
    /// A `person:` ref.
    case person(String)

    /// A `chat:` or `person:` ref as the page it opens; nil for any other ref.
    public init?(_ ref: String) {
        if let chat = ChatRef(ref) {
            self = .chat(chat)
        } else if ref.hasPrefix("person:"), ref.count > "person:".count {
            self = .person(ref)
        } else {
            return nil
        }
    }
}

/// `<prefix><source>|<rest>` split at the first `|`; nil when either side is empty.
private func sourcedOf(_ ref: String, prefix: String) -> (String, String)? {
    guard ref.hasPrefix(prefix) else { return nil }
    let body = ref.dropFirst(prefix.count)
    guard let bar = body.firstIndex(of: "|") else { return nil }
    let source = body[..<bar]
    let rest = body[body.index(after: bar)...]
    guard !source.isEmpty, !rest.isEmpty else { return nil }
    return (String(source), String(rest))
}
