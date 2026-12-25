import Foundation
import LifeAppWire
import Testing

@testable import LifeAppCore

@Suite struct SupervisorHeartbeatTests {
    @Test("unstarted heartbeat is never frozen")
    func unstartedIsNotFrozen() {
        let heartbeat = SupervisorHeartbeat()
        let now = Date(timeIntervalSince1970: 1_000)
        #expect(!heartbeat.isFrozen(at: now))
        #expect(heartbeat.silentSeconds(at: now) == nil)
    }

    @Test("healthy within 3 minutes and frozen strictly past 3 minutes")
    func healthyUntilThresholdThenFrozen() {
        let start = Date(timeIntervalSince1970: 1_000)
        var heartbeat = SupervisorHeartbeat()
        heartbeat.record(at: start)

        #expect(!heartbeat.isFrozen(at: start))
        #expect(!heartbeat.isFrozen(at: start.addingTimeInterval(60)))
        #expect(!heartbeat.isFrozen(at: start.addingTimeInterval(179)))
        #expect(!heartbeat.isFrozen(at: start.addingTimeInterval(SupervisorHeartbeat.frozenThreshold)))
        #expect(heartbeat.silentSeconds(at: start.addingTimeInterval(180)) == 180)

        #expect(heartbeat.isFrozen(at: start.addingTimeInterval(SupervisorHeartbeat.frozenThreshold + 0.1)))
        #expect(heartbeat.isFrozen(at: start.addingTimeInterval(240)))
    }

    @Test("fresh heartbeat clears frozen state and starts a new window")
    func recoversOnFreshHeartbeat() {
        let start = Date(timeIntervalSince1970: 1_000)
        var heartbeat = SupervisorHeartbeat()
        heartbeat.record(at: start)

        let stale = start.addingTimeInterval(200)
        #expect(heartbeat.isFrozen(at: stale))

        heartbeat.record(at: stale)
        #expect(!heartbeat.isFrozen(at: stale))
        #expect(!heartbeat.isFrozen(at: stale.addingTimeInterval(180)))
        #expect(heartbeat.isFrozen(at: stale.addingTimeInterval(181)))
    }

    @Test("pause suspends frozen checks across sleep and reset clears tracking")
    func pauseAndReset() {
        let start = Date(timeIntervalSince1970: 1_000)
        var heartbeat = SupervisorHeartbeat()
        heartbeat.record(at: start)
        heartbeat.pause()

        let hoursLater = start.addingTimeInterval(7_200)
        #expect(!heartbeat.isFrozen(at: hoursLater))
        #expect(heartbeat.silentSeconds(at: hoursLater) == nil)

        heartbeat.record(at: hoursLater)
        #expect(!heartbeat.isFrozen(at: hoursLater.addingTimeInterval(10)))

        heartbeat.reset()
        #expect(heartbeat.lastHeartbeat == nil)
        #expect(!heartbeat.isFrozen(at: hoursLater.addingTimeInterval(1_000)))
    }

    @MainActor
    @Test("supervisor marks frozen after >3 min of silence, exports supervisorFrozen, and recovers on fresh heartbeat")
    func supervisorFrozenAndRecovery() async throws {
        var now = Date(timeIntervalSince1970: 10_000)
        let ready = try answer(wanted: [])
        let supervisor = Supervisor(
            readInfo: { .success(ready) },
            process: { _ in Process() },
            refreshVoice: { 0 },
            readIntegrations: { _ in .success([]) },
            now: { now },
            runProcess: { _ in }
        )
        defer { supervisor.stop() }

        await supervisor.start()
        #expect(!supervisor.isFrozen)
        #expect(!supervisor.isBroken)
        #expect(!supervisor.diagnosticsSummary(now: now).supervisorFrozen)

        now += SupervisorHeartbeat.frozenThreshold
        supervisor.checkHeartbeat()
        #expect(!supervisor.isFrozen)

        now += 1
        supervisor.checkHeartbeat()
        #expect(supervisor.isFrozen)
        #expect(supervisor.isBroken)
        #expect(supervisor.diagnosticsSummary(now: now).supervisorFrozen)

        // Fresh status heartbeat clears frozen state immediately.
        await supervisor.refreshIntegrations()
        #expect(!supervisor.isFrozen)
        #expect(!supervisor.isBroken)
        #expect(!supervisor.diagnosticsSummary(now: now).supervisorFrozen)
    }

    @MainActor
    @Test("sleep suspends frozen detection and wake resets the heartbeat window")
    func supervisorSleepWakeNeverLooksFrozen() async throws {
        var now = Date(timeIntervalSince1970: 20_000)
        let ready = try answer(wanted: [])
        let supervisor = Supervisor(
            readInfo: { .success(ready) },
            process: { _ in Process() },
            refreshVoice: { 0 },
            readIntegrations: { _ in .success([]) },
            now: { now },
            runProcess: { _ in }
        )
        defer { supervisor.stop() }

        await supervisor.start()
        supervisor.willSleep()
        now += 3_600
        supervisor.checkHeartbeat()
        #expect(!supervisor.isFrozen)

        await supervisor.didWake()
        supervisor.checkHeartbeat()
        #expect(!supervisor.isFrozen)
    }

    @MainActor
    @Test("restart clears frozen state and restarts supervised services")
    func supervisorRestartClearsFrozen() async throws {
        var now = Date(timeIntervalSince1970: 30_000)
        let ready = try answer(wanted: [["archive"]])
        var launches = 0
        let supervisor = Supervisor(
            readInfo: { .success(ready) },
            process: { _ in
                launches += 1
                return Process()
            },
            refreshVoice: { 0 },
            readIntegrations: { _ in .success([]) },
            now: { now },
            runProcess: { _ in }
        )
        defer { supervisor.stop() }

        await supervisor.start()
        #expect(launches == 2)  // archive + nightly

        now += 240
        supervisor.checkHeartbeat()
        #expect(supervisor.isFrozen)

        await supervisor.restart()
        #expect(!supervisor.isFrozen)
        #expect(launches >= 3)
    }
}
