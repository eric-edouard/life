import Foundation
import Wire

/// His own message from a chat page's composer (`submit_request_for_owner`'s `typed` part, §4.6): the draft and the
/// newest message the page showed when the words entered the field (`seenUpTo`), nil when it showed none.
/// Life fills the card (title, options, a 1 h deadline) and asks it silently; his Send answers it.
public struct OwnerComposedMessage: Encodable, Sendable, Equatable {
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
        /// The message it replies to, by its bare read id (`MessageRef.id`): Life matches it as `read_chat_history` gives it.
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
        /// Its bytes, for its bubble while it goes: never on the wire.
        public var size: Int?

        private enum CodingKeys: String, CodingKey { case upload, name, type }
    }

    /// One message a Send goes as, in the order his chat will show them.
    public struct Part: Equatable, Sendable, Identifiable {
        public let id: Int
        /// The bubble it belongs to: what Life confirms.
        public let bubble: Int
        /// Empty for a file alone.
        public let words: String
        public let file: File?
    }

    public let draft: Draft
    /// A lapsed card's Try again asks the same words again seen up to the newest (§5.1 "Outcomes").
    public var seenUpTo: MessageRef?
    /// The other messages stamped in `seenUpTo`'s second, as their read ids (`MessagingStore` fills it at each ask from
    /// the page, a forward from its preview's read): one he saw never stops the send.
    public var sameSecond: [String]?
    /// The composer's bubbles it was made from (his words with their translation as shown): never sent, what goes back
    /// in his composer if it does not go.
    public let composed: [ComposerBubble]

    private enum CodingKeys: String, CodingKey { case draft, seenUpTo, sameSecond }

    /// A send of `bubbles` (each its words and, translated, his own beside) into `chat`, made from the composer's
    /// `composed`: one bubble as `text`, 2 to 6 as `bubbles`, none (files alone) neither, translations only when any
    /// bubble has one.
    public init(
        chat: ChatRef, bubbles: [ComposerBubble.Outgoing], composed: [ComposerBubble], files: [ThreadFile] = [],
        replyTo: MessageRef? = nil, seenUpTo: MessageRef?
    ) {
        let texts = bubbles.map(\.text)
        let translations = bubbles.contains { $0.translation != nil } ? bubbles.map { $0.translation ?? $0.text } : nil
        let (isOne, isMany) = (texts.count == 1, texts.count > 1)
        draft = Draft(
            channel: chat.source, to: chat.key, text: isOne ? texts[0] : nil,
            translation: isOne ? translations?[0] : nil, bubbles: isMany ? texts : nil,
            translations: isMany ? translations : nil, onMessage: replyTo?.id,
            files: files.isEmpty ? nil : files.map { File(upload: $0.id, name: $0.name, type: $0.type, size: $0.size) })
        (self.seenUpTo, self.composed) = (seenUpTo, composed)
    }

    /// One act as a typed card; `composed`, what goes back in his composer if it does not go (an edit's words).
    private init(act draft: Draft, seenUpTo: MessageRef? = nil, composed: [ComposerBubble] = []) {
        (self.draft, self.seenUpTo, self.composed) = (draft, seenUpTo, composed)
    }

    /// His reaction `key` on `message`, in the message's own chat (on a merged page too): one emoji, nothing else; it
    /// never waits on the chat's other cards (§5.5).
    public static func reaction(_ key: String, on message: ChatMessage) -> Self {
        var draft = Draft(
            channel: message.chat.source, to: message.chat.key, text: nil, translation: nil, bubbles: nil,
            translations: nil, onMessage: message.id.id, files: nil)
        draft.reaction = key
        return Self(act: draft)
    }

    /// His sent `message` in `chat`, its words replaced with `text` (`translation`: his own words beside, in a
    /// translated chat), made from his composer's `composed`.
    public static func edit(
        _ message: MessageRef, in chat: ChatRef, to text: String, translation: String?, composed: [ComposerBubble]
    ) -> Self {
        var draft = Draft(
            channel: chat.source, to: chat.key, text: text, translation: translation, bubbles: nil, translations: nil,
            onMessage: nil, files: nil)
        draft.replacesMessage = message.id
        return Self(act: draft, composed: composed)
    }

    /// `message` copied into `chat` exactly as previewed (`digest`, `ForwardDigest`), seen up to the newest message
    /// the preview read there.
    public static func forward(_ message: MessageRef, digest: String, into chat: ChatRef, seenUpTo: MessageRef?)
        -> Self
    {
        var draft = Draft.empty(in: chat)
        draft.forwards = Forward(message: message.description, digest: digest)
        return Self(act: draft, seenUpTo: seenUpTo)
    }

    /// The words it sends, one per bubble; files alone, one empty bubble (the one his page draws them going with).
    public var words: [String] { draft.bubbles ?? draft.text.map { [$0] } ?? (draft.files == nil ? [] : [""]) }

    /// The same as he reads them: files alone by their names.
    public var shownWords: [String] {
        words.map { $0.isEmpty ? draft.files?.map(\.name).joined(separator: ", ") ?? $0 : $0 }
    }

    /// The messages it goes as: its first file captioned by its first words, then each other file, then its other words;
    /// through Messages.app each file alone, then its words (`partsOf`, `matrix-content.ts`; `imessage-takes.ts`).
    public var parts: [Part] {
        let (texts, files) = (words.filter { !$0.isEmpty }, draft.files ?? [])
        let isCaptioned = draft.channel != "imessage" && !texts.isEmpty && !files.isEmpty
        var parts: [(bubble: Int, words: String, file: File?)] = []
        if isCaptioned { parts.append((0, texts[0], files[0])) }
        parts += files.dropFirst(isCaptioned ? 1 : 0).map { (0, "", $0) }
        parts += texts.enumerated().dropFirst(isCaptioned ? 1 : 0).map { ($0.offset, $0.element, nil) }
        return parts.enumerated().map {
            Part(id: $0.offset, bubble: $0.element.bubble, words: $0.element.words, file: $0.element.file)
        }
    }

    /// What is left of it once its first `sent` bubbles went: their words alone (the reply and the files went with the
    /// first).
    public func remainder(after sent: Int) -> Self {
        guard sent > 0 else { return self }
        let (words, translations) = (Array(words.dropFirst(sent)), draft.translations.map { Array($0.dropFirst(sent)) })
        let isMany = words.count > 1
        return Self(
            act: Draft(
                channel: draft.channel, to: draft.to, text: isMany ? nil : words.first,
                translation: isMany ? nil : translations?.first, bubbles: isMany ? words : nil,
                translations: isMany ? translations : nil, onMessage: nil, files: nil),
            seenUpTo: seenUpTo, composed: Array(composed.dropFirst(sent)))
    }

    /// A card's most bubbles.
    public static let mostBubbles = 6

    /// The chat it goes into.
    public var chat: ChatRef { ChatRef(source: draft.channel, key: draft.to) }

    /// What goes back in his composer if it does not go: his bubbles as composed, his files, the message it replied to
    /// or edited.
    public var returned: ReturnedSend {
        ReturnedSend(
            bubbles: composed,
            files: (draft.files ?? []).map { ThreadFile(id: $0.upload, name: $0.name, type: $0.type, size: $0.size) },
            target: editedMessage.map { .editMessage($0, chat) }
                ?? draft.onMessage.map { .reply(MessageRef(source: draft.channel, id: $0)) })
    }

    /// The message this Send edits: `replacesMessage` carries its bare read id, in this card's network.
    public var editedMessage: MessageRef? { draft.replacesMessage.map { MessageRef(source: draft.channel, id: $0) } }
}

