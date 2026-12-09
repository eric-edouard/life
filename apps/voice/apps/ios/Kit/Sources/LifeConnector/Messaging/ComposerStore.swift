import Foundation
import Observation

/// What each chat page's composer holds, by chat, for the session: his half-typed words, the bubble rows going, the
/// attachments and their uploads, the message he replies to or edits, and the newest message he had seen. The only
/// copy: a chat's field, `MessagingStore` and RootView read it, so a chat's words survive tabs, other chats, sheets and
/// the page being popped. A slot is dropped once empty, and all of them on a pairing change. Generic over the
/// attachment so Kit never sees UIKit (the app's is `AskAttachment`). Life's own field keeps its own state.
@MainActor @Observable
public final class ComposerStore<Attachment: Equatable> {
    private var slots: [ChatPageTarget: Slot] = [:]

    public init() {}

    /// One chat's composer.
    public struct Slot: Equatable {
        /// The bubbles he sends, in order: the rows above the field (a suggestion's, a draft's), then the field's own
        /// words, the last.
        public var bubbles: [ComposerBubble] = []
        /// Each carries its own upload's state (going, sent, failed).
        public var attachments: [Attachment] = []
        public var target: Target?
        /// The newest message on the page when the words entered the field (his first keystroke, a suggestion's
        /// `forMessage`), so a send after the thread moved is stopped (D16). Nil: the newest at Send.
        public var seenUpTo: MessageRef?
        /// The quick suggestion (`sug_…`) its bubbles started from: his Send's typed card names it (`TypedCard`), so
        /// the bubbles he sends unchanged never teach his style.
        public var fromSuggestion: String?
        /// While he edits one of his messages, what he had here before (at most one): back once the edit goes or he
        /// leaves it (§10.5 "his words stay in the field").
        private var beforeEdit: [Slot] = []

        public init() {}

        /// A quick suggestion picked (on the page, or landed from its notification): its bubbles, his reading
        /// language's words as each bubble's own when translated, seen up to the message it answers.
        public init(suggestion: QuickSuggestions.Suggestion, seenUpTo: MessageRef?) {
            bubbles = suggestion.bubbles.enumerated().map { i, bubble in
                let his = suggestion.translations.flatMap { $0.indices.contains(i) ? $0[i] : nil }
                return his.map { ComposerBubble(words: $0, translated: bubble, translatedFrom: $0) }
                    ?? ComposerBubble(words: bubble)
            }
            (self.seenUpTo, fromSuggestion) = (seenUpTo, suggestion.id)
        }

        /// The field's own words: the last bubble's.
        public var text: String {
            get { bubbles.last?.words ?? "" }
            set {
                if bubbles.isEmpty {
                    bubbles = [ComposerBubble(words: newValue)]
                } else {
                    bubbles[bubbles.count - 1].words = newValue
                }
            }
        }

        /// The bubbles' words above the field.
        public var rows: [String] {
            get { bubbles.dropLast().map(\.words) }
            set { for (i, words) in newValue.enumerated() where i < bubbles.count - 1 { bubbles[i].words = words } }
        }

        /// Nothing of his: no words, attachments or target (`seenUpTo` alone keeps nothing).
        public var isEmpty: Bool { bubbles.allSatisfy(\.words.isEmpty) && attachments.isEmpty && target == nil }

