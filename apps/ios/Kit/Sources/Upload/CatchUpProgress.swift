import Foundation

/// How a catch-up moves along: the first amount known is where it started, and the pace it shrinks at over the last
/// few minutes gives a rough time left. The Pendant screen keeps one per connection (`CaptureStore.catchUp`), the
/// Replace sheet one per "Upload first".
public struct CatchUpProgress: Sendable, Equatable {
    struct Sample: Sendable, Equatable {
        var at: Date
        var left: Double
    }

    /// Seconds left when an amount was first known; `nil` until then.
    public private(set) var baseline: Double?
    /// Seconds left now, as last observed.
    public private(set) var left: Double?
    /// The amounts seen within `window`, oldest first.
    private(set) var samples: [Sample] = []
    /// When the amount last went down.
    private(set) var lastDrop: Date?

    /// The pace is read over this much of the recent past, so it follows a change of speed without jumping on one
    /// burst of pages.
    public static let window: TimeInterval = 300
    /// No time is shown before the amount has gone down over at least this long.
    public static let minimumSpan: TimeInterval = 60
    /// Nothing went down for this long: a stall, so no time is shown until it moves again.
    public static let stallAfter: TimeInterval = 90
    /// Longer than this is no estimate worth showing.
    public static let longest: TimeInterval = 48 * 3_600

    public init() { /* defaults */  }

    /// Seconds still left now (`NotOnTheMac.seconds`), `nil` while not known. An unknown amount keeps what was seen.
    public mutating func observe(_ seconds: Double?, at now: Date) {
        guard let seconds else { return }
        if baseline == nil { baseline = max(seconds, 1) }
        if let left, seconds < left { lastDrop = now }
        left = seconds
        samples.append(Sample(at: now, left: seconds))
        samples.removeAll { now.timeIntervalSince($0.at) > Self.window }
    }

    /// How much of it is done, `nil` (an indeterminate bar) until an amount is known.
    public var fraction: Double? {
        guard let baseline, let left else { return nil }
        return Self.fraction(from: baseline, left: left)
    }

    /// About how long until nothing is left, at the recent pace; `nil` without enough signal, on a stall, or when
    /// nothing or very little is left.
    public func timeLeft(now: Date) -> Duration? {
        guard let first = samples.first, let last = samples.last, let lastDrop,
            now.timeIntervalSince(lastDrop) <= Self.stallAfter
        else { return nil }
        let span = last.at.timeIntervalSince(first.at)
        let drop = first.left - last.left
        guard span >= Self.minimumSpan, drop > 0 else { return nil }
        let seconds = last.left / (drop / span)
        guard seconds >= 60, seconds <= Self.longest else { return nil }
        return .seconds(seconds)
    }

    /// The share done of an amount that began at `from` and is `left` now, within 0...1.
    public static func fraction(from: Double, left: Double) -> Double {
        min(max(1 - left / max(from, 1), 0), 1)
    }
}

extension NotOnTheMac {
    /// What is held back, in seconds: the Pendant's measured audio and the phone's. `nil` while the Pendant's part
    /// is unknown or not measured yet.
    public var seconds: Double? { pendantSeconds.map { $0 + phoneDuration.secondsValue } }

    /// The Pendant's part alone, in seconds: what a catch-up from it has left. `nil` while unknown or not measured.
    public var pendantSeconds: Double? {
        guard let pages = pendantPages else { return nil }
        if pages == 0 { return 0 }
        return pendantDuration?.secondsValue
    }
}

extension Duration {
    var secondsValue: Double { Double(components.seconds) + Double(components.attoseconds) / 1e18 }
}
