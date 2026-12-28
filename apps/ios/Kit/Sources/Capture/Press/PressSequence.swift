import Foundation
import Timeline

/// A live button observation, before either path gets an id. Limitless repeats the
/// last firmware stamp and counter on the first status after reconnect.
public struct PressEvent: Codable, Sendable {
    public let at: CaptureInstant
    public let isPausedAtPress: Bool
    let stamp: UInt64?
    let counter: UInt64?
    let elapsed: UInt64

    init(
        at: CaptureInstant, paused: Bool, stamp: UInt64? = nil, counter: UInt64? = nil,
        elapsed: UInt64 = clock_gettime_nsec_np(CLOCK_MONOTONIC) / 1_000_000
    ) {
        self.at = at
        isPausedAtPress = paused
        self.stamp = stamp
        self.counter = counter
        self.elapsed = elapsed
    }
}

struct PressSequence: Codable {
    private var last: PressEvent?
    private var observedStamp: UInt64?
    private var observedCounter: UInt64?

    mutating func take(_ event: PressEvent) -> ShortPress? {
        // A suppressed repeat becomes the next reconnect status, but never moves the audio boundary.
        if let stamp = event.stamp {
            guard stamp != observedStamp || event.counter != observedCounter else { return nil }
            observedStamp = stamp
            observedCounter = event.counter
        }
        var previous: CaptureInstant?
        if let last {
            if event.elapsed >= last.elapsed {
                let interval = Int64(event.elapsed - last.elapsed)
                guard interval >= 1_000 else { return nil }
                let wall = event.at.millis - last.at.millis
                if wall > 0, abs(wall - interval) < PressClock.floorMillis { previous = last.at }
            }
        }
        last = event
        return ShortPress(
            id: UUID().uuidString.lowercased(), at: event.at,
            isPausedAtPress: event.isPausedAtPress, previous: previous)
    }
}
