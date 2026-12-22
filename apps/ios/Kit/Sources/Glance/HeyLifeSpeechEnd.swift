import Foundation

/// Where his speech after a "Hey Life" wake ended, heard from the Pendant's live pages' loudness, frame by frame: the
/// end of the last loud frame, once he spoke `spoken` past `after` and `quiet` (1.6 s) of quiet follows, or once he spoke
/// `spoken` past `quickAfter` and `quickQuiet` (1 s) follows with Smart Turn calling his turn `complete` (each quiet
/// frame from `quickQuiet` is an `Ask` for it, answered through `decided`).
///
/// On a wake's first cut, `after` is `wake.start` (including the triggering page, so a short question mostly inside the
/// detector interval still cuts at 1.6 s) while `quickAfter` is `wake.end` (so a greeting plus pause never cuts early at
/// 1 s). Re-armed (`next`), both start at the last cut. Loudness is a guess, like `HeyLifeState.speechLevel`; an early
/// end is cheap, since his next words re-arm the ask (`next`). The phone cuts his ask there (`Uploader.noteCut`), the
/// server closes its block there, and the ask says "Transcribing" (`HeyLifeAsks.speechEnded`).
public struct HeyLifeSpeechEnd: Sendable, Equatable {
    /// How long a quiet after his speech ends it: 1.6 s (tighter than the voice server's 2 s `WAKE_PAUSE_MS`), so a
    /// thinking pause ("remind me to… call the bank") rarely cuts his ask in two.
    public static let quiet: TimeInterval = 1.6
    /// How long a quiet ends his speech when Smart Turn says his turn is complete. 1 s, not 0.6 s: on his past asks
    /// (`scripts/voice/score-smart-turn.py`, 21 Dec 2026) 0.6 s split 28% of them, he spoke on within a second; 1 s,
    /// 12.5%; no threshold alone got under 15%.
    public static let quickQuiet: TimeInterval = 1.0
    /// Smart Turn's probability that counts as a complete turn: above its own 0.5, to start conservative.
    public static let complete: Float = 0.7
    /// How much loud speech makes an ask: a breath or the greeting's tail alone never triggers an early cut.
    public static let spoken: TimeInterval = 0.5
    /// One loudness frame: 100 ms, short enough for `quiet`, long enough to hold a syllable's energy.
    public static let frame: TimeInterval = 0.1
    /// A page starting this close to the last one's end follows it; past it, a page was dropped and its sound unknown.
    static let joinTolerance: TimeInterval = 0.25
    /// Frame sums on the clock's large numbers round: a millisecond's slack keeps a whole quiet whole.
    static let slack: TimeInterval = 0.001

    private struct Span: Sendable, Equatable {
        var start: Date
        var end: Date
    }

    /// Speech counts toward the plain `quiet` cut after this: `wake.start` on the first cut, or the last cut when
    /// re-armed.
    public let after: Date
    /// Speech counts toward Smart Turn's early `quickQuiet` cut only after this: `wake.end` on the first cut, or
    /// `after` when re-armed.
    public let quickAfter: Date
    /// The end of the newest loud frame after `after`; nil until he speaks.
    public private(set) var lastLoud: Date?
    /// How long the loud frames after `after` last, together.
    public private(set) var loudFor: TimeInterval = 0
    /// How long the loud frames after `quickAfter` last, together.
    public private(set) var quickLoudFor: TimeInterval = 0
    /// The end of the newest page heard.
    private var heardThrough: Date?
    /// Where a page missing before a later one ends, at the latest: his speech may have gone on through it, so his
    /// last loud instant is never before it (applied once he has spoken).
    private var gapEnd: Date?
    /// Deduplicated time spans already heard (seeded chunks and live pages), merged in order.
    private var heardSpans: [Span] = []
    /// Said once: the end it reported.
    public private(set) var ended: Date?
    /// Whether Smart Turn ended it, not the plain `quiet`.
    public private(set) var endedBySmartTurn = false
    /// What the newest page asks Smart Turn: each quiet frame's end from `quickQuiet` of quiet up to `quiet`.
    public private(set) var asks: [Ask] = []

    /// One question to Smart Turn: his turn's audio up to `at`, `quiet` past `speechEnd`, his last loud instant then.
    public struct Ask: Sendable, Equatable {
        public let at: Date
        public let quiet: TimeInterval
        public let speechEnd: Date

        public init(at: Date, quiet: TimeInterval, speechEnd: Date) {
            self.at = at
            self.quiet = quiet
            self.speechEnd = speechEnd
        }
    }

    public init(after: Date, quickAfter: Date? = nil) {
        self.after = after
        self.quickAfter = max(after, quickAfter ?? after)
    }

    /// Where his next speech end is heard from once he speaks on after this one (re-armed): after the end it said,
    /// for both the plain 1.6 s rule and Smart Turn's 1 s rule.
    public var next: HeyLifeSpeechEnd? { ended.map { HeyLifeSpeechEnd(after: $0) } }

