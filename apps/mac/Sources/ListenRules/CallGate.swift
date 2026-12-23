/// Whether the computer slept since the last look. The sound clock stands still in sleep, so a capture that went on across
/// it would place every later page too early: it is started again instead.
public struct SleepWatch: Sendable {
    private var asleep: Duration?

    public init() { /* Nothing seen yet. */  }

    /// `asleep`: how much longer the clock that counts sleep has run than the one that doesn't.
    public mutating func sleptSinceLast(asleep now: Duration) -> Bool {
        defer { asleep = now }
        guard let asleep else { return false }
        return now - asleep > .seconds(1)
    }
}

/// Whether a call is going on, from who uses the microphone and the speakers now: an app that uses both at once is on a
/// call. A film or music uses the speakers alone and dictation the microphone alone, so neither ever counts.
public struct CallGate: Sendable {
    /// One process using sound, as CoreAudio tells it.
    public struct AudioUse: Equatable, Sendable {
        public var process: Int32
        public var hasMicrophone: Bool
        public var hasSpeakers: Bool

        public init(process: Int32, hasMicrophone: Bool, hasSpeakers: Bool) {
            self.process = process
            self.hasMicrophone = hasMicrophone
            self.hasSpeakers = hasSpeakers
        }
    }

    /// How long both are used at once before it is a call: an app's own beep passes in less.
    public static let startsAfter = 1.0
    /// How long after both were last used the call is taken as over: the last words get a pause, and an app that lets go of
    /// the microphone for a moment stays one call. A film played right after a call is heard no longer than this.
    public static let lingers = 20.0

    public private(set) var isCall = false
    private var since: Double?
    private var last = -Double.infinity

    public init() { /* Nothing heard yet. */  }

    /// The uses at `now` (seconds, any steady clock), without `own`, the listener's process, which uses the microphone itself.
    public mutating func see(_ uses: [AudioUse], own: Int32, at now: Double) {
        guard uses.contains(where: { $0.process != own && $0.hasMicrophone && $0.hasSpeakers }) else {
            since = nil
            isCall = isCall && now - last < Self.lingers
            return
        }
        let start = since ?? now
        since = start
        last = now
        isCall = isCall || now - start >= Self.startsAfter
    }
}
