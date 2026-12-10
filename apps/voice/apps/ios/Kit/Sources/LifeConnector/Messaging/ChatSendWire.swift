import CryptoKit
import Foundation
import Wire

/// His own message from a chat page's composer (`request_decision`'s `typed` part, §4.6): the draft, the newest
/// message the page showed when the words entered the field (`seenUpTo`), and the quick suggestion it started from.
/// Life fills the card (title, options, a 1 h deadline) and asks it silently; his Send answers it.
public struct TypedCard: Encodable, Sendable, Equatable {
    public struct Draft: Encodable, Sendable, Equatable {
        public let channel: String
        /// The chat's key on `channel`.
        public let to: String
        /// One bubble's words (a 1-bubble send), or nil beside `bubbles`.
        public let text: String?
        public let translation: String?
        /// 2 to 6 bubbles, in order.
        public let bubbles: [String]?
        public let translations: [String]?
        /// The message it replies to, by its bare read id (`MessageRef.id`): Life matches it as `read_chats` gives it.
        public let onMessage: String?
        /// His photos and files, each already up on Life's Mac (`POST /files`), going with the first bubble.
        public let files: [File]?
        /// His reaction (one emoji) on `onMessage`, and nothing else.
        public var reaction: String?
        /// His own sent message whose words `text` replaces (an edit), by its bare read id.
        public var replacesMessage: String?
        /// A message Life copies into this chat, as his preview showed it.
        public var forwards: Forward?
    }

    /// What a forward copies: the message, and the digest of its words and files as previewed (`forwardDigestOf` on
    /// the Mac): if either changed since, Life refuses it.
    public struct Forward: Encodable, Sendable, Equatable {
        public let message: String
        public let digest: String
    }

    /// One of his files on Life's Mac, named for the chat.
    public struct File: Encodable, Sendable, Equatable {
        public let upload: String
        public let name: String
        public let type: String
    }

    public let draft: Draft
    /// A lapsed card's Try again asks the same words again seen up to the newest (§5.1 "Outcomes").
    public var seenUpTo: MessageRef?
    /// The other messages stamped in `seenUpTo`'s second, as their read ids (`MessagingStore` fills it at each ask from
    /// the page, a forward from its preview's read): one he saw never stops the send.
    public var sameSecond: [String]?
    /// The `sug_…` id of the quick suggestion he picked, when he sends it.
    public let fromSuggestion: String?
    /// The composer's bubbles it was made from (his words with their translation as shown): never sent, what goes back
    /// in his composer if it does not go.
    public let composed: [ComposerBubble]

    private enum CodingKeys: String, CodingKey { case draft, seenUpTo, sameSecond, fromSuggestion }

    /// A send of `bubbles` (each its words and, translated, his own beside) into `chat`, made from the composer's
    /// `composed`: one bubble as `text`, 2 to 6 as `bubbles`, none (files alone) neither, translations only when any
    /// bubble has one.
    public init(
        chat: ChatRef, bubbles: [ComposerBubble.Outgoing], composed: [ComposerBubble], files: [ThreadFile] = [],
        replyTo: MessageRef? = nil, seenUpTo: MessageRef?, fromSuggestion: String? = nil
    ) {
        let texts = bubbles.map(\.text)
        let translations = bubbles.contains { $0.translation != nil } ? bubbles.map { $0.translation ?? $0.text } : nil
        let (isOne, isMany) = (texts.count == 1, texts.count > 1)
        draft = Draft(
            channel: chat.source, to: chat.key, text: isOne ? texts[0] : nil,
            translation: isOne ? translations?[0] : nil, bubbles: isMany ? texts : nil,
            translations: isMany ? translations : nil, onMessage: replyTo?.id,
            files: files.isEmpty ? nil : files.map { File(upload: $0.id, name: $0.name, type: $0.type) })
        (self.seenUpTo, self.fromSuggestion, self.composed) = (seenUpTo, fromSuggestion, composed)
    }

    /// One act as a typed card; `composed`, what goes back in his composer if it does not go (an edit's words).
    private init(act draft: Draft, seenUpTo: MessageRef? = nil, composed: [ComposerBubble] = []) {
        (self.draft, self.seenUpTo, fromSuggestion, self.composed) = (draft, seenUpTo, nil, composed)
    }

    /// His reaction `key` on `message`, in the message's own chat (on a merged page too): one emoji, nothing else; it
    /// never waits on the chat's other cards (§5.5).
    public static func reaction(_ key: String, on message: ChatMessage) -> TypedCard {
        var draft = Draft(
            channel: message.chat.source, to: message.chat.key, text: nil, translation: nil, bubbles: nil,
            translations: nil, onMessage: message.id.id, files: nil)
        draft.reaction = key
        return TypedCard(act: draft)
    }

