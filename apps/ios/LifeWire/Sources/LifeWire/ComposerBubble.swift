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
    /// What goes in the chat's language, as his review shows it.
    public var translated: String?
    /// The words `translated` was made from: his words changed since means it must translate again.
    public var translatedFrom: String?
    /// What `translated` says back in his language, for his review.
    public var backTranslation: String?
    /// What a reader would take otherwise than he wrote; nil: it says the same.
    public var differs: String?

    public init(
        words: String, translated: String? = nil, translatedFrom: String? = nil, backTranslation: String? = nil,
        differs: String? = nil
    ) {
        (self.words, self.translated, self.translatedFrom, self.backTranslation, self.differs) =
            (words, translated, translatedFrom, backTranslation, differs)
    }

    /// A draft's message as it is, before he changes it: it goes as it stands, in whatever language.
    public init(drafted words: String) { self.init(words: words, translated: words, translatedFrom: words) }

    /// A card bubble's `text` and `translation`.
    public struct Outgoing: Equatable, Sendable {
        public let text: String
        public let translation: String?
        public init(text: String, translation: String?) { (self.text, self.translation) = (text, translation) }
    }

    /// Exactly what his review showed is what goes (§6.3): untranslated, his words; translated, the translation with his
    /// words as `translation`; words he already wrote in the chat's language (`translated == words`) go as typed. Nil
    /// until they are translated, or once his words changed since.
    public func outgoing(isTranslated: Bool) -> Outgoing? {
        guard isTranslated else { return Outgoing(text: words, translation: nil) }
        guard let translated, translatedFrom == words else { return nil }
        return Outgoing(text: translated, translation: translated == words ? nil : words)
    }

    /// How its draft shows it: what goes, or his own words until his review translates them.
    public func shown(isTranslated: Bool) -> Outgoing {
        outgoing(isTranslated: isTranslated) ?? Outgoing(text: words, translation: nil)
    }
}
