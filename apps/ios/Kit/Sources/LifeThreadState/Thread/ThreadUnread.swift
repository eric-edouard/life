import Foundation
import LifeWire

/// What Life said since he last read the thread on this phone (`LifeThread.readThrough`).
extension ThreadTimeline {
    public struct Unread: Equatable, Sendable {
        /// The oldest unread line, and where it stands in `lines`.
        public let first: UUID
        public let index: Int
        /// When Life said it.
        public let since: Date
        public let count: Int
    }

    public func unread(after readThrough: Date) -> Unread? {
        let unread = lines.enumerated().compactMap { index, line in
            line.lifeSpokeAt.flatMap { $0 > readThrough ? (index: index, id: line.turnID, at: $0) : nil }
        }
        return unread.first.map { Unread(first: $0.id, index: $0.index, since: $0.at, count: unread.count) }
    }

    /// When Life last said something.
    public var lifeLastSpokeAt: Date? { lines.compactMap(\.lifeSpokeAt).max() }
}

extension ThreadTimeline.Line {
    /// When Life said this line's words: nil while it says nothing, for an ask that failed, and for what he already settled.
    var lifeSpokeAt: Date? {
        switch self {
        case .turn(let turn, _, _, _):
            if let reminder = turn.entry.reminder { return reminder.state == .waiting ? turn.entry.at : nil }
            guard let response = turn.response, response.phase == .answered, response.answer?.isEmpty == false
            else { return nil }
            return response.answeredAt ?? response.at
        // One under the answer that names it is part of that answer.
        case .request(let ask, _, _, let isIndependent):
            return isIndependent && ask.state == .needsYou ? ask.at : nil
        case .spokenWake: return nil
        }
    }
}
