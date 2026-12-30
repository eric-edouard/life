import Foundation
import Synchronization

/// When the phone's own microphone listened for a live conversation. What the pendant heard at those times was said to
/// that conversation, so it goes to no other ask; it is still recorded. By time, not by "now": words that ended before the
/// microphone opened stay the pendant's.
public final class LiveVoiceHearing: Sendable {
    /// Longer than any audio still being checked.
    private static let kept: TimeInterval = 600
    private let spans = Mutex<[(from: Date, to: Date?)]>([])

    public init() {}

    func opened(at now: Date) {
        spans.withLock { spans in
            spans.removeAll { $0.to.map { now.timeIntervalSince($0) > Self.kept } ?? true }
            spans.append((now, nil))
        }
    }

    func closed(at now: Date) {
        spans.withLock { spans in
            guard let last = spans.indices.last, spans[last].to == nil else { return }
            spans[last].to = max(now, spans[last].from)
        }
    }

    /// The parts of `range` it listened in.
    public func ranges(overlapping range: Range<Date>) -> [Range<Date>] {
        spans.withLock { spans in
            spans.compactMap { span in
                let (from, to) = (max(span.from, range.lowerBound), min(span.to ?? .distantFuture, range.upperBound))
                return from < to ? from..<to : nil
            }
        }
    }

    public func overlaps(_ range: Range<Date>) -> Bool { !ranges(overlapping: range).isEmpty }
}
