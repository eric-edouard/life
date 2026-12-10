import CaptureTypes
import Foundation
import PendantProtocol
import SourceStore
import Testing

@testable import Capture

struct DrainResumeTimeoutTests {
    @Test("custody-ack-timeout-resumes-drain")
    func lastTimedOutCustodyAckRequestsFreshInfo() async {
        let fake = FakeOmiTransport(custody: true)
        let coordinator = DrainCoordinator(transport: fake, sink: TestSink(), clock: TestClock())
        await fake.connect(fake.id)
        await coordinator.preparePausedDrain(peripheral: fake.id)

        await coordinator.acknowledgeTimedOut(10, 1)
        #expect(await fake.commands.isEmpty, "another custody ACK still blocks INFO")
        await coordinator.acknowledgeTimedOut(11, 0)
        #expect(await fake.commands.isEmpty, "an old generation cannot release custody")
        await coordinator.acknowledgeTimedOut(11, 1)
        #expect(await fake.commands == [.info], "timeout must resume without a foreground sync")
        #expect(await coordinator.session?.acksInFlight.isEmpty == true)
        #expect(await coordinator.session?.drain?.downloadPaused == true, "only INFO authorizes the new READ")
        #expect(await coordinator.status.lastAcknowledgedIndex == nil, "a timeout never proves pages freed")
        await coordinator.acknowledgeTimedOut(11, 1)
        #expect(await fake.commands == [.info], "a repeated timeout does nothing")
    }

    @Test("resume-status-keeps-evidence", arguments: [false, true])
    func lateResumeStatusUpdatesTelemetryAndBacklog(hasDrain: Bool) async {
        let harness = Harness(.observe, pushesSealedPages: false)
        await harness.fake.record(pages: 3)
        await harness.run {
            #expect(await eventually { await harness.status().sync.isCaughtUp })
            let expected = await harness.status()
            let downloads = await harness.fake.commands.filter { $0 == .setDownloadMode(.download) }.count
            await harness.coordinator.prepareLateResumeReply(hasDrain: hasDrain)
            await harness.fake.sendUnsolicitedStatus()
            #expect(
                await eventually {
                    let status = await harness.status()
                    return status.recording.isRecording && status.backlog != nil
                })
            let received = await harness.status()
            #expect(received.storage?.value == expected.storage?.value)
            #expect(received.backlog?.value == expected.backlog?.value)
            #expect(received.soundActivity?.value == expected.soundActivity?.value)
            #expect(await harness.fake.commands.filter { $0 == .setDownloadMode(.download) }.count == downloads)
        }
    }
}

extension DrainCoordinator {
    fileprivate func preparePausedDrain(peripheral: UUID) {
        session = Session(generation: 1, peripheral: peripheral, kind: .omi, codec: OmiCodec())
        session?.acksInFlight = [10: 0, 11: 1]
        session?.drain = Drain(
            id: 1, kind: .omi, base: 0, oldest: 0, newest: 9,
            progress: DrainProgress(expected: 10, received: 2, settled: 2), downloadPaused: true)
    }

    fileprivate func prepareLateResumeReply(hasDrain: Bool) {
        session?.queries.append((999, .resumeDownload))
        if hasDrain {
            session?.drain = Drain(
                id: 999, kind: .limitless, base: 0, oldest: 100, newest: 102,
                progress: DrainProgress(expected: 3, received: 3, settled: 3))
        }
        status.recording = .unknown
        status.storage = nil
        status.backlog = nil
        status.soundActivity = nil
    }
}