    /// One live page or seeded chunk, starting at `start` on the capture clock, with each `frame`'s level (0 to 1,
    /// `level(of:)`), and optional exact `duration` when the last frame is partial. Chunks and pages may overlap or
    /// come out of order: covered intervals are skipped and nothing moves back. Returns where his speech ended, once.
    public mutating func heard(start: Date, levels: [Double], duration: TimeInterval? = nil) -> Date? {
        asks = []
        guard ended == nil, !levels.isEmpty else { return nil }
        let pageEnd = start.addingTimeInterval(duration ?? Double(levels.count) * Self.frame)
        guard pageEnd > start, !isSpanCovered(start: start, end: pageEnd) else { return nil }
        // A page missing before this one: what it held is unknown, so his speech may have gone on through it.
        if let heardThrough, start.timeIntervalSince(heardThrough) > Self.joinTolerance, start > after {
            gapEnd = max(gapEnd ?? start, start)
        }
        // His last loud instant as each frame ends, the gap's end counted as his speech.
        var running = lastLoud.map { last in gapEnd.map { max(last, $0) } ?? last }
        for (index, level) in levels.enumerated() {
            let frameStart = start.addingTimeInterval(Double(index) * Self.frame)
            let frameEnd = min(start.addingTimeInterval(Double(index + 1) * Self.frame), pageEnd)
            let frameWidth = frameEnd.timeIntervalSince(frameStart)
            guard frameWidth > 0 else { continue }
            let mid = frameStart.addingTimeInterval(frameWidth / 2)
            guard !isCovered(mid) else { continue }
            guard frameEnd > after.addingTimeInterval(Self.slack) else { continue }
            if level >= HeyLifeState.speechLevel {
                loudFor += min(frameWidth, frameEnd.timeIntervalSince(after))
                if frameEnd > quickAfter.addingTimeInterval(Self.slack) {
                    quickLoudFor += min(frameWidth, frameEnd.timeIntervalSince(quickAfter))
                }
                lastLoud = max(lastLoud ?? frameEnd, frameEnd)
                running = max(running ?? frameEnd, frameEnd)
                continue
            }
            // A frame older than what was already heard: its quiet is no pause now.
            let isLate = heardThrough.map { frameEnd <= $0.addingTimeInterval(Self.slack) } ?? false
            guard !isLate, let running, quickLoudFor >= Self.spoken - Self.slack else { continue }
            let quiet = frameEnd.timeIntervalSince(running)
            if quiet >= Self.quickQuiet - Self.slack, quiet < Self.quiet - Self.slack {
                asks.append(Ask(at: frameEnd, quiet: quiet, speechEnd: running))
            }
        }
        recordSpan(start: start, end: pageEnd)
        if let last = lastLoud, let gapEnd { lastLoud = max(last, gapEnd) }
        let through = max(heardThrough ?? pageEnd, pageEnd)
        heardThrough = through
        guard loudFor >= Self.spoken - Self.slack, let lastLoud,
            through.timeIntervalSince(lastLoud) >= Self.quiet - Self.slack
        else { return nil }
        ended = lastLoud
        asks = []
        return lastLoud
    }

    /// Smart Turn's `probability` that his turn was complete at `ask`. Returns where his speech ended, once only: when
    /// it says complete, nothing ended it yet, enough speech followed `quickAfter`, and he has not spoken since.
    public mutating func decided(_ ask: Ask, probability: Float) -> Date? {
        guard ended == nil, probability >= Self.complete, ask.quiet >= Self.quickQuiet - Self.slack,
            quickLoudFor >= Self.spoken - Self.slack, lastLoud == ask.speechEnd
        else { return nil }
        ended = ask.speechEnd
        endedBySmartTurn = true
        return ask.speechEnd
    }

    /// Whether enough loud speech followed `after` for a plain-quiet cut to fire.
    public var canEnd: Bool { loudFor >= Self.spoken - Self.slack }
    /// Whether enough loud speech followed `quickAfter` for Smart Turn to be asked.
    public var canAskSmartTurn: Bool { quickLoudFor >= Self.spoken - Self.slack }

    /// Advances silence to `at` when the pendant's firmware VAD pauses BLE page streaming after speech ends.
    /// Returns `lastLoud` once `quiet` (1.6 s) has elapsed past `lastLoud`, without marking `heardSpans` so any late
    /// arriving BLE page for that span still merges cleanly.
    public mutating func silenceElapsed(to at: Date) -> Date? {
        guard ended == nil, canEnd, let lastLoud,
            at.timeIntervalSince(lastLoud) >= Self.quiet - Self.slack
        else { return nil }
        ended = lastLoud
        asks = []
        return lastLoud
    }

    private func isSpanCovered(start: Date, end: Date) -> Bool {
        heardSpans.contains {
            start >= $0.start.addingTimeInterval(-Self.slack) && end <= $0.end.addingTimeInterval(Self.slack)
        }
    }

    private func isCovered(_ instant: Date) -> Bool {
        heardSpans.contains {
            instant >= $0.start.addingTimeInterval(-Self.slack) && instant <= $0.end.addingTimeInterval(Self.slack)
        }
    }

    private mutating func recordSpan(start: Date, end: Date) {
        heardSpans.append(Span(start: start, end: end))
        heardSpans.sort { $0.start < $1.start }
        var merged: [Span] = []
        for span in heardSpans {
            if let last = merged.last, span.start <= last.end.addingTimeInterval(Self.slack) {
                merged[merged.count - 1].end = max(last.end, span.end)
            } else {
                merged.append(span)
            }
        }
        heardSpans = merged
    }

    /// The level of each `frame` of `pcm` at `sampleRate`, as `level(of:)` reads it; a last partial frame counts.
    public static func levels(of pcm: [Int16], sampleRate: Int) -> [Double] {
        let size = max(1, Int(Double(sampleRate) * frame))
        return stride(from: 0, to: pcm.count, by: size).map { level(of: pcm[$0..<min($0 + size, pcm.count)]) }
    }

    /// Loudness, 0 to 1: the RMS from -60 dBFS (a quiet room, 0) to -15 dBFS (close speech, 1).
    public static func level(of pcm: some Collection<Int16>) -> Double {
        guard !pcm.isEmpty else { return 0 }
        let power = pcm.reduce(0.0) { $0 + Double($1) * Double($1) } / Double(pcm.count)
        let decibels = 10 * log10(max(power, 1) / (32768.0 * 32768.0))
        return min(max((decibels + 60) / 45, 0), 1)
    }
}