        /// The bubbles that go: those with words.
        private var withWords: [ComposerBubble] {
            bubbles.filter { !$0.words.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
        }

        /// What each bubble sends, in order, with `isTranslated` whether the chat's language is translated for him;
        /// nil while any bubble may not go yet (Send muted). Bubbles with no words are skipped.
        public func outgoing(isTranslated: Bool) -> [ComposerBubble.Outgoing]? {
            var going: [ComposerBubble.Outgoing] = []
            for bubble in withWords {
                guard let one = bubble.outgoing(isTranslated: isTranslated) else { return nil }
                going.append(one)
            }
            return going
        }

        /// His typed card for `chat` (§4.6): every bubble as shown, his `files` (each already on Life's Mac) and the
        /// message he replies to, seen up to `newest` when no entry set it; editing his message, its new words alone, in
        /// its own chat. Nil while Send is muted: nothing to send, a bubble still translating, more bubbles than a card
        /// takes, or an edit of more than one bubble or with files.
        public func typedCard(
            into chat: ChatRef, isTranslated: Bool, files: [ThreadFile], newest: MessageRef?
        ) -> TypedCard? {
            guard let going = outgoing(isTranslated: isTranslated), going.count <= TypedCard.mostBubbles,
                !going.isEmpty || !files.isEmpty
            else { return nil }
            if case .editMessage(let message, let own) = target {
                guard going.count == 1, files.isEmpty else { return nil }
                return .edit(
                    message, in: own, to: going[0].text, translation: going[0].translation, composed: withWords)
            }
            let replyTo: MessageRef? = if case .reply(let message) = target { message } else { nil }
            return TypedCard(
                chat: chat, bubbles: going, composed: withWords,
                files: files, replyTo: replyTo, seenUpTo: seenUpTo ?? newest, fromSuggestion: fromSuggestion)
        }

        /// Edit his `message` in `chat`: its `words` alone in the field, what he had here kept until the edit ends.
        public mutating func edit(_ message: MessageRef, in chat: ChatRef, words: String) {
            let before = beforeEdit.first ?? self
            self = Slot()
            (target, bubbles, beforeEdit) = (.editMessage(message, chat), [ComposerBubble(words: words)], [before])
        }

        /// Its words went, or he left an edit: the field empties, or holds again what he had before the edit.
        public mutating func clear() { self = beforeEdit.first ?? Slot() }

        /// Sends given back, in order, before what he has here: their bubbles as he composed them (translations kept),
        /// their files (`file` makes each a tray attachment again) and, when he replies to nothing, the first one's
        /// reply; never their `seenUpTo` or suggestion (Send asks them anew, seen up to the newest then, unless the
        /// card a "wrote since" stopped goes again unchanged).
        public mutating func giveBack(_ sends: [ReturnedSend], file: (ThreadFile) -> Attachment) {
            bubbles = sends.flatMap(\.bubbles) + bubbles.filter { !$0.words.isEmpty }
            attachments = sends.flatMap(\.files).map(file) + attachments
            if target == nil { target = sends.lazy.compactMap(\.target).first }
            (seenUpTo, fromSuggestion) = (nil, nil)
        }
    }

    public typealias Target = ComposerTarget

    /// The chat's slot; setting an empty one drops it.
    public subscript(chat: ChatPageTarget) -> Slot {
        get { slots[chat] ?? Slot() }
        set { slots[chat] = newValue.isEmpty ? nil : newValue }
    }

    /// The chats holding something.
    public var chats: Set<ChatPageTarget> { Set(slots.keys) }

    /// Another Life, or none: nothing of the last one's composers stays.
    public func startOver() { slots = [:] }
}

/// The message a chat's next send answers or changes: one he replies to, or one of his he edits (in its own chat).
public enum ComposerTarget: Equatable, Sendable {
    case reply(MessageRef)
    case editMessage(MessageRef, ChatRef)
}

/// A Send back in his composer: one that did not go, was held when the chain broke, or an agent draft he changed that
/// a new message stopped (§10.5 "his words stay in the field"). Its bubbles as he composed them, its files (already on
/// Life's Mac) and the message it replied to or edited.
public struct ReturnedSend: Equatable, Sendable {
    public var bubbles: [ComposerBubble]
    public var files: [ThreadFile] = []
    public var target: ComposerTarget?

    public init(bubbles: [ComposerBubble], files: [ThreadFile] = [], target: ComposerTarget? = nil) {
        (self.bubbles, self.files, self.target) = (bubbles, files, target)
    }
}

/// One bubble he is sending: his words and, in a translated chat, what goes in its language.
public struct ComposerBubble: Equatable, Sendable {
    /// His own words.
    public var words: String
    /// What goes in the chat's language, as shown (his edit of it kept exactly).
    public var translated: String?
    /// The words `translated` was made from: his words changed since means it must translate again.
    public var translatedFrom: String?
    /// The on-device hint under a translated bubble he edited himself: then the card's `translation`.
    public var backTranslation: String?
    /// `translated` is no longer his words' own translation (he changed it, or Better wording did): it goes only once
    /// its back-translation says what it means.
    public var isReworded = false
    public var isTranslating = false

    public init(
        words: String, translated: String? = nil, translatedFrom: String? = nil, backTranslation: String? = nil,
        isTranslating: Bool = false
    ) {
        (self.words, self.translated, self.translatedFrom, self.backTranslation, self.isTranslating) =
            (words, translated, translatedFrom, backTranslation, isTranslating)
    }

    /// A card bubble's `text` and `translation`.
    public struct Outgoing: Equatable, Sendable {
        public let text: String
        public let translation: String?
    }

    /// Exactly what is shown is what goes (§6.3): untranslated, his words; translated, the translation with his
    /// words as `translation`, or, once he edited the translation, it exactly with its back-translation; words he
    /// already wrote in the chat's language (`translated == words`) go as typed. Nil while translating, once his words
    /// changed since the translation, or while a reworded one has no back-translation yet.
    public func outgoing(isTranslated: Bool) -> Outgoing? {
        guard isTranslated else { return Outgoing(text: words, translation: nil) }
        guard !isTranslating, let translated, translatedFrom == words, !isReworded || backTranslation != nil else {
            return nil
        }
        if translated == words, !isReworded { return Outgoing(text: words, translation: nil) }
        return Outgoing(text: translated, translation: backTranslation ?? words)
    }
}
