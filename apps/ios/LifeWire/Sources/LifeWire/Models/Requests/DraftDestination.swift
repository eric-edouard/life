import Foundation

/// Where a draft goes, in the words every surface draws it with (SHARED-RULES §1): "Send to Jonas" on its Send,
/// "To Jonas on WhatsApp" once it went. Mail names its addresses.
public struct DraftDestination: Sendable, Equatable {
    /// Who it goes to as the head names them (a guessed recipient keeps its "~").
    public let name: String
    /// The network in words ("WhatsApp"); nil for mail, which names its addresses instead.
    public let network: String?
    /// How many people the chat holds, when it is a group.
    public let people: Int?
    /// A mail's copies.
    public let cc: String?

    public init(name: String, network: String?, people: Int? = nil, cc: String? = nil) {
        (self.name, self.network, self.people, self.cc) = (name, network, people, cc)
    }

    /// A draft's destination: mail by its address and copies, a chat by its name and network. A recipient Life guessed
    /// keeps its "~ " on every line (`sendLabel`, `sentTo`): it is his only sign the name is a guess.
    public init(draft: RequestForOwner.Draft, name: String, network: String?, isGuessed: Bool = false) {
        if draft.isMail {
            self.init(name: DraftDestination.shownName(draft.to, isGuessed: isGuessed), network: nil, cc: draft.cc)
        } else {
            self.init(
                name: DraftDestination.shownName(name, isGuessed: isGuessed),
                network: network ?? NetworkName.name(draft.channel), people: draft.people)
        }
    }

    /// A recipient's name as every draft line shows it: "~ " before a guessed one.
    public static func shownName(_ name: String, isGuessed: Bool) -> String { isGuessed ? "~ " + name : name }

    /// The server keeps `people` on a group's draft only, however few are left in it.
    private var isGroup: Bool { people != nil }

    /// The line under "✓ Sent".
    public var sentTo: String { network.map { "To \(name) on \($0)" } ?? "To \(name)" }

    /// The Send pill's words: "Send to Jonas", "Send to group", "Send to nora@… + 1".
    public var sendLabel: String {
        if isGroup { return "Send to group" }
        let first = name.hasPrefix("~") ? name : name.split(separator: " ").first.map(String.init) ?? name
        let copies = cc?.split(separator: ",").count ?? 0
        return "Send to \(first)" + (copies > 0 ? " + \(copies)" : "")
    }
}

extension RequestForOwner.Draft {
    /// A draft of words alone (a draft-ready push without its card): who it goes to, on which network, its bubbles.
    public init(to: String, channel: String?, words: [String]) {
        self.replacesMessage = nil
        (self.to, self.channel, self.text, self.translation) = (to, channel, nil, nil)
        (self.bubbles, self.translations, self.reaction, self.files, self.quoted, self.mentions) = (
            words, nil, nil, nil, nil, nil
        )
        (self.from, self.cc, self.subject, self.recent, self.people, self.sendBlocked) = (nil, nil, nil, nil, nil, nil)
        self.formatting = nil
    }

    /// The same draft in the words he gave it by hand: what it answers and who it goes to stay.
    public init(_ draft: Self, inHisWords words: [String]) {
        self.init(draft, edited: words.map { .init(text: $0, translation: nil) })
    }

    /// His own message in the draft's chat, where the draft was: its words alone.
    public init(_ draft: Self, ownMessage words: [String]) {
        self.replacesMessage = nil
        (self.to, self.channel, self.text, self.translation) = (draft.to, draft.channel, nil, nil)
        (self.bubbles, self.translations, self.reaction, self.files, self.quoted, self.mentions) = (
            words, nil, nil, nil, nil, nil
        )
        (self.from, self.cc, self.subject, self.recent, self.people, self.sendBlocked) = (
            nil, nil, nil, draft.recent, draft.people, nil
        )
        self.formatting = draft.formatting
    }

    /// The same, each message with its translation: one he left as it was keeps the draft's.
    public init(_ draft: Self, edited: [ComposerBubble.Outgoing]) {
        let (old, was) = (draft.bubbleWords, draft.bubbleTranslations)
        self.replacesMessage = draft.replacesMessage
        (self.to, self.channel, self.text, self.translation) = (draft.to, draft.channel, nil, nil)
        (self.bubbles, self.translations, self.reaction, self.files, self.quoted, self.mentions) = (
            edited.map(\.text),
            edited.enumerated().map { i, one in
                one.translation ?? (old.indices.contains(i) && old[i] == one.text ? was[i] : nil)
            }, draft.reaction, draft.files, draft.quoted, draft.mentions
        )
        (self.from, self.cc, self.subject, self.recent, self.people, self.sendBlocked) = (
            draft.from, draft.cc, draft.subject, draft.recent, draft.people, draft.sendBlocked
        )
        self.formatting = draft.formatting
    }
}
