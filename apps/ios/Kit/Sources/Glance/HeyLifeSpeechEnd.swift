import Foundation

/// Where his speech after a "Hey Life" wake ended, heard from the Pendant's live pages' loudness, frame by frame: the
/// end of the last loud frame after the wake's end, once he spoke `spoken` past it and `quiet` of quiet follows. A
/// guess from loudness alone, like `HeyLifeState.speechLevel`: the phone cuts his ask there (`Uploader.noteCut`), the
/// server closes its block there, and the ask says "Transcribing" (`HeyLifeAsks.speechEnded`).
public struct HeyLifeSpeechEnd: Sendable, Equatable {
    /// How long a quiet after his speech ends it: the voice server's own wake pause (`WAKE_PAUSE_MS`), so a thinking
    /// pause ("remind me to… call the bank") never cuts his ask in two.
    public static let quiet: TimeInterval = 2.0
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

    public init(after: Date) { self.after = after }

    /// Where his next speech end is heard from once he speaks on after this one (re-armed): after the end it said.
    public var next: HeyLifeSpeechEnd? { ended.map(HeyLifeSpeechEnd.init(after:)) }

    /// One live page, starting at `start` on the capture clock, with each `frame`'s level (0 to 1,
    /// `level(of:)`). Pages may come out of order: nothing moves back. Returns where his speech ended, once only.
    public mutating func heard(start: Date, levels: [Double]) -> Date? {
        guard ended == nil, heardStarts.insert(Int64((start.timeIntervalSince1970 * 1000).rounded())).inserted
        else { return nil }
        let pageEnd = start.addingTimeInterval(Double(levels.count) * Self.frame)
        // A page missing before this one: what it held is unknown, so his speech may have gone on through it.
        if let heardThrough, start.timeIntervalSince(heardThrough) > Self.joinTolerance, start > after {
            gapEnd = max(gapEnd ?? start, start)
        }
        for (index, level) in levels.enumerated() where level >= HeyLifeState.speechLevel {
            let end = start.addingTimeInterval(Double(index + 1) * Self.frame)
            guard end > after else { continue }
            loudFor += Self.frame
            lastLoud = max(lastLoud ?? end, end)
        }
        if let last = lastLoud, let gapEnd { lastLoud = max(last, gapEnd) }
        let through = max(heardThrough ?? pageEnd, pageEnd)
        heardThrough = through
        guard loudFor >= Self.spoken - Self.frame / 2, let lastLoud,
            through.timeIntervalSince(lastLoud) >= Self.quiet - Self.slack
        else { return nil }
        ended = lastLoud
        return lastLoud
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
