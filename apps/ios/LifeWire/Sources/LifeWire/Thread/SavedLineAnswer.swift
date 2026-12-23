/// What Life answers to Remove on one saved line (`delete_from_memory`). One already gone is
/// `MCPError.alreadyRemoved`.
public enum SavedLineAnswer: Decodable, Equatable, Sendable {
    /// Nothing is removed yet: what would go, to confirm.
    case asks(SavedLinePreview)
    /// It is gone, whatever else could not follow: Life reports a to-do left on the list by itself.
    case removed

    private enum CodingKeys: String, CodingKey { case at, confirm }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        if c.contains(.confirm) {
            self = .asks(try SavedLinePreview(from: decoder))
        } else {
            _ = try c.decode(String.self, forKey: .at)
            self = .removed
        }
    }
}

/// What goes with one saved line. `confirm` stands for exactly this set.
public struct SavedLinePreview: Decodable, Equatable, Sendable {
    private struct Reaches: Decodable, Equatable {
        let cards: [String]
        let todoItems: [String]
    }
    private struct Copy: Decodable, Equatable { let id: String }

    public let confirm: String
    /// The matters that go; those that only lose a mention stay, unsaid.
    private let matters: [String]
    private let reaches: Reaches
    private let retained: [Copy]
    private let saidAloud: Bool

    public static let title = "Remove this from memory?"

    /// What the question says goes, and what stays.
    public var message: String {
        let cards = reaches.cards.count
        let todos = reaches.todoItems.count
        return [
            "Life forgets this and the facts it took from it.",
            saidAloud ? "You said this aloud. The recording stays, so Life can still learn from it." : nil,
            cards == 0 ? nil : "This also withdraws \(cards) \(cards == 1 ? "card" : "cards").",
            Self.goes(matters.count, "matter"), Self.goes(todos, "to-do"),
            retained.isEmpty ? nil : "Your chat or instructions still contain these words.",
        ].compactMap(\.self).joined(separator: "\n")
    }

    private static func goes(_ count: Int, _ what: String) -> String? {
        switch count {
        case 0: nil
        case 1: "1 \(what) goes with it."
        default: "\(count) \(what)s go with it."
        }
    }
}