    /// His sent `message` in `chat`, its words replaced with `text` (`translation`: his own words beside, in a
    /// translated chat), made from his composer's `composed`.
    public static func edit(
        _ message: MessageRef, in chat: ChatRef, to text: String, translation: String?, composed: [ComposerBubble]
    ) -> TypedCard {
        var draft = Draft(
            channel: chat.source, to: chat.key, text: text, translation: translation, bubbles: nil, translations: nil,
            onMessage: nil, files: nil)
        draft.replacesMessage = message.id
        return TypedCard(act: draft, composed: composed)
    }

    /// `message` copied into `chat` exactly as previewed (`digest`, `ForwardDigest`), seen up to the newest message
    /// the preview read there.
    public static func forward(_ message: MessageRef, digest: String, into chat: ChatRef, seenUpTo: MessageRef?)
        -> TypedCard
    {
        var draft = Draft.empty(in: chat)
        draft.forwards = Forward(message: message.description, digest: digest)
        return TypedCard(act: draft, seenUpTo: seenUpTo)
    }

    /// The words it sends, one per bubble; files alone, one empty bubble (the one his page draws them going with).
    public var words: [String] { draft.bubbles ?? draft.text.map { [$0] } ?? (draft.files == nil ? [] : [""]) }

    /// A card's most bubbles.
    public static let mostBubbles = 6

    /// The chat it goes into.
    public var chat: ChatRef { ChatRef(source: draft.channel, key: draft.to) }

    /// What goes back in his composer if it does not go: his bubbles as composed, his files, the message it replied to
    /// or edited.
    public var returned: ReturnedSend {
        ReturnedSend(
            bubbles: composed,
            files: (draft.files ?? []).map { ThreadFile(id: $0.upload, name: $0.name, type: $0.type) },
            target: editedMessage.map { .editMessage($0, chat) }
                ?? draft.onMessage.map { .reply(MessageRef(source: draft.channel, id: $0)) })
    }

    /// The message this Send edits: `replacesMessage` carries its bare read id, in this card's network.
    public var editedMessage: MessageRef? { draft.replacesMessage.map { MessageRef(source: draft.channel, id: $0) } }
}

extension TypedCard.Draft {
    /// A draft into `chat` with nothing in it yet: an act fills its one part.
    fileprivate static func empty(in chat: ChatRef) -> Self {
        Self(
            channel: chat.source, to: chat.key, text: nil, translation: nil, bubbles: nil, translations: nil,
            onMessage: nil, files: nil)
    }
}

/// The digest a forward names (`forwards.digest`), as the Mac's `forwardDigestOf` makes it: sha256 of the JSON array of
/// the message's words (its file placeholders out, trimmed, as Life copies them) and each file's sha256, in hex.
public enum ForwardDigest {
    public static func of(text: String, files: [Data]) -> String {
        let words = text.replacingOccurrences(of: "\u{FFFC}", with: "").trimmingCharacters(in: .whitespacesAndNewlines)
        let parts = [words] + files.map { hex(SHA256.hash(data: $0)) }
        let json = "[" + parts.map(jsonString).joined(separator: ",") + "]"
        return hex(SHA256.hash(data: Data(json.utf8)))
    }

    private static func hex(_ digest: SHA256.Digest) -> String { digest.map { String(format: "%02x", $0) }.joined() }

    /// A string as JavaScript's `JSON.stringify` writes it: quotes, backslashes and control characters escaped, the rest
    /// (slashes, every other character) as is.
    static func jsonString(_ s: String) -> String {
        var out = "\""
        for unit in s.unicodeScalars {
            switch unit {
            case "\"": out += "\\\""
            case "\\": out += "\\\\"
            case "\n": out += "\\n"
            case "\r": out += "\\r"
            case "\t": out += "\\t"
            case "\u{08}": out += "\\b"
            case "\u{0C}": out += "\\f"
            case let c where c.value < 0x20: out += String(format: "\\u%04x", c.value)
            default: out.unicodeScalars.append(unit)
            }
        }
        return out + "\""
    }
}

/// `request_decision`'s answer to a typed card: its ref and `cardVersion` (`shown`, the stored draft, is not read).
public struct TypedCardAsked: Decodable, Sendable, Equatable {
    public let ref: String
    public let cardVersion: String
}

/// One of his content-free chat acts (`act_in_chat`, §5.6).
public struct ChatAct: Encodable, Sendable, Equatable {
    public enum Act: String, Encodable, Sendable { case unreact, unsend, read, typing }
    public let chat: ChatRef
    public let act: Act
    public var message: MessageRef?
    public var key: String?
    public var confirmed: Bool?
    public var typing: Bool?

