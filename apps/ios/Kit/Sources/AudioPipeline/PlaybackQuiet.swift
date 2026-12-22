import Timeline

/// While this app plays a recording out loud, the Pendant hears it: the span becomes a quiet range (source playback),
/// like the owner's dictation on the phone, so it is never sent to transcription again. Pausing, stopping, finishing or a
/// switch to headphones closes the span; out loud again opens a new one. Padded for the room's echo.
public struct PlaybackQuiet: Sendable, Equatable {
    public enum Change: Sendable, Equatable {
        case opened, extended, closed
    }

    public static let paddingMillis: Int64 = 2_000
    /// Renew halfway through the reservation, leaving time for the write to finish.
    public static let refreshMillis: Int64 = 15_000
    /// A crash leaves at most this much of the room muted.
    public static let reserveMillis: Int64 = 30_000

    /// Stop before the saved end, leaving the same padding as a normal close.
    public static func speechMillisRemaining(until end: CaptureInstant, at now: CaptureInstant) -> Int64 {
        now.distance(to: end) - paddingMillis
    }

    public private(set) var openedAt: CaptureInstant?
    private var storedAt: CaptureInstant?

    public init() {}

    /// Whether the route plays into the room: the built-in speaker, AirPlay, a car, a cable to speakers, or a Bluetooth
    /// speaker. Not headphones, a headset or the earpiece. `outputs` are `AVAudioSession` output ports' raw type and
    /// name. ponytail: Bluetooth audio carries no device kind, so head-worn ones are told by name; add a name when a
    /// pair of headphones turns out muted.
    public static func isOutLoud(_ outputs: [(type: String, name: String)]) -> Bool {
        outputs.contains { output in
            switch output.type {
            case "Speaker", "AirPlay", "HDMIOutput", "LineOut", "CarAudio": true
            case "BluetoothA2DPOutput", "BluetoothLE":
                !["airpods", "headphone", "headset", "earbud", "earphone", "buds", "powerbeats", "beats studio"]
                    .contains { output.name.lowercased().contains($0) }
            default: false
            }
        }
    }

    /// Follows the player at `now`; returns the padded span to store (it replaces the one stored with its start) when
    /// it opens, every `refreshMillis` while open, and when it closes.
    public mutating func update(outLoud: Bool, isPlaying: Bool, isSpeaking: Bool, at now: CaptureInstant) -> (
        change: Change, span: Range<CaptureInstant>
    )? {
        // A phrase may move from headphones to the speaker at any instant.
        switch (openedAt, isSpeaking || (outLoud && isPlaying)) {
        case (nil, false):
            return nil
        case (nil, true):
            (openedAt, storedAt) = (now, now)
            return (.opened, now.advanced(by: -Self.paddingMillis)..<now.advanced(by: Self.reserveMillis))
        case (let start?, true):
            guard let storedAt, storedAt.distance(to: now) >= Self.refreshMillis else { return nil }
            self.storedAt = now
            return (.extended, start.advanced(by: -Self.paddingMillis)..<now.advanced(by: Self.reserveMillis))
        case (let start?, false):
            (openedAt, storedAt) = (nil, nil)
            return (.closed, start.advanced(by: -Self.paddingMillis)..<now.advanced(by: Self.paddingMillis))
        }
    }
}

/// Stops the active phrase before its last confirmed quiet reservation expires.
@MainActor
public final class SpeechDeadline {
    public struct Clock: Sendable {
        public static let live = Self(
            now: { .now },
            sleepUntil: { deadline in try await Task.sleep(until: deadline, clock: .continuous) }
        )

        internal let now: @Sendable () -> ContinuousClock.Instant
        internal let sleepUntil: @Sendable (ContinuousClock.Instant) async throws -> Void

        internal init(
            now: @escaping @Sendable () -> ContinuousClock.Instant,
            sleepUntil: @escaping @Sendable (ContinuousClock.Instant) async throws -> Void
        ) {
            self.now = now
            self.sleepUntil = sleepUntil
        }
    }

    private let clock: Clock
    private var until: ContinuousClock.Instant?
    private var task: Task<Void, Never>?

    public init(clock: Clock = .live) {
        self.clock = clock
    }

    public var canSpeak: Bool { until.map { clock.now() < $0 } ?? false }

    /// Called only after persistence succeeds. An expired reservation cannot be revived by a late renewal.
    public func saved(until deadline: ContinuousClock.Instant, stop: @escaping @MainActor () -> Void) {
        let now = clock.now()
        guard now < deadline, until == nil || now < (until ?? deadline) else {
            // Record an expired initial reservation so a late renewal cannot revive it.
            until = until ?? deadline
            stop()
            return
        }
        until = deadline
        task?.cancel()
        let deadlineClock = clock
        task = Task {
            do { try await deadlineClock.sleepUntil(deadline) } catch { return }
            if !Task.isCancelled { stop() }
        }
    }

    public func cancel() {
        task?.cancel()
        task = nil
        until = nil
    }
}
