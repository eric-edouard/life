import Foundation

public struct DraftEditSubmission: Sendable, Equatable {
    public let session: UUID
    public let edit: DraftEdit
    /// Every message of the draft as he has it, in order; for "what to change", his words alone.
    public let bubbles: [ComposerBubble]
    /// What he writes goes in the chat's language (`ComposerBubble.outgoing`).
    public let isTranslated: Bool
    /// What he asks Life to change, opening in the field once these words are on their way.
    public var next: DraftEdit?

    public init(session: UUID, edit: DraftEdit, bubbles: [ComposerBubble], isTranslated: Bool = false) {
        (self.session, self.edit, self.bubbles, self.isTranslated) = (session, edit, bubbles, isTranslated)
    }

    public init(session: UUID, edit: DraftEdit, words: [String]) {
        self.init(session: session, edit: edit, bubbles: words.map { ComposerBubble(words: $0) })
    }

    public var words: [String] { bubbles.map(\.words) }

    /// What each message says once saved, trimmed; nil while one is empty or not translated yet (Done opens his review).
    public var going: [ComposerBubble.Outgoing]? {
        var going: [ComposerBubble.Outgoing] = []
        for bubble in bubbles {
            guard let one = bubble.outgoing(isTranslated: isTranslated) else { return nil }
            let text = one.text.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !text.isEmpty else { return nil }
            going.append(.init(text: text, translation: one.translation))
        }
        return going
    }

    public var isComplete: Bool { going != nil }
    /// A message he wrote still waits for its translation.
    public var needsTranslation: Bool {
        bubbles.contains { !$0.words.isEmpty && $0.outgoing(isTranslated: isTranslated) == nil }
    }

    /// The same, each message as the words that go: for a field that translates nothing.
    public var untranslated: Self {
        guard isTranslated else { return self }
        return Self(
            session: session, edit: edit,
            bubbles: bubbles.map { $0.outgoing(isTranslated: true).map { ComposerBubble(drafted: $0.text) } ?? $0 })
    }

    /// The messages his hand edit changed, by index.
    public var changed: [Int] {
        guard case .byHand(let original) = edit.kind else { return [] }
        return bubbles.indices.filter { i in
            let text = bubbles[i].outgoing(isTranslated: isTranslated)?.text ?? bubbles[i].words
            return !original.indices.contains(i)
                || text.trimmingCharacters(in: .whitespacesAndNewlines) != original[i]
        }
    }
}

public struct DraftEdit: Equatable, Sendable {
    public let ref: String
    public let title: String
    public let matter: String?
    public var kind: Kind
    public var cardVersion: String?
    /// The message of the draft in the field, from 0; the others keep what he wrote in them.
    public var bubble: Int
    /// The changes the draft offers in one tap ("Shorter"), while he says what to change.
    public var quickEdits: [String]

    public enum Kind: Equatable, Sendable {
        /// He rewrites the draft himself, starting from its text.
        case byHand(original: [String])
        /// He says what to change; Life redrafts.
        case byWords
        /// No draft yet: he says what it should be about; Life writes it.
        case toWrite
        /// He answers a card option that needs words (`option` = option id), or free words to an agent's question
        /// (`option == nil`, `label = "Something else"`). Never follows a new `cardVersion`.
        case answeringCard(option: String?, label: String)
    }

    public init(
        ref: String, title: String, matter: String?, kind: Kind, cardVersion: String? = nil, bubble: Int = 0,
        quickEdits: [String] = []
    ) {
        (self.ref, self.title, self.matter, self.kind, self.cardVersion, self.bubble) = (
            ref, title, matter, kind, cardVersion, bubble
        )
        self.quickEdits = quickEdits
    }

    public var isByHand: Bool { if case .byHand = kind { true } else { false } }
    public var isAnsweringCard: Bool { if case .answeringCard = kind { true } else { false } }
    /// One destination for the field, its saved words and dictation. Lengths keep opaque option IDs unambiguous.
    public var composerKey: String {
        switch kind {
        case .byHand: "\(ref):\(bubble)"
        case .byWords, .toWrite: "\(ref):change"
        case .answeringCard(let option, _):
            "\(ref):answer:\(option?.utf8.count ?? -1):\(option ?? ""):\(cardVersion?.utf8.count ?? -1):\(cardVersion ?? "")"
        }
    }

    public var answerOption: String? { if case .answeringCard(let option, _) = kind { option } else { nil } }
    /// How many messages the draft he rewrites has.
    public var bubbles: Int { if case .byHand(let original) = kind { original.count } else { 1 } }
}
