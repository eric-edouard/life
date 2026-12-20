import CaptureTypes
import Foundation
import PendantProtocol
import SourceStore
import Testing
@testable import Capture

struct DrainBackpressureTests {
    @Test("paused-drain-idle-timeout Limitless")
    func limitlessPausesDownloadingWithoutPausingRecordingAndDrainsEveryPage() async {
        let harness = Harness(.acknowledge, pageIdleTimeout: .seconds(1))
        await harness.fake.record(pages: 600)
        await harness.sink.holdPersists()
        await harness.run {
            let paused = await eventually { await harness.fake.commands.contains(.setDownloadMode(.recordOnly)) }
            #expect(paused)
            #expect(await harness.acks.isEmpty)
            #expect(!(await harness.fake.commands).contains(.stopRecording))
            // Three idle checks while storage is held must not finish this paused download.
            for _ in 0..<3 {
                await harness.passTime(.seconds(1), whenATimerIsDueIn: .milliseconds(500)...(.seconds(1)))
            }
            #expect(await eventually { harness.clock.hasTimer(dueIn: .milliseconds(500)...(.seconds(1))) })
            #expect(await harness.coordinator.session?.drain?.downloadPaused == true)
            #expect(await harness.coordinator.session?.drain?.downloadFinished == false)
            await harness.sink.releasePersists()
            #expect(await eventually { await harness.status().sync.isCaughtUp })
        }
        #expect(await harness.sink.pages.count == 600)
        #expect(await harness.acks.last == 699)
        #expect(await harness.fake.flash.isEmpty)
    }

    @Test("omi-resume-queued-advance", arguments: [false, true])
    func omiKeepsDeliveredEventsAndResumesFromFreshInfo(custody: Bool) async throws {
        // Held persistence supplies backpressure without real notification delays.
        let fake = FakeOmiTransport(freesOnDelivery: !custody, custody: custody)
        // 3.0.22 still uses STOP and fresh INFO. 3.0.21 is covered by the bounded-window slow-sink test.
        if !custody { await fake.reportFirmware("3.0.22") }
        let clock = TestClock()
        let sink = TestSink()
        let coordinator = DrainCoordinator(
            transport: fake, sink: sink, deviceID: { _ in Harness.deviceID },
            configuration: CaptureConfiguration(
                ackPolicy: .acknowledge, replyTimeout: .seconds(60), pageIdleTimeout: .seconds(1)),
            now: { clock.date }, clock: clock)
        await fake.holdRead(afterRecords: 65)
        if custody { await fake.holdAdvances() }
        await fake.record(600)
        await sink.holdPersists()
        let run = Task { await coordinator.run() }
        defer { run.cancel() }
        await coordinator.reconnect()
        #expect(await eventually { await sink.waitingPersists > 0 })
        #expect(await eventually { await fake.commands.contains(.stop) })
        for _ in 0..<3 {
            #expect(await eventually { clock.hasTimer(dueIn: .milliseconds(500)...(.seconds(1))) })
            await clock.advance(by: .seconds(1))
        }
        #expect(await eventually { clock.hasTimer(dueIn: .milliseconds(500)...(.seconds(1))) })
        #expect(await coordinator.session?.drain?.downloadPaused == true)
        #expect(await coordinator.session?.drain?.downloadFinished == false)
        await sink.holdSavedIndexReads()
        await sink.releasePersists()
        if custody {
            // Earlier custody ACK blocks resuming INFO until it completes.
            #expect(await eventually { await fake.waitingAdvances > 0 })
            let whileAcking: [OmiCommand] = await fake.commands
            let stopIndex: Int = try #require(whileAcking.firstIndex(of: .stop))
            #expect(!whileAcking[(stopIndex + 1)...].contains(.info))
            await fake.releaseAdvances()
        }
        #expect(await eventually { await sink.waitingSavedIndexReads > 0 })
        let resumingCommands: [OmiCommand] = await fake.commands
        let pausedAt: Int = try #require(resumingCommands.firstIndex(of: .stop))
        #expect(resumingCommands[(pausedAt + 1)...].contains { if case .read = $0 { true } else { false } })
        await sink.releaseSavedIndexReads()
        #expect(await eventually { await coordinator.status.sync.isCaughtUp })
        #expect(await sink.pages.count == 600)
        let commands: [OmiCommand] = await fake.commands
        let stop: Int = try #require(commands.firstIndex(of: .stop))
        let read: Int = try #require(
            commands[(stop + 1)...].firstIndex { if case .read = $0 { true } else { false } })
        let info = try #require(commands[(stop + 1)..<read].lastIndex(of: .info))
        let resumed = commands[(info + 1)..<read]
        #expect(
            !resumed.contains { command in
                switch command {
                case .advance, .advanceID: true
                default: false
                }
            })
        #expect((await sink.pages).map(\.key.index).count == Set((await sink.pages).map(\.key.index)).count)
    }
}
