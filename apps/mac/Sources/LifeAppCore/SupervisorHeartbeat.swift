import Foundation

/// Tracks the supervisor's status heartbeat so the menu bar can detect a silent/frozen supervisor (> 3 minutes)
/// and offer recovery without inventing a second supervisor.
public struct SupervisorHeartbeat: Equatable, Sendable {
    /// Matches Windows' `tray.ps1` frozen threshold (3 minutes of silence).
    public static let frozenThreshold: TimeInterval = 180

    public private(set) var lastHeartbeat: Date?
    public private(set) var isPaused: Bool = false

    public init(lastHeartbeat: Date? = nil, isPaused: Bool = false) {
        self.lastHeartbeat = lastHeartbeat
        self.isPaused = isPaused
    }

    /// Starts or resets tracking at `now` (e.g. on launch, wake, restart, or fresh status read).
    public mutating func record(at now: Date) {
        lastHeartbeat = now
        isPaused = false
    }

    /// Suspends staleness checks while the Mac is asleep so waking never looks frozen.
    public mutating func pause() {
        isPaused = true
    }

    /// Clears tracking completely when the supervisor stops.
    public mutating func reset() {
        lastHeartbeat = nil
        isPaused = false
    }

    /// True once active tracking has gone silent for strictly more than `threshold` (default 3 minutes).
    public func isFrozen(at now: Date, threshold: TimeInterval = Self.frozenThreshold) -> Bool {
        guard !isPaused, let lastHeartbeat else { return false }
        return now.timeIntervalSince(lastHeartbeat) > threshold
    }

    /// Seconds since the last heartbeat while active, or `nil` when paused or unstarted.
    public func silentSeconds(at now: Date) -> TimeInterval? {
        guard !isPaused, let lastHeartbeat else { return nil }
        return max(0, now.timeIntervalSince(lastHeartbeat))
    }
}