    /// His typing on or off in `chat`.
    public static func typing(_ isTyping: Bool, in chat: ChatRef) -> Self {
        Self(chat: chat, act: .typing, typing: isTyping)
    }

    /// His reaction `key` taken back from `message`.
    public static func unreact(_ key: String, on message: ChatMessage) -> Self {
        Self(chat: message.chat, act: .unreact, message: message.id, key: key)
    }

    /// His read receipt on `message` in `chat` (§10.4): only when his switch for its network (`isOn`) and the chat
    /// (`isTaken`) both say yes; else nil, and nothing leaves (S5).
    public static func read(_ message: MessageRef?, in chat: ChatRef, isOn: Bool?, isTaken: Bool?) -> Self? {
        guard let message, isOn == true, isTaken == true else { return nil }
        return Self(chat: chat, act: .read, message: message)
    }

    /// His `message` deleted for everyone: asked only once he confirmed it, so `confirmed` is always true.
    public static func unsend(_ message: ChatMessage) -> Self {
        Self(chat: message.chat, act: .unsend, message: message.id, confirmed: true)
    }
}

/// What a chat act did: done, skipped (nothing went out), unsure, or refused with why.
public struct ChatActAnswer: Decodable, Sendable, Equatable {
    public let done: Bool?
    public let skipped: String?
    public let unsure: String?
    public let refused: String?
}

/// How one of his chat acts ended, as his phone says it: done (or skipped: nothing to do), not done with Life's words
/// ("Not deleted: …"), maybe done ("May not have worked: check WhatsApp"), or not called: Life or the chat's
/// network out of reach.
public enum ChatActEnd: Equatable, Sendable {
    case done
    case notDone(String)
    case unsure(String)
    case outOfReach
}

/// `read_voice_note_words`: a chat voice note's words with their times (contract `TimedWords`).
public struct VoiceNoteWords: Decodable, Sendable, Equatable {
    public let text: String
    public let words: [[Int64]]
}

/// `translate_text`'s answer: his words in the chat's language, as he writes there.
public struct TranslatedText: Decodable, Sendable, Equatable {
    public let text: String
}

/// `read_quick_suggestions` (§7.2, `host/quick-suggestions.ts`), for a chat or a suggestion push: Life's replies for a
/// chat he has not answered, each its bubbles and (translated) his language beside them; none, with why; being made;
/// or gone once answered, replaced, or the chat moved on. The phone leaves `recent` unread.
public struct QuickSuggestions: Decodable, Sendable, Equatable {
    public enum State: String, UnknownTolerant, Sendable {
        case ready, none, gone
        case beingMade = "being made"
        case unknown
    }

    public struct Suggestion: Decodable, Sendable, Equatable, Identifiable {
        /// Its `sug_…` id: a typed card sent from it names it (`fromSuggestion`).
        public let id: String
        public let bubbles: [String]
        public let translations: [String]?
    }

    /// The chat they answer, as a push's read names it.
    public struct Chat: Decodable, Sendable, Equatable {
        public let ref: ChatRef
        public let name: String
        public let source: String
    }

    public let state: State
    public let chat: Chat?
    /// The message they answer: a send from one is seen up to it.
    public let forMessage: MessageRef?
    public let suggestions: [Suggestion]
    public let why: String?

    private enum Keys: String, CodingKey { case state, chat, forMessage, suggestions, why }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: Keys.self)
        state = try c.decode(State.self, forKey: .state)
        chat = try c.decodeIfPresent(Chat.self, forKey: .chat)
        forMessage = try c.decodeIfPresent(MessageRef.self, forKey: .forMessage)
        suggestions = try c.decodeIfPresent([Suggestion].self, forKey: .suggestions) ?? []
        why = try c.decodeIfPresent(String.self, forKey: .why)
    }

    /// `read_quick_suggestions`' answer, if this build reads it.
    public static func parsed(_ text: String) -> QuickSuggestions? {
        try? JSONDecoder.wire.decode(Self.self, from: Data(text.utf8))
    }

    /// The suggestion a notification kept (its id), as Life holds it now.
    public func suggestion(_ id: String?) -> Suggestion? { suggestions.first { $0.id == id } }

    /// Ready to show under a chat whose newest message is `newest` (`isMine`: his): never once he wrote since (here,
    /// a draft he sent, another device) or a newer message came, so a chip never repeats what just went.
    public func isShown(newest: MessageRef?, isMine: Bool) -> Bool {
        guard state == .ready, !suggestions.isEmpty else { return false }
        guard let newest else { return true }
        return !isMine && (forMessage.map { $0 == newest } ?? true)
    }
}
