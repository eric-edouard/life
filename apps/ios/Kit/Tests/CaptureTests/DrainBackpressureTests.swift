import CaptureTypes
import Foundation
import PendantProtocol
import SourceStore
import Testing
@testable import Capture

struct DrainBackpressureTests {
    @Test("paused-drain-idle-timeout Limitless")
    func limitlessPausesDownloadingWithoutPausingRecordingAndDrainsEveryPage() async {
        let harness = Harness(.acknowledge, pageIdleTimeout: .seconds(1), pageInterval: .milliseconds(1))
        await harness.fake.record(pages: 600)
        await harness.sink.holdPersists()
        await harness.run {
            let paused = await eventually { await harness.fake.commands.contains(.setDownloadMode(.recordOnly)) }
            #expect(paused)
            #expect(await harness.acks.isEmpty)
            #expect(!(await harness.fake.commands).contains(.stopRecording))
            // Three idle checks while storage is held must not finish this paused download.
            for _ in 0..<3 { await harness.advanceClock(by: .seconds(1)) }
            #expect(await harness.coordinator.session?.drain?.downloadPaused == true)
            #expect(await harness.coordinator.session?.drain?.downloadFinished == false)
            await harness.sink.releasePersists()
            #expect(await eventually { await harness.status().sync.isCaughtUp })
        }
        #expect(await harness.sink.pages.count == 600)
        #expect(await harness.acks.last == 699)
        #expect(await harness.fake.flash.isEmpty)
    }

    @Test("paused-drain-idle-timeout Omi", arguments: [false, true])
    func omiKeepsDeliveredEventsAndResumesFromFreshInfo(custody: Bool) async {
        // Held persistence supplies backpressure without real notification delays.
        let fake = FakeOmiTransport(freesOnDelivery: !custody, custody: custody)
        let clock = TestClock()
        let sink = TestSink()
        let coordinator = DrainCoordinator(
            transport: fake, sink: sink, deviceID: { _ in Harness.deviceID },
            // Keep the ring cursor fixed while this backpressure case resumes through INFO/READ.
            configuration: CaptureConfiguration(
                ackPolicy: .acknowledge, ackBatchSize: 600, replyTimeout: .seconds(60), pageIdleTimeout: .seconds(1)),
            now: { clock.date }, clock: clock)
        await fake.record(600)
        await sink.holdPersists()
        let run = Task { await coordinator.run() }
        defer { run.cancel() }
        await coordinator.reconnect()
        #expect(await eventually { await sink.waitingPersists > 0 })
        #expect(await eventually { await fake.commands.contains(.stop) })
        for _ in 0..<3 { await clock.advance(by: .seconds(1)) }
        #expect(await coordinator.session?.drain?.downloadPaused == true)
        #expect(await coordinator.session?.drain?.downloadFinished == false)
        await sink.releasePersists()
        #expect(await eventually { await coordinator.status.sync.isCaughtUp })
        #expect(await sink.pages.count == 600)
        let commands = await fake.commands
        if let stop = commands.firstIndex(of: .stop),
            let read = commands[(stop + 1)...].firstIndex(where: { if case .read = $0 { true } else { false } })
        {
            #expect(commands[(stop + 1)..<read].contains(.info))
        }
        #expect((await sink.pages).map(\.key.index).count == Set((await sink.pages).map(\.key.index)).count)
    }
}
