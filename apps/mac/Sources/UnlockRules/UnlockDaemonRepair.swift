/// When Life registers again an unlock daemon that macOS calls enabled but that isn't running: once it was seen stopped
/// for 30 seconds the Mac was awake, which leaves room for a start or an update, and once per launch of the app, so one
/// that can't be repaired is never registered in a loop.
public struct UnlockDaemonRepair {
    private static let grace: Duration = .seconds(30)
    private var stoppedSince: SuspendingClock.Instant?
    private var hasRepaired = false

    public init() {}

    public mutating func isDue(isStopped: Bool, now: SuspendingClock.Instant = .now) -> Bool {
        guard isStopped, !hasRepaired else {
            stoppedSince = nil
            return false
        }
        let since = stoppedSince ?? now
        stoppedSince = since
        hasRepaired = since.duration(to: now) >= Self.grace
        return hasRepaired
    }
}
