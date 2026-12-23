/// The message a chat's next send answers or changes: one he replies to, or one of his he edits (in its own chat).
public enum ComposerTarget: Equatable, Sendable {
    case reply(MessageRef)
    case editMessage(MessageRef, ChatRef)
}

/// A Send back in his composer: one that did not go, was held when the chain broke, or his edit of an agent draft that
/// changed under it (§10.5 "his words stay in the field"). Its bubbles as he composed them, its files (already on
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

    /// A draft's message as it is, before he changes it: it goes as it stands, in whatever language.
    public init(drafted words: String) { self.init(words: words, translated: words, translatedFrom: words) }

    /// A card bubble's `text` and `translation`.
    public struct Outgoing: Equatable, Sendable {
        public let text: String
        public let translation: String?
        public init(text: String, translation: String?) { (self.text, self.translation) = (text, translation) }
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

    /// How its draft shows it as he types: what goes; while that translates, the last translation over his new words, so
    /// the message never flips between two languages.
    public func shown(isTranslated: Bool) -> Outgoing {
        if let going = outgoing(isTranslated: isTranslated) { return going }
        return translated.map { Outgoing(text: $0, translation: words) } ?? Outgoing(text: words, translation: nil)
    }
}
