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
        public var text = ""
        public var bubbles: [BubbleRow] = []
        /// Each carries its own upload's state (going, sent, failed).
        public var attachments: [Attachment] = []
        public var target: Target?
        /// The newest message on the page when he started, so a send after the thread moved is stopped (D16).
        public var seenUpTo: MessageRef?
        /// The quick suggestion (`sug_…`) its bubbles started from: his Send's typed card names it (`TypedCard`), so
        /// the bubbles he sends unchanged never teach his style.
        public var fromSuggestion: String?

        public init() {}

        /// Nothing of his: no words, bubbles, attachments or target (`seenUpTo` or `fromSuggestion` alone keeps
        /// nothing).
        public var isEmpty: Bool { text.isEmpty && bubbles.isEmpty && attachments.isEmpty && target == nil }

        /// What each bubble sends, in order, with `isTranslated` whether the chat's language is translated for him;
        /// nil while any bubble may not go yet (Send muted). Bubbles with no words are skipped.
        public func outgoing(isTranslated: Bool) -> [BubbleRow.Outgoing]? {
            var going: [BubbleRow.Outgoing] = []
            for bubble in bubbles where !bubble.words.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                guard let one = bubble.outgoing(isTranslated: isTranslated) else { return nil }
                going.append(one)
            }
            return going
        }
    }

    /// The message a send answers or changes.
    public enum Target: Equatable, Sendable {
        case reply(MessageRef)
        case editMessage(MessageRef)
    }

    /// One bubble he is sending: his words and, in a translated chat, what goes in its language.
    public struct BubbleRow: Equatable, Sendable {
        /// His own words.
        public var words: String
        /// What goes in the chat's language, as shown (his edit of it kept exactly).
        public var translated: String?
        /// The words `translated` was made from: his words changed since means it must translate again.
        public var translatedFrom: String?
        /// The on-device hint under a translated bubble he edited himself: then the card's `translation`.
        public var backTranslation: String?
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
        /// words as `translation`, or, once he edited the translation, it exactly with its back-translation. Nil while
        /// translating or once his words changed since the translation.
        public func outgoing(isTranslated: Bool) -> Outgoing? {
            guard isTranslated else { return Outgoing(text: words, translation: nil) }
            guard !isTranslating, let translated, translatedFrom == words else { return nil }
            return Outgoing(text: translated, translation: backTranslation ?? words)
        }
    }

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
