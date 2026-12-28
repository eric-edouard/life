import Foundation

/// How one "Hey Life" wake's request ended, in numbers only, to tune `HeyLifeSpeechEnd` live: where and when it first
/// ended, or ended for good, by what (`By`), and whether he spoke again within `resumeWithin` of it. Fed every live page of the
/// wake, whatever its ask's phase; logged once as `hey_life.turn_end` (`fields`). Never words or audio.
public struct HeyLifeTurnRecord: Sendable, Equatable {
    /// Speech this soon after an end means he was not done.
    public static let resumeWithin: TimeInterval = 15
    /// The loud frames kept for resumes: 3 minutes of speech, past an ask's two.
    static let loudKept = 1_800

    private struct Span: Sendable, Equatable {
        var start: Date
        var end: Date
    }

    /// What ended it: `HeyLifeSpeechEnd.quiet` heard on live pages, the Pendant sending no more of them, his turning to
    /// something else (`HeyLifeRequestEnd`), or the listening time running out.
    public enum By: String, Sendable {
        case quiet
        case pagesStopped = "pages_stopped"
        case over
        case limit

        /// Nothing he says later joins the ask.
        var isFinal: Bool { self == .over || self == .limit }
    }

    /// The wake's end, from which every instant here is counted.
    public let after: Date
    /// His speech's end as the first end said it, when that end was decided, and by what.
    public private(set) var speechEnd: Date?
    public private(set) var decidedAt: Date?
    public private(set) var by: By?
    /// The ends said: a re-armed ask ends again.
    public private(set) var ends = 0
    private var heardThrough: Date?
    private var heardSpans: [Span] = []
    /// Each loud frame's start after `after`, to find when he spoke again.
    private var loudStarts: [Date] = []

    public init(after: Date) { self.after = after }

    /// Heard `resumeWithin` past the first end: nothing left to learn.
    public var isDone: Bool {
        guard let decidedAt, let heardThrough else { return false }
        return heardThrough >= decidedAt.addingTimeInterval(Self.resumeWithin)
    }

    /// One live page or seeded chunk of the wake, `HeyLifeSpeechEnd.frame` per level; overlapping spans count once.
    public mutating func heard(start: Date, levels: [Double], duration: TimeInterval? = nil) {
        guard !levels.isEmpty else { return }
        let pageEnd = start.addingTimeInterval(duration ?? Double(levels.count) * HeyLifeSpeechEnd.frame)
        guard pageEnd > start, !isSpanCovered(start: start, end: pageEnd) else { return }
        for (index, level) in levels.enumerated() where level >= SpokenAskState.speechLevel {
            let frameStart = start.addingTimeInterval(Double(index) * HeyLifeSpeechEnd.frame)
            let frameEnd = min(start.addingTimeInterval(Double(index + 1) * HeyLifeSpeechEnd.frame), pageEnd)
            let width = frameEnd.timeIntervalSince(frameStart)
            guard width > 0 else { continue }
            let mid = frameStart.addingTimeInterval(width / 2)
            guard !isCovered(mid), frameEnd > after.addingTimeInterval(HeyLifeSpeechEnd.slack),
                loudStarts.count < Self.loudKept
            else { continue }
            loudStarts.append(frameStart)
        }
        recordSpan(start: start, end: pageEnd)
        heardThrough = max(heardThrough ?? pageEnd, pageEnd)
    }

    /// His speech ended at `speechEnd`, decided at `decidedAt`: the first end is the ask's, unless one for good follows.
    public mutating func ended(speechEnd: Date, decidedAt: Date, by: By) {
        ends += 1
        guard self.speechEnd == nil || by.isFinal else { return }
        self.speechEnd = speechEnd
        self.decidedAt = decidedAt
        self.by = by
    }

    /// The wake in numbers, milliseconds after its end (`after`): `by` what ended it, `end_ms` where his speech
    /// ended, `decided_ms` when, and whether he spoke again within `resumeWithin` of that (`resumed`, 1 or 0, only once
    /// heard that far; `resumed_in_ms` how soon).
    public var fields: [String: String] {
        func ms(_ date: Date) -> String { "\(Int((date.timeIntervalSince(after) * 1000).rounded()))" }
        func millis(_ span: TimeInterval) -> String { "\(Int((span * 1000).rounded()))" }
        var out = ["ends": "\(ends)"]
        if let heardThrough { out["heard_ms"] = ms(heardThrough) }
        if let speechEnd, let decidedAt, let by {
            out["by"] = by.rawValue
            out["end_ms"] = ms(speechEnd)
            out["decided_ms"] = ms(decidedAt)
            if !by.isFinal { out["quiet_ms"] = millis(decidedAt.timeIntervalSince(speechEnd)) }
            if let resumed = loudStarts.filter({ $0 >= decidedAt }).min(),
                resumed.timeIntervalSince(decidedAt) <= Self.resumeWithin
            {
                out["resumed"] = "1"
                out["resumed_in_ms"] = millis(resumed.timeIntervalSince(decidedAt))
            } else if let heardThrough, heardThrough >= decidedAt.addingTimeInterval(Self.resumeWithin) {
                out["resumed"] = "0"
            }
        }
        return out
    }

    private func isSpanCovered(start: Date, end: Date) -> Bool {
        let slack = HeyLifeSpeechEnd.slack
        return heardSpans.contains {
            start >= $0.start.addingTimeInterval(-slack) && end <= $0.end.addingTimeInterval(slack)
        }
    }

    private func isCovered(_ instant: Date) -> Bool {
        let slack = HeyLifeSpeechEnd.slack
        return heardSpans.contains {
            instant >= $0.start.addingTimeInterval(-slack) && instant <= $0.end.addingTimeInterval(slack)
        }
    }

    private mutating func recordSpan(start: Date, end: Date) {
        let slack = HeyLifeSpeechEnd.slack
        heardSpans.append(Span(start: start, end: end))
        heardSpans.sort { $0.start < $1.start }
        var merged: [Span] = []
        for span in heardSpans {
            if let last = merged.last, span.start <= last.end.addingTimeInterval(slack) {
                merged[merged.count - 1].end = max(last.end, span.end)
            } else {
                merged.append(span)
            }
        }
        heardSpans = merged
    }
}
