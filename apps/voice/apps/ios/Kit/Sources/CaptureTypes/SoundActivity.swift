import Foundation

public enum SoundActivity: Sendable, Equatable {
    /// The detector fired at `since` and audio is being stored.
    case hearing(since: Date)
    /// Nothing stored since `since`. While recording is on the microphones keep listening.
    case quiet(since: Date)

    /// While the Pendant screen watches, pages arrive every 1.5 s during sound and a status every 5 s
    /// (`DrainCoordinator.liveRefresh`), so evidence older than three of those is no longer "now".
    public static let freshFor: TimeInterval = 15
}

extension Observed where Value == SoundActivity {
    /// Still says what the Pendant is doing now, rather than what it last did.
    public func isFresh(now: Date) -> Bool { now.timeIntervalSince(at) <= SoundActivity.freshFor }
}
