import CaptureTypes
import Foundation
import Testing
@testable import Capture

struct ScanBudgetTests {
    @Test("pendant-scan-budget-retry") func discoveryStopsAndOnlyExplicitRetryScansAgain() {
        var machine = ConnectionMachine()
        _ = machine.handle(.availability(.poweredOn))
        #expect(machine.handle(.discover) == [.scan])
        #expect(machine.handle(.scanTimedOut) == [.stopScan])
        #expect(machine.state == .scanTimedOut)
        #expect(machine.handle(.scanTimedOut).isEmpty)
        #expect(machine.handle(.discover) == [.scan])
        let id = UUID()
        #expect(machine.handle(.discovered([DiscoveredPendant(id: id, name: nil)])) == [.stopScan, .connect(id)])
        #expect(machine.handle(.scanTimedOut).isEmpty)
        #expect(machine.state == .connecting(id))
        #expect(DrainCoordinator.scanBudget == .seconds(30))
    }

    @Test func knownPendantIsNeverTimedOut() {
        var machine = ConnectionMachine()
        let id = UUID()
        _ = machine.handle(.availability(.poweredOn))
        #expect(machine.handle(.start(knownDevice: id)) == [.connect(id)])
        #expect(machine.handle(.scanTimedOut).isEmpty)
        #expect(machine.state == .connecting(id))
    }
}

extension ScanBudgetTests {
    @Test("pendant-scan-budget-retry coordinator") func coordinatorStopsAtThirtySecondsAndRetryStartsAnotherAttempt()
        async throws
    {
        let harness = Harness(.acknowledge)
        await harness.fake.setInRange(false)
        await harness.run {
            #expect(await eventually { await harness.status().connection == .scanning })
            #expect(await eventually { harness.clock.hasTimer(dueIn: .seconds(29)...(.seconds(31))) })
            await harness.advanceClock(by: .seconds(29))
            #expect(await harness.status().connection == .scanning)
            await harness.advanceClock(by: .seconds(2))
            #expect(await eventually { await harness.status().connection == .scanTimedOut })
            await harness.coordinator.reconnect()
            #expect(await harness.status().connection == .scanning)
            await harness.fake.setInRange(true)
            #expect(
                await eventually {
                    if case .ready = await harness.status().connection { return true }
                    return false
                })
        }
    }
}