extension OwnerComposedMessage.Draft {
    /// A draft into `chat` with nothing in it yet: an act fills its one part.
    fileprivate static func empty(in chat: ChatRef) -> Self {
        Self(
            channel: chat.source, to: chat.key, text: nil, translation: nil, bubbles: nil, translations: nil,
            onMessage: nil, files: nil)
    }
}

/// Match the Mac’s forward digest over trimmed text without file placeholders and each file’s SHA256 hash.
public enum ForwardDigest {
    /// Hash the JSON array in message order using JavaScript string escaping.
    public static func of(text: String, files: [Data]) -> String {
        let words = text.replacingOccurrences(of: "\u{FFFC}", with: "").trimmingCharacters(in: .whitespacesAndNewlines)
        let parts = [words] + files.map(sha256Hex)
        let json = "[" + parts.map(jsonString).joined(separator: ",") + "]"
        return sha256Hex(Data(json.utf8))
    }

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

/// `submit_request_for_owner`'s answer to a typed card: its ref and `cardVersion` (`shown`, the stored draft, is not read).
public struct OwnerMessageSubmission: Decodable, Sendable, Equatable {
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

/// Keep uncertain outcomes distinct from failures and unreachable chats.
public enum ChatActEnd: Equatable, Sendable {
    case done
    case notDone(String)
    case unsure(String)
    case outOfReach
}

/// `read_voice_note_transcript`: a chat voice note's words with their times (contract `TimedWords`).
public struct VoiceNoteWords: Decodable, Sendable, Equatable {
    public let text: String
    public let words: [[Int64]]
}

/// `adapt_message_to_chat_language`'s answer: his words in the chat's language, as he writes there, what
/// they say back in his, and what a reader would take otherwise.
public struct TranslatedText: Decodable, Sendable, Equatable {
    public let text: String
    public let back: String
    public let differs: String?

    public init(text: String, back: String, differs: String? = nil) {
        (self.text, self.back, self.differs) = (text, back, differs)
    }
}
