import Foundation

/// A thread turn's parts: his question's size by its length, and where a release settles in earlier turns' pager.
public enum ThreadTurns {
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
