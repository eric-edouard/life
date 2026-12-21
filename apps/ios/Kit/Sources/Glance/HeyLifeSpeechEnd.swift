import Foundation

/// Where his speech after a "Hey Life" wake ended, heard from the Pendant's live pages' loudness, frame by frame: the
/// end of the last loud frame after the wake's end, once he spoke `spoken` past it and either `quiet` of quiet follows,
/// or `quickQuiet` does and Smart Turn, an end-of-turn model, calls his turn `complete` (each quiet frame from
/// `quickQuiet` is an `Ask` for it, answered through `decided`). Loudness is a guess, like `HeyLifeState.speechLevel`;
/// an early end is cheap, since his next words re-arm the ask (`next`). The phone cuts his ask there
/// (`Uploader.noteCut`), the server closes its block there, and the ask says "Transcribing" (`HeyLifeAsks.speechEnded`).
public struct HeyLifeSpeechEnd: Sendable, Equatable {
    /// How long a quiet after his speech ends it: the voice server's own wake pause (`WAKE_PAUSE_MS`), so a thinking
    /// pause ("remind me to… call the bank") never cuts his ask in two.
    public static let quiet: TimeInterval = 2.0
    /// How long a quiet ends his speech when Smart Turn says his turn is complete. 1 s, not 0.6 s: on his past asks
    /// (`scripts/voice/score-smart-turn.py`, 21 Dec 2026) 0.6 s split 28% of them, he spoke on within a second; 1 s,
    /// 12.5%; no threshold alone got under 15%.
    public static let quickQuiet: TimeInterval = 1.0
    /// Smart Turn's probability that counts as a complete turn: above its own 0.5, to start conservative.
    public static let complete: Float = 0.7
    /// How much loud speech past the wake's end makes an ask: a breath or the greeting's tail alone never ends one.
    public static let spoken: TimeInterval = 0.5
    /// One loudness frame: 100 ms, short enough for `quiet`, long enough to hold a syllable's energy.
    public static let frame: TimeInterval = 0.1
    /// A page starting this close to the last one's end follows it; past it, a page was dropped and its sound unknown.
    static let joinTolerance: TimeInterval = 0.25
    /// Frame sums on the clock's large numbers round: a millisecond's slack keeps a whole quiet whole.
    static let slack: TimeInterval = 0.001

    /// His speech counts only after this: the wake's end, the greeting before it.
    public let after: Date
    /// The end of the newest loud frame after `after`; nil until he speaks.
    public private(set) var lastLoud: Date?
    /// How long the loud frames after `after` last, together.
    public private(set) var loudFor: TimeInterval = 0
    /// The end of the newest page heard.
    private var heardThrough: Date?
    /// Where a page missing before a later one ends, at the latest: his speech may have gone on through it, so his
    /// last loud instant is never before it (applied once he has spoken).
    private var gapEnd: Date?
    /// The pages heard, by their start in milliseconds: a page heard twice counts once.
    private var heardStarts: Set<Int64> = []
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

    public init(after: Date) { self.after = after }

    /// Where his next speech end is heard from once he speaks on after this one (re-armed): after the end it said.
    public var next: HeyLifeSpeechEnd? { ended.map(HeyLifeSpeechEnd.init(after:)) }

    /// One live page, starting at `start` on the capture clock, with each `frame`'s level (0 to 1,
    /// `level(of:)`). Pages may come out of order: nothing moves back. Returns where his speech ended, once only.
    public mutating func heard(start: Date, levels: [Double]) -> Date? {
        asks = []
        guard ended == nil, heardStarts.insert(Int64((start.timeIntervalSince1970 * 1000).rounded())).inserted
        else { return nil }
        let pageEnd = start.addingTimeInterval(Double(levels.count) * Self.frame)
        // A page older than what was heard: its quiet is no pause now.
        let isLate = heardThrough.map { start < $0.addingTimeInterval(-Self.frame / 2) } ?? false
        // A page missing before this one: what it held is unknown, so his speech may have gone on through it.
        if let heardThrough, start.timeIntervalSince(heardThrough) > Self.joinTolerance, start > after {
            gapEnd = max(gapEnd ?? start, start)
        }
        // His last loud instant as each frame ends, the gap's end counted as his speech.
        var running = lastLoud.map { last in gapEnd.map { max(last, $0) } ?? last }
        for (index, level) in levels.enumerated() {
            let end = start.addingTimeInterval(Double(index + 1) * Self.frame)
            guard end > after else { continue }
            if level >= HeyLifeState.speechLevel {
                loudFor += Self.frame
                lastLoud = max(lastLoud ?? end, end)
                running = max(running ?? end, end)
                continue
            }
            guard !isLate, let running, loudFor >= Self.spoken - Self.frame / 2 else { continue }
            let quiet = end.timeIntervalSince(running)
            if quiet >= Self.quickQuiet - Self.slack, quiet < Self.quiet - Self.slack {
                asks.append(Ask(at: end, quiet: quiet, speechEnd: running))
            }
        }
        if let last = lastLoud, let gapEnd { lastLoud = max(last, gapEnd) }
        let through = max(heardThrough ?? pageEnd, pageEnd)
        heardThrough = through
        guard loudFor >= Self.spoken - Self.frame / 2, let lastLoud,
            through.timeIntervalSince(lastLoud) >= Self.quiet - Self.slack
        else { return nil }
        ended = lastLoud
        asks = []
        return lastLoud
    }

    /// Smart Turn's `probability` that his turn was complete at `ask`. Returns where his speech ended, once only: when
    /// it says complete, nothing ended it yet, and he has not spoken since the ask.
    public mutating func decided(_ ask: Ask, probability: Float) -> Date? {
        guard ended == nil, probability >= Self.complete, ask.quiet >= Self.quickQuiet - Self.slack,
            lastLoud == ask.speechEnd
        else { return nil }
        ended = ask.speechEnd
        endedBySmartTurn = true
        return ask.speechEnd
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
