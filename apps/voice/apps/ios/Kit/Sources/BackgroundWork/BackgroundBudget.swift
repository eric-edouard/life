import Foundation

/// Admission limits for one background activity. Exhaustion leaves its cursor or durable queue for the next run.
public struct BackgroundBudget: Sendable {
    public enum Activity: String, CaseIterable, Sendable {
        case discovery, capturePoll, backup, speech, derivedAudio, sync, messaging, health
    }
    public let activity: Activity
    public let wallSeconds: Double
    public let units: Int
    public let bytes: Int64

    public static func of(_ activity: Activity) -> Self {
        switch activity {
        case .discovery: Self(activity: activity, wallSeconds: 30, units: 1, bytes: .max)
        case .capturePoll: Self(activity: activity, wallSeconds: 30, units: 1, bytes: .max)
        case .backup: Self(activity: activity, wallSeconds: 60, units: 16, bytes: 64 * 1024 * 1024)
        case .speech: Self(activity: activity, wallSeconds: 60, units: .max, bytes: .max)
        case .derivedAudio: Self(activity: activity, wallSeconds: 60, units: .max, bytes: .max)
        case .sync: Self(activity: activity, wallSeconds: 60, units: 16, bytes: .max)
        case .messaging: Self(activity: activity, wallSeconds: 0, units: 0, bytes: 0)
        case .health: Self(activity: activity, wallSeconds: 60, units: 100, bytes: .max)
        }
    }
}

/// The process CPU counter spans executor hops; a thread counter would miss work after an await.
public struct BackgroundBudgetMeter: Sendable {
    private let budget: BackgroundBudget
    private let wall: @Sendable () -> Double
    private let cpu: @Sendable () -> Int64
    private let start: Double
    private let cpuStart: Int64
    public private(set) var stopReason = "completed"
    /// Units count admitted work; wakeups count all admission checks, including refused ones.
    public private(set) var units = 0, wakeups = 0
    public private(set) var bytes: Int64 = 0

    public init(
        _ activity: BackgroundBudget.Activity,
        wall: @escaping @Sendable () -> Double = { ProcessInfo.processInfo.systemUptime },
        cpu: @escaping @Sendable () -> Int64 = { Int64(clock_gettime_nsec_np(CLOCK_PROCESS_CPUTIME_ID) / 1_000_000) }
    ) {
        budget = .of(activity)
        self.wall = wall
        self.cpu = cpu
        start = wall()
        cpuStart = cpu()
    }

    /// Reserve before starting. An admitted in-flight operation completes safely; no subsequent one starts past a limit.
    public mutating func admit(bytes nextBytes: Int64 = 0) -> Bool {
        wakeups += 1
        guard nextBytes >= 0, wall() - start < budget.wallSeconds,
            units < budget.units, (nextBytes <= budget.bytes - bytes || bytes == 0)
        else {
            stopReason = wall() - start >= budget.wallSeconds ? "wall" : (units >= budget.units ? "units" : "bytes")
            return false
        }
        units += 1
        bytes += nextBytes
        return true
    }

    public mutating func stoppedAtWallLimit() { stopReason = "wall" }

    public var fields: [String: String] {
        [
            "stopReason": stopReason, "activity": budget.activity.rawValue,
            "wakeups": String(wakeups), "units": String(units), "bytes": String(bytes),
            "wallMs": String(Int64((wall() - start) * 1000)), "cpuMs": String(max(0, cpu() - cpuStart)),
            "wallLimitMs": String(Int64(budget.wallSeconds * 1000)), "unitLimit": String(budget.units),
            "byteLimit": String(budget.bytes),
        ]
    }
}
