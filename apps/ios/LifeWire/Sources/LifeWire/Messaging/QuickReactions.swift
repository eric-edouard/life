/// The emoji a long-pressed message's reaction bar offers (§10.5, pick `messaging-network-reactions`): the chat's own
/// keys when it takes only some; any emoji, his six most used (filled from the networks' usual six) and "+" for the
/// rest. His current reaction always shows, so a tap on it takes it back.
public struct QuickReactions: Equatable, Sendable {
    public let keys: [String]
    /// A "+" opening every emoji.
    public let hasMore: Bool

    /// The quick six most networks offer, in their order.
    public static let defaults = ["👍", "❤️", "😂", "😮", "😢", "🙏"]
    static let shown = 6

    /// Shared wording for reaction menus and VoiceOver across iPhone and Mac.
    public static let reactionsLabel = "Reactions"
    public static let moreLabel = "More reactions"
    public static func removeLabel(for key: String) -> String { "Remove your \(key)" }
    public static func reactLabel(for key: String) -> String { "React with \(key)" }
}

extension ChatTakes.Reactions {
    /// The bar for this chat, `nil` where it takes no reactions. `mostUsed` is his, most used first.
    public func quick(mostUsed: [String], mine: String?) -> QuickReactions? {
        switch self {
        case .none: return nil
        case .only(let keys):
            guard !keys.isEmpty else { return nil }
            let shown = keys + (mine.map { keys.contains($0) ? [] : [$0] } ?? [])
            return QuickReactions(keys: shown, hasMore: false)
        case .any:
            var keys: [String] = []
            for key in mostUsed + QuickReactions.defaults where !keys.contains(key) { keys.append(key) }
            keys = Array(keys.prefix(QuickReactions.shown))
            if let mine, !keys.contains(mine) { keys[keys.count - 1] = mine }
            return QuickReactions(keys: keys, hasMore: true)
        }
    }
}
