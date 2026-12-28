import Foundation

/// Where his speech after a "Hey Life" wake ended, heard from the Pendant's live pages, frame by frame: the end of the
/// last frame of speech, once he spoke `spoken` past `after` and `quiet` follows. A frame is speech from
/// `SpokenAskState.speechLevel`; who decides that is `HeyLifeVoice`'s.
///
/// On a wake's first cut, `after` is `wake.start` (including the triggering page, so a short question mostly inside the
/// detector interval still ends). An early end is cheap, since his next words re-arm the ask (`next`). The phone cuts his
/// ask there (`Uploader.noteCut`), the server closes its block there, and the ask says "Transcribing"
/// (`SpokenAsks.speechEnded`).
public struct HeyLifeSpeechEnd: Sendable, Equatable {
    /// How long a quiet after his speech ends it. On 42 of his requests (20 to 22 Dec 2026) the longest pause inside one was
    /// 0.99 s in 41 of them: 1.2 s cuts the same 2 in two as 1.6 s and 2 s do, 0.8 s cuts 6.
    public static let quiet: TimeInterval = 1.2
    /// Silero's probability from which a frame is a voice (`HeyLifeVoice`): at 0.3 the end comes up to 0.4 s later.
    public static let voice: Float = 0.5
    /// How much loud speech makes an ask: a breath or the greeting's tail alone never triggers an early cut.
    public static let spoken: TimeInterval = 0.5
    /// One loudness frame: 100 ms, short enough for `quiet`, long enough to hold a syllable's energy.
    public static let frame: TimeInterval = 0.1
    /// A page starting this close to the last one's end follows it; past it, a page was dropped and its sound unknown.
    public static let joinTolerance: TimeInterval = 0.25
    /// Frame sums on the clock's large numbers round: a millisecond's slack keeps a whole quiet whole.
    static let slack: TimeInterval = 0.001

    private struct Span: Sendable, Equatable {
        var start: Date
        var end: Date
    }

    /// Speech counts after this: `wake.start` on the first cut, or the last cut when re-armed.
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
    /// Deduplicated time spans already heard (seeded chunks and live pages), merged in order.
    private var heardSpans: [Span] = []
    /// Said once: the end it reported.
    public private(set) var ended: Date?
    public init(after: Date) { self.after = after }

    /// Where his next speech end is heard from once he speaks on after this one (re-armed): after the end it said.
    public var next: HeyLifeSpeechEnd? { ended.map { HeyLifeSpeechEnd(after: $0) } }

    /// One live page or seeded chunk, starting at `start` on the capture clock, with each `frame`'s level (0 to 1,
    /// `level(of:)`), and optional exact `duration` when the last frame is partial. Chunks and pages may overlap or
    /// come out of order: covered intervals are skipped and nothing moves back. Returns where his speech ended, once.
    public mutating func heard(start: Date, levels: [Double], duration: TimeInterval? = nil) -> Date? {
        guard ended == nil, !levels.isEmpty else { return nil }
        let pageEnd = start.addingTimeInterval(duration ?? Double(levels.count) * Self.frame)
        guard pageEnd > start, !isSpanCovered(start: start, end: pageEnd) else { return nil }
        // A page missing before this one: what it held is unknown, so his speech may have gone on through it.
        if let heardThrough, start.timeIntervalSince(heardThrough) > Self.joinTolerance, start > after {
            gapEnd = max(gapEnd ?? start, start)
        }
        for (index, level) in levels.enumerated() where level >= SpokenAskState.speechLevel {
            let frameStart = start.addingTimeInterval(Double(index) * Self.frame)
            let frameEnd = min(start.addingTimeInterval(Double(index + 1) * Self.frame), pageEnd)
            let frameWidth = frameEnd.timeIntervalSince(frameStart)
            guard frameWidth > 0 else { continue }
            let mid = frameStart.addingTimeInterval(frameWidth / 2)
            guard !isCovered(mid) else { continue }
            guard frameEnd > after.addingTimeInterval(Self.slack) else { continue }
            loudFor += min(frameWidth, frameEnd.timeIntervalSince(after))
            lastLoud = max(lastLoud ?? frameEnd, frameEnd)
        }
        recordSpan(start: start, end: pageEnd)
        if let last = lastLoud, let gapEnd { lastLoud = max(last, gapEnd) }
        let through = max(heardThrough ?? pageEnd, pageEnd)
        heardThrough = through
        guard loudFor >= Self.spoken - Self.slack, let lastLoud,
            through.timeIntervalSince(lastLoud) >= Self.quiet - Self.slack
        else { return nil }
        ended = lastLoud
        return lastLoud
    }

    /// Whether enough loud speech followed `after` for `quiet` to end it.
    public var canEnd: Bool { loudFor >= Self.spoken - Self.slack }

    /// Advances silence to `at` when the pendant's firmware VAD pauses BLE page streaming after speech ends.
    /// Returns `lastLoud` once `quiet` has elapsed past `lastLoud`, without marking `heardSpans` so any late
    /// arriving BLE page for that span still merges cleanly.
    public mutating func silenceElapsed(to at: Date) -> Date? {
        guard ended == nil, canEnd, let lastLoud,
            at.timeIntervalSince(lastLoud) >= Self.quiet - Self.slack
        else { return nil }
        ended = lastLoud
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
