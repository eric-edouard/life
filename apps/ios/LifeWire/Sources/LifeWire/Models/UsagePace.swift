import Foundation

/// How a plan window's use compares with the time gone by in it, by T3's rule: within 5 points of an even use is on pace.
public struct UsagePace: Sendable, Equatable {
    public enum State: Sendable, Equatable { case ahead, on, under }

    public let state: State
    /// What an even use would leave now, from 0 to 1: where the mark sits on a bar of what is left.
    public let evenLeft: Double
    /// Ahead with little left: it may run out before its reset.
    public let isPressing: Bool

    public init(state: State, evenLeft: Double, isPressing: Bool) {
        (self.state, self.evenLeft, self.isPressing) = (state, evenLeft, isPressing)
    }

    public var words: String {
        switch state {
        case .ahead: "Ahead of pace"
        case .on: "On pace"
        case .under: "Under pace"
        }
    }
}

extension AccountPlanUsage.Window {
    /// Nil when its use, reset or length is unknown, once it has reset, and once it is used up: never a guess.
    public func pace(now: Date) -> UsagePace? {
        guard let usedPercent, usedPercent <= 99, let resetsAt, resetsAt > now, let windowDurationMins,
            windowDurationMins > 0
        else { return nil }
        let duration = Double(windowDurationMins) * 60
        let elapsed = min(1, max(0, (duration - resetsAt.timeIntervalSince(now)) / duration))
        let lead = usedPercent - elapsed * 100
        return UsagePace(
            state: lead > 5 ? .ahead : lead < -5 ? .under : .on, evenLeft: 1 - elapsed,
            isPressing: lead > 5 && usedPercent > 85)
    }
}
