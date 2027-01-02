import Foundation

/// When Life registers again an unlock daemon that macOS calls enabled but that isn't running: once it was seen stopped
/// for 30 seconds the Mac was awake, which leaves room for a start or an update. Then not again, in this launch or a
/// later one, until the daemon has run: macOS may tell or ask the owner each time a background item is registered.
public struct UnlockDaemonRepair {
    private static let triedKey = "unlockDaemonRepairTried"
    private static let grace: Duration = .seconds(30)
    private let defaults: UserDefaults
    private var stoppedSince: SuspendingClock.Instant?

    public init(defaults: UserDefaults = .standard) { self.defaults = defaults }

    public mutating func isDue(isEnabled: Bool, isRunning: Bool, now: SuspendingClock.Instant = .now) -> Bool {
        if isRunning { defaults.removeObject(forKey: Self.triedKey) }
        guard isEnabled, !isRunning, !defaults.bool(forKey: Self.triedKey) else {
            stoppedSince = nil
            return false
        }
        let since = stoppedSince ?? now
        stoppedSince = since
        guard since.duration(to: now) >= Self.grace else { return false }
        defaults.set(true, forKey: Self.triedKey)
        return true
    }
}
