import Foundation

/// Where his speech after a "Hey Life" wake ended, heard from the Pendant's live pages' loudness, frame by frame: the
/// end of the last loud frame after the wake's end, once `quiet` of quiet follows it. A guess from loudness alone, like
/// `HeyLifeState.speechLevel`: the phone cuts his ask there (`Uploader.noteCut`), the server closes its block there,
/// and the ask says "Transcribing" (`HeyLifeAsks.speechEnded`).
public struct HeyLifeSpeechEnd: Sendable, Equatable {
    /// How long a quiet after his speech ends it: the 1 s his kept speech is padded with. A fragment's last page must
    /// reach that padding anyway, so waiting the whole second for the quiet costs nothing over a shorter wait (the page
    /// that proves it is the one that ends the fragment), and a pause under a second, between words or to think,
    /// never cuts his ask.
    public static let quiet: TimeInterval = 1.0
    /// One loudness frame: 100 ms, short enough for `quiet`, long enough to hold a syllable's energy.
    public static let frame: TimeInterval = 0.1
    /// A page starting this close to the last one's end follows it; past it, a page was dropped and its sound unknown.
    static let joinTolerance: TimeInterval = 0.25

    /// His speech counts only after this: the wake's end, the greeting before it.
    public let after: Date
    /// The end of the newest loud frame after `after`; nil until he speaks.
    public private(set) var lastLoud: Date?
    /// The end of the last page heard.
    private var heardThrough: Date?
    /// Said once: the end it reported.
    public private(set) var ended: Date?

    public init(after: Date) { self.after = after }

    /// One live page, starting at `start` on the capture clock, with each `frame`'s level (0 to 1,
    /// `level(of:)`). Returns where his speech ended, once only.
    public mutating func heard(start: Date, levels: [Double]) -> Date? {
        guard ended == nil else { return nil }
        // A page missing before this one: what it held is unknown, so his speech may have gone on through it.
        if let heardThrough, lastLoud != nil, start.timeIntervalSince(heardThrough) > Self.joinTolerance {
            lastLoud = max(lastLoud ?? start, start)
        }
        for (index, level) in levels.enumerated() {
            let end = start.addingTimeInterval(Double(index + 1) * Self.frame)
            if end > after, level >= HeyLifeState.speechLevel { lastLoud = end }
        }
        let pageEnd = start.addingTimeInterval(Double(levels.count) * Self.frame)
        heardThrough = max(heardThrough ?? pageEnd, pageEnd)
        guard let lastLoud, pageEnd.timeIntervalSince(lastLoud) >= Self.quiet else { return nil }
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
