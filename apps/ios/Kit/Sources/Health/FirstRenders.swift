/// When each screen first showed its rows in this launch, for the `screen.shown` event: timed once per screen, from its
/// first appearing to the first moment it is both on screen and ready. A screen ready before it appears (rows read from
/// the cache) is timed at its appearing, never dropped.
public struct FirstRenders: Sendable {
    private var appeared: [String: ContinuousClock.Instant] = [:]
    private var shown: Set<String> = []

    public init() {
        // Nothing timed yet.
    }

    /// The screen appeared, ready or not: the time to its rows when it is ready now.
    public mutating func appeared(_ screen: String, ready: Bool, at now: ContinuousClock.Instant) -> Duration? {
        if appeared[screen] == nil { appeared[screen] = now }
        return ready ? self.ready(screen, at: now) : nil
    }

    /// The screen's rows became ready: the time since it first appeared, once per screen; nil before it appeared.
    public mutating func ready(_ screen: String, at now: ContinuousClock.Instant) -> Duration? {
        guard let start = appeared[screen], shown.insert(screen).inserted else { return nil }
        return now - start
    }
}
