import Foundation

/// A thread turn's parts: his question's size by its length, where a release settles in earlier turns' pager, and the
/// words the phone answers itself.
public enum ThreadTurns {
    /// A phone turn's answer (docs/glossary.md): a headline, then the phone's live settings block with the keys it shows;
    /// `opened`, the screen it stands for, noted for his next words.
    public struct PhoneAnswer: Equatable, Sendable {
        public let answer: String
        public let opened: PhoneChange.Value?
    }

    /// The few words the app answers itself, at once and offline, never sent to Life (the design's "app-made turns"):
    /// each the phone's own block. Any other words go to Life.
    public static func phoneAnswer(to words: String) -> PhoneAnswer? {
        let block = { (keys: String) in "```life:settings\n{\"keys\":[\(keys)]}\n```" }
        return switch words.trimmingCharacters(in: .whitespacesAndNewlines.union(.punctuationCharacters)).lowercased() {
        case "settings": PhoneAnswer(answer: "Your settings.\n\n```life:settings\n{}\n```", opened: .settings)
        case "connection": PhoneAnswer(answer: "Your connection.\n\n" + block(#""connection""#), opened: .connection)
        case "diagnostics": PhoneAnswer(answer: "Diagnostics.\n\n" + block(#""diagnostics""#), opened: .diagnostics)
        case "backup": PhoneAnswer(answer: "Back up this phone.\n\n" + block(#""backup""#), opened: nil)
        case "pair": PhoneAnswer(answer: "Pair with your Mac.\n\n" + block(#""pair""#), opened: nil)
        default: nil
        }
    }

    /// His question's size, stepped down by its length.
    public enum QuestionSize: Equatable, Sendable { case short, medium, long }

    public static func size(of question: String) -> QuestionSize {
        switch question.count {
        case ..<48: .short
        case ..<120: .medium
        default: .long
        }
    }

    /// Where a scroll released toward `target` settles: the nearest turn top within `reach`, else where it was going,
    /// so a long answer scrolls freely and nothing snaps mid-answer.
    public static func settled(_ target: Double, tops: [Double], reach: Double) -> Double {
        guard let top = tops.min(by: { abs($0 - target) < abs($1 - target) }), abs(top - target) <= reach else {
            return target
        }
        return top
    }
}

/// Each earlier turn's top in the pager's content, kept out of SwiftUI's state: written when a turn is laid out, read
/// only when a scroll ends; a turn no longer laid out keeps where it was. Measured in the content itself, never as its
/// place in the view plus an offset read in another callback: the two drifted apart by a scroll frame, and the snap
/// stopped holding after the first pulls.
public final class ThreadTurnTops {
    private var tops: [UUID: Double] = [:]

    public init() {}

    public func place(_ turn: UUID, at top: Double) { tops[turn] = top }

    public var contentTops: [Double] { Array(tops.values) }
}
