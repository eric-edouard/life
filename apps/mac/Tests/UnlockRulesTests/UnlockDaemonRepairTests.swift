import Foundation
import Testing
import UnlockRules

@Suite("UnlockDaemonRepair")
struct UnlockDaemonRepairTests {
    private enum Seen { case running, stopped, waiting, reopened }

    /// What the rule says at each look, seconds from the first one. `waiting` is for an approval; `reopened` is a new
    /// launch of Life that finds the daemon stopped.
    private func answers(_ looks: [(Int, Seen)]) throws -> [Bool] {
        let suite = "UnlockDaemonRepairTests.\(UUID().uuidString)"
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let start: SuspendingClock.Instant = .now
        var repair = UnlockDaemonRepair(defaults: defaults)
        return looks.map { seconds, seen in
            if seen == .reopened { repair = UnlockDaemonRepair(defaults: defaults) }
            return repair.isDue(
                isEnabled: seen != .waiting, isRunning: seen == .running, now: start.advanced(by: .seconds(seconds)))
        }
    }

    @Test("a daemon stopped for 30 seconds is registered again once, whatever launches follow")
    func onceAfterGrace() throws {
        #expect(
            try answers([
                (0, .stopped), (29, .stopped), (60, .stopped), (120, .stopped), (200, .reopened), (300, .stopped),
            ]) == [false, false, true, false, false, false])
    }

    @Test("an approval given after a repair that didn't take is not asked for again")
    func approvalDoesNotStartOver() throws {
        #expect(
            try answers([(0, .stopped), (60, .stopped), (120, .waiting), (180, .stopped), (300, .stopped)])
                == [false, true, false, false, false])
    }

    @Test("a running daemon is left alone, and one that ran again and stopped gets its own 30 seconds and try")
    func runningResets() throws {
        #expect(
            try answers([
                (0, .running), (60, .stopped), (70, .running), (120, .stopped), (180, .stopped), (240, .running),
                (300, .stopped), (360, .stopped),
            ]) == [false, false, false, false, true, false, false, true])
    }
}
