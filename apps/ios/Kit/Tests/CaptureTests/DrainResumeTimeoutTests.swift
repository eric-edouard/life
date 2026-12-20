import CaptureTypes
import Foundation
import PendantProtocol
import SourceStore
import Testing

@testable import Capture

internal struct DrainResumeTimeoutTests {
    @Test("custody-ack-timeout-resumes-drain")
    internal func lastTimedOutCustodyAckRequestsFreshInfo() async {
        let fake: FakeOmiTransport = .init(custody: true)
        let coordinator: DrainCoordinator = .init(transport: fake, sink: TestSink(), clock: TestClock())
        await fake.connect(fake.id)
        await coordinator.preparePausedDrain(peripheral: fake.id)

        await coordinator.acknowledgeTimedOut(0, 1)
        #expect(await fake.commands.isEmpty, "another custody ACK still blocks INFO")
        await coordinator.acknowledgeTimedOut(1, 0)
        #expect(await fake.commands.isEmpty, "an old generation cannot release custody")
        await coordinator.acknowledgeTimedOut(1, 1)
        #expect(await fake.commands == [.info], "timeout must resume without a foreground sync")
        #expect(await coordinator.session?.acksInFlight.isEmpty == true)
        #expect(await coordinator.session?.drain?.downloadPaused == true, "only INFO authorizes the new READ")
        #expect(await coordinator.status.lastAcknowledgedIndex == nil, "a timeout never proves pages freed")
        await coordinator.acknowledgeTimedOut(1, 1)
        #expect(await fake.commands == [.info], "a repeated timeout does nothing")
    }

    @Test("resume-status-keeps-evidence", arguments: [false, true])
    internal func lateResumeStatusUpdatesTelemetryAndBacklog(hasDrain: Bool) async {
        let harness: Harness = .init(.observe, pushesSealedPages: false)
        await harness.fake.record(pages: 3)
        await harness.run {
            #expect(await eventually { await harness.status().sync.isCaughtUp })
            let expected: CaptureStatus = await harness.status()
            let downloads: Int = await harness.fake.commands.filter { $0 == .setDownloadMode(.download) }.count
            await harness.coordinator.prepareLateResumeReply(hasDrain: hasDrain)
            await harness.fake.sendUnsolicitedStatus()
            #expect(
                await eventually {
                    let status: CaptureStatus = await harness.status()
                    return status.recording.isRecording && status.backlog != nil
                })
            let received: CaptureStatus = await harness.status()
            #expect(received.storage?.value == expected.storage?.value)
            #expect(received.backlog?.value == expected.backlog?.value)
            #expect(received.soundActivity?.value == expected.soundActivity?.value)
            #expect(await harness.fake.commands.filter { $0 == .setDownloadMode(.download) }.count == downloads)
        }
    }
}

extension DrainCoordinator {
    internal func preparePausedDrain(peripheral: UUID) {
        session = Session(
            generation: 1, peripheral: peripheral, kind: .omi, codec: OmiCodec(), isFirmwareChecked: true)
        session?.acksInFlight = [0: 0, 1: 1]
        session?.drain = Drain(
            id: 1, kind: .omi, life: .init(number: 0), oldest: 0, newest: 1,
            progress: DrainProgress(expected: 1, received: 0, settled: 0), downloadPaused: true)
    }

    internal func prepareLateResumeReply(hasDrain: Bool) {
        session?.queries.append((0, .resumeDownload))
        if hasDrain {
            session?.drain = Drain(
                id: 0, kind: .limitless, life: .init(number: 0), oldest: 0, newest: 1,
                progress: DrainProgress(expected: 1, received: 1, settled: 1))
        }
        status.recording = .unknown
        status.storage = nil
        status.backlog = nil
        status.soundActivity = nil
    }
}
