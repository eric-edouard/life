import Foundation

/// How one "Hey Life" wake's ask ended, in numbers only, to tune `HeyLifeSpeechEnd` live: which rule ended it first
/// (Smart Turn after `HeyLifeSpeechEnd.quickQuiet`, or the plain `quiet`), Smart Turn's answers (probability, quiet,
/// latency), and whether he spoke again within `resumeWithin` of the end. Fed every live page of the wake, whatever its
/// ask's phase; logged once as `hey_life.turn_end` (`fields`). Never words or audio.
public struct HeyLifeTurnRecord: Sendable, Equatable {
    /// Speech this soon after an end means he was not done.
    public static let resumeWithin: TimeInterval = 15
    /// The answers kept in full; later ones only count.
    public static let answersKept = 40
    /// The loud frames kept for resumes: 3 minutes of speech, past an ask's two.
    static let loudKept = 1_800

    private struct Span: Sendable, Equatable {
        var start: Date
        var end: Date
    }

    /// One answer of Smart Turn: the ask's quiet, its probability and how long it took.
    public struct Answer: Sendable, Equatable {
        public let quiet: TimeInterval
        public let probability: Float
        public let latency: TimeInterval
    }

    /// The wake's end, from which every instant here is counted.
    public let after: Date
    /// His speech's end as the first end said it, when that end was decided, and by which rule.
    public private(set) var speechEnd: Date?
    public private(set) var decidedAt: Date?
    public private(set) var bySmartTurn = false
    /// Smart Turn's answer that ended it.
    private var endingAnswer: Answer?
    /// The ends said: a re-armed ask ends again.
    public private(set) var ends = 0
    public private(set) var answers: [Answer] = []
    public private(set) var answerCount = 0
    /// Asks Smart Turn could not answer (not loaded, failed): the plain `quiet` ended those pauses.
    public private(set) var missed = 0
    private var latencyTotal: TimeInterval = 0
    private var latencyMax: TimeInterval = 0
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
        for (index, level) in levels.enumerated() where level >= HeyLifeState.speechLevel {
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

    /// Smart Turn's answer to `ask` (nil: it could not answer) after `latency`; `ended` when that answer ended it.
    public mutating func answered(
        _ ask: HeyLifeSpeechEnd.Ask, probability: Float?, latency: TimeInterval, ended: Bool
    ) {
        guard let probability else {
            missed += 1
            return
        }
        let answer = Answer(quiet: ask.quiet, probability: probability, latency: latency)
        answerCount += 1
        latencyTotal += latency
        latencyMax = max(latencyMax, latency)
        if answers.count < Self.answersKept { answers.append(answer) }
        guard ended else { return }
        self.ended(speechEnd: ask.speechEnd, decidedAt: ask.at, bySmartTurn: true)
        if bySmartTurn, endingAnswer == nil { endingAnswer = answer }
    }

    /// His speech ended at `speechEnd`, decided at `decidedAt`: only the first end is the ask's.
    public mutating func ended(speechEnd: Date, decidedAt: Date, bySmartTurn: Bool) {
        ends += 1
        guard self.speechEnd == nil else { return }
        self.speechEnd = speechEnd
        self.decidedAt = decidedAt
        self.bySmartTurn = bySmartTurn
    }

    /// The wake in numbers, milliseconds after its end (`after`): `by_smart_turn` 1 or 0, `end_ms` where his speech
    /// ended, `decided_ms` when, and whether he spoke again within `resumeWithin` of that (`resumed`, 1 or 0, only once
    /// heard that far; `resumed_in_ms` how soon).
    public var fields: [String: String] {
        func ms(_ date: Date) -> String { "\(Int((date.timeIntervalSince(after) * 1000).rounded()))" }
        func millis(_ span: TimeInterval) -> String { "\(Int((span * 1000).rounded()))" }
        var out: [String: String] = [
            "answers": "\(answerCount)", "missed": "\(missed)", "ends": "\(ends)",
            "quick_quiet_ms": millis(HeyLifeSpeechEnd.quickQuiet),
            "complete": String(format: "%.2f", HeyLifeSpeechEnd.complete),
        ]
        if let heardThrough { out["heard_ms"] = ms(heardThrough) }
        if let speechEnd, let decidedAt {
            out["by_smart_turn"] = bySmartTurn ? "1" : "0"
            out["end_ms"] = ms(speechEnd)
            out["decided_ms"] = ms(decidedAt)
            out["quiet_ms"] = millis(decidedAt.timeIntervalSince(speechEnd))
            if let resumed = loudStarts.filter({ $0 >= decidedAt }).min(),
                resumed.timeIntervalSince(decidedAt) <= Self.resumeWithin
            {
                out["resumed"] = "1"
                out["resumed_in_ms"] = millis(resumed.timeIntervalSince(decidedAt))
            } else if let heardThrough, heardThrough >= decidedAt.addingTimeInterval(Self.resumeWithin) {
                out["resumed"] = "0"
            }
        }
        if let endingAnswer {
            out["p"] = String(format: "%.3f", endingAnswer.probability)
            out["latency_ms"] = String(format: "%.1f", endingAnswer.latency * 1000)
        }
        if answerCount > 0 {
            out["latency_avg_ms"] = String(format: "%.1f", latencyTotal / Double(answerCount) * 1000)
            out["latency_max_ms"] = String(format: "%.1f", latencyMax * 1000)
            out["answers_p"] = answers.map { String(format: "%.3f", $0.probability) }.joined(separator: ",")
            out["answers_quiet_ms"] = answers.map { millis($0.quiet) }.joined(separator: ",")
            out["answers_latency_ms"] = answers.map { String(format: "%.1f", $0.latency * 1000) }.joined(separator: ",")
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
