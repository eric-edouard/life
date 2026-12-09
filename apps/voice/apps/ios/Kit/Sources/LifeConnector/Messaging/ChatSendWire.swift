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
        /// The message it replies to (`msg:` ref).
        public let onMessage: String?
        /// His photos and files, each already up on Life's Mac (`POST /files`), going with the first bubble.
        public let files: [File]?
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
    /// The other messages the page showed stamped in `seenUpTo`'s second, as their read ids (`MessagingStore` fills it
    /// at each ask from the page): one he saw never stops the send.
    public var sameSecond: [String]?
    /// The `sug_…` id of the quick suggestion he picked, when he sends it.
    public let fromSuggestion: String?
    /// The composer's bubbles it was made from (his words with their translation as shown): never sent, what goes back
    /// in his composer if it does not go.
    public let composed: [ComposerBubble]

    private enum CodingKeys: String, CodingKey { case draft, seenUpTo, sameSecond, fromSuggestion }

    /// A send of `bubbles` (each its words and, translated, his own beside) into `chat`, made from the composer's
    /// `composed`: one bubble as `text`, 2 to 6 as `bubbles`, translations only when any bubble has one.
    public init(
        chat: ChatRef, bubbles: [ComposerBubble.Outgoing], composed: [ComposerBubble], files: [ThreadFile] = [],
        replyTo: MessageRef? = nil, seenUpTo: MessageRef?, fromSuggestion: String? = nil
    ) {
        let texts = bubbles.map(\.text)
        let translations = bubbles.contains { $0.translation != nil } ? bubbles.map { $0.translation ?? $0.text } : nil
        let isOne = texts.count == 1
        draft = Draft(
            channel: chat.source, to: chat.key, text: isOne ? texts[0] : nil,
            translation: isOne ? translations?[0] : nil, bubbles: isOne ? nil : texts,
            translations: isOne ? nil : translations, onMessage: replyTo?.description,
            files: files.isEmpty ? nil : files.map { File(upload: $0.id, name: $0.name, type: $0.type) })
        (self.seenUpTo, self.fromSuggestion, self.composed) = (seenUpTo, fromSuggestion, composed)
    }

    /// The words it sends, one per bubble.
    public var words: [String] { draft.bubbles ?? draft.text.map { [$0] } ?? [] }

    /// A card's most bubbles.
    public static let mostBubbles = 6

    /// The chat it goes into.
    public var chat: ChatRef { ChatRef(source: draft.channel, key: draft.to) }

    /// What goes back in his composer if it does not go: his bubbles as composed, his files, the message it replied to.
    public var returned: ReturnedSend {
        ReturnedSend(
            bubbles: composed,
            files: (draft.files ?? []).map { ThreadFile(id: $0.upload, name: $0.name, type: $0.type) },
            replyTo: draft.onMessage.flatMap(MessageRef.init))
    }
}

/// `request_decision`'s answer to a typed card: its ref (`shown`, the stored draft, is not read).
public struct TypedCardAsked: Decodable, Sendable, Equatable {
    public let ref: String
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
}

/// What a chat act did: done, skipped (nothing went out), unsure, or refused with why.
public struct ChatActAnswer: Decodable, Sendable, Equatable {
    public let done: Bool?
    public let skipped: String?
    public let unsure: String?
    public let refused: String?
}

/// `translate_text`'s answer: his words in the chat's language, as he writes there.
public struct TranslatedText: Decodable, Sendable, Equatable {
    public let text: String
}

/// `read_quick_suggestions` (§7.2): Life's replies for a chat he has not answered, each its bubbles and (translated)
/// his language beside them; none, with why; being made; or gone once the chat moved on.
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

    public let state: State
    /// The message they answer: a send from one is seen up to it.
    public let forMessage: MessageRef?
    public let suggestions: [Suggestion]
    public let why: String?

    private enum Keys: String, CodingKey { case state, forMessage, suggestions, why }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: Keys.self)
        state = try c.decode(State.self, forKey: .state)
        forMessage = try c.decodeIfPresent(MessageRef.self, forKey: .forMessage)
        suggestions = try c.decodeIfPresent([Suggestion].self, forKey: .suggestions) ?? []
        why = try c.decodeIfPresent(String.self, forKey: .why)
    }
}
