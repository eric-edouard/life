import Foundation
import Synchronization
import Testing
@testable import BackgroundWork

struct BackgroundBudgetTests {
    @Test func everyActivityHasAnEnforcedBoundaryAndTelemetry() {
        for activity in BackgroundBudget.Activity.allCases {
            let time = Mutex(0.0)
            var meter = BackgroundBudgetMeter(activity, wall: { time.withLock { $0 } }, cpu: { 7 })
            let budget = BackgroundBudget.of(activity)
            let firstIsAdmitted = meter.admit() == (activity != .messaging); #expect(firstIsAdmitted)
            time.withLock { $0 = budget.wallSeconds }
            let afterDeadlineIsAdmitted = meter.admit(); #expect(!afterDeadlineIsAdmitted)
            #expect(meter.fields["activity"] == activity.rawValue)
            #expect(meter.fields["wakeups"] == "2")
            #expect(meter.fields["cpuMs"] == "0")
        }
    }

    @Test func backupBoundsBytesAndCountWithoutDiscardingTheNextUnit() {
        var meter = BackgroundBudgetMeter(.backup, wall: { 0 }, cpu: { 0 })
        let wholePackIsAdmitted = meter.admit(bytes: 64 * 1024 * 1024); #expect(wholePackIsAdmitted)
        let nextByteIsAdmitted = meter.admit(bytes: 1); #expect(!nextByteIsAdmitted)
        #expect(meter.bytes == 64 * 1024 * 1024)
        var count = BackgroundBudgetMeter(.backup, wall: { 0 }, cpu: { 0 })
        for _ in 0..<16 { let unitIsAdmitted = count.admit(); #expect(unitIsAdmitted) }
        let nextUnitIsAdmitted = count.admit(); #expect(!nextUnitIsAdmitted)
        #expect(count.units == 16)
    }
}

@Test("budget-wakeups-counted") func wakeupsCountAdmissionChecksRatherThanAssumingOnePerRun() {
    var meter = BackgroundBudgetMeter(.capturePoll, wall: { 0 }, cpu: { 0 })
    #expect(meter.fields["wakeups"] == "0")
    let first = meter.admit(), second = meter.admit(), third = meter.admit()
    #expect(first && !second && !third)
    #expect(meter.fields["wakeups"] == "3")
    #expect(meter.units == 1)
    #expect(BackgroundBudgetMeter(.messaging).fields["wakeups"] == "0")
}
