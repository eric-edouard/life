import Foundation
import PendantProtocol
import Timeline

/// What the phone knew of the pendant's recording mode when the button was pressed.
/// Never collapses `unknown` into "not paused".
public enum PressMode: String, Sendable, Equatable, Codable {
    case paused
    case recording
    case unknown
}

/// One accepted live short press from a wearable: marks the end of the preceding spoken request.
/// Never toggles recording state.
public struct ShortPress: Sendable, Equatable, Codable {
    public let id: String
    public let at: CaptureInstant
    public let mode: PressMode

    public let previous: CaptureInstant?

    public init(id: String, at: CaptureInstant, mode: PressMode, previous: CaptureInstant? = nil) {
        self.previous = previous
        self.id = id
        self.at = at
        self.mode = mode
    }
}

/// The one clock reading the Pendant gives: a live short press carries its RTC time
/// (`button_event_absolute_timestamp_ms`) and the phone receives it a moment later. Status replies carry no time.
///
/// A reading is kept only when it can be trusted: a short press (a hold adds its ~2 s duration), proven fresh by
/// the since-boot press counter rising within this connection (a status replayed at connect may carry an old press),
/// with a plausible RTC value, an offset of at least a second (below that it is press and Bluetooth latency, not
/// drift) and at most 7 days (Omi's bound; beyond it the RTC was never set).
///
/// It measures the clock's error since the last set, so it closes that epoch at the next set. Drift that grows while
/// the Pendant is disconnected is still unmeasured: every connection sets the clock first, before any press.
enum PressClock {
    static let floorMillis: Int64 = 1_000
    static let ceilingMillis: Int64 = 7 * 24 * 3_600_000
    /// A press stamped this close to its receipt was just made.
    static let liveMillis: Int64 = 10_000
    /// Reconnect replay window for deduplicating a press whose counter stayed the same across a reconnect.
    static let replayDedupMillis: Int64 = 30_000

    /// A press made just now, not one replayed at connect or duplicated on the same connection:
    /// - Same connection, counter rose: fresh.
    /// - Same connection, counter unchanged: duplicate status notification, never live.
    /// - Counter reset (reboot) or first status of a connection: fresh only if its corrected RTC stamp is
    ///   within `liveMillis` of receipt.
    static func isLive(_ press: ButtonStatus, previousPresses: UInt64?, receivedAtMillis: Int64) -> Bool {
        isLive(press, previousPresses: previousPresses, receivedAtMillis: receivedAtMillis, clockOffsetMillis: nil)
    }

    static func isLive(
        _ press: ButtonStatus, previousPresses: UInt64?, receivedAtMillis: Int64, clockOffsetMillis: Int64?
    ) -> Bool {
        if let previousPresses {
            if press.shortPressesSinceBoot > previousPresses { return true }
            if press.shortPressesSinceBoot == previousPresses { return false }
            // Counter dropped (reboot): require a fresh plausible stamp.
        }
        guard let stamp = press.eventTimestampMillis.flatMap({ Int64(exactly: $0) }),
            stamp > ClockModel.earliestPlausibleMillis
        else { return false }
        let adjusted: Int64 = stamp - (clockOffsetMillis ?? 0)
        return abs(adjusted - receivedAtMillis) <= liveMillis
    }

    /// RTC minus phone time, or `nil` when the press can't be trusted as a clock reading.
    static func offset(_ press: ButtonStatus, previousPresses: UInt64?, receivedAtMillis: Int64) -> Int64? {
        guard press.event == .short, let previousPresses, press.shortPressesSinceBoot > previousPresses,
            let stamp = press.eventTimestampMillis.flatMap({ Int64(exactly: $0) }),
            stamp > ClockModel.earliestPlausibleMillis
        else { return nil }
        let offset: Int64 = stamp - receivedAtMillis
        return (floorMillis...ceilingMillis).contains(abs(offset)) ? offset : nil
    }

    /// Corrected capture instant of an accepted short press, aligned to the phone's timeline.
    static func correctedInstant(
        _ press: ButtonStatus, clockOffsetMillis: Int64?, receivedAtMillis: Int64
    ) -> CaptureInstant {
        guard let stamp = press.eventTimestampMillis.flatMap({ Int64(exactly: $0) }),
            stamp > ClockModel.earliestPlausibleMillis
        else {
            return CaptureInstant(millis: receivedAtMillis)
        }
        let corrected: Int64 = stamp - (clockOffsetMillis ?? 0)
        let clamped: Int64 = min(max(corrected, receivedAtMillis - liveMillis), receivedAtMillis + 2_000)
        return CaptureInstant(millis: clamped)
    }
}

/// Stateful deduplicator across reconnects and counter resets so replayed or duplicate short presses
/// never trigger a second ask.
public struct PressGate: Sendable {
    private struct Accepted: Equatable, Sendable {
        let stampMillis: Int64?
        let counter: UInt64
        let receivedAtMillis: Int64
    }

    private var recent: [Accepted] = []
    private static let maxKept: Int = 16

    public init() {
        // Empty gate; deduplication state grows on accepted presses.
    }

    /// Returns the corrected capture instant if `press` is a brand-new live short press, else `nil`.
    public mutating func accept(
        _ press: ButtonStatus, previousPresses: UInt64?, clockOffsetMillis: Int64?, receivedAtMillis: Int64
    ) -> CaptureInstant? {
        guard press.event == .short else { return nil }
        guard
            PressClock.isLive(
                press, previousPresses: previousPresses, receivedAtMillis: receivedAtMillis,
                clockOffsetMillis: clockOffsetMillis)
        else { return nil }

        let stamp: Int64? = press.eventTimestampMillis.flatMap { Int64(exactly: $0) }
        // Reject replays across reconnects or duplicate status pushes carrying the same press stamp,
        // or the same non-zero boot counter within the replay window without a newer stamp.
        let isReplay: Bool = recent.contains { prior in
            if let stamp, let priorStamp = prior.stampMillis, stamp == priorStamp {
                return true
            }
            if previousPresses == nil, press.shortPressesSinceBoot > 0,
                prior.counter == press.shortPressesSinceBoot,
                abs(receivedAtMillis - prior.receivedAtMillis) <= PressClock.replayDedupMillis
            {
                if let stamp, let priorStamp = prior.stampMillis {
                    return abs(stamp - priorStamp) <= 500
                }
                return true
            }
            return false
        }
        guard !isReplay else { return nil }

        recent.append(
            Accepted(stampMillis: stamp, counter: press.shortPressesSinceBoot, receivedAtMillis: receivedAtMillis))
        if recent.count > Self.maxKept { recent.removeFirst(recent.count - Self.maxKept) }
        return PressClock.correctedInstant(
            press, clockOffsetMillis: clockOffsetMillis, receivedAtMillis: receivedAtMillis)
    }
}
