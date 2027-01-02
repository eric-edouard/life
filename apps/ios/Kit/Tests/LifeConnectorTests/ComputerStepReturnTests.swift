import Foundation
import LifeMessaging
import LifeWire
import Testing

@MainActor struct ComputerStepReturnTests {
    private let access = "permission:full_disk_access"

    private func settings(_ status: String) throws -> SettingsView {
        try JSONDecoder.wire.decode(
            SettingsView.self,
            from: Data(
                #"{"sections":[],"settings":[],"macSteps":[{"id":"\#(access)","label":"L","section":"host","status":"\#(status)","canOpen":false}]}"#
                    .utf8))
    }

    @Test func aDoneStepRefreshesTheWaitingNoticeOnce() async throws {
        let wait = ComputerStepReturn()
        var refreshes = 0
        wait.offer(access)
        // His integrations can be read before his settings: the step is gone, and not yet done.
        wait.offer(nil)
        await wait.refreshOnceDone(in: try settings("waiting")) { refreshes += 1 }
        #expect(refreshes == 0)

        let done = try settings("done")
        #expect(wait.isDone(in: done))
        await wait.refreshOnceDone(in: done) { refreshes += 1 }
        await wait.refreshOnceDone(in: done) { refreshes += 1 }
        #expect(refreshes == 1)
        #expect(!wait.isDone(in: done))
    }

    /// Cancelling the step leaves its status as it was; an unread one is not done either.
    @Test func anUnchangedOrUnreadStepRefreshesNothing() async throws {
        let wait = ComputerStepReturn()
        var refreshes = 0
        wait.offer(access)
        for status in ["needed", "waiting", "broken", "unknown"] {
            await wait.refreshOnceDone(in: try settings(status)) { refreshes += 1 }
        }
        await wait.refreshOnceDone(in: nil) { refreshes += 1 }
        #expect(refreshes == 0)
    }

    /// A notice he left is gone with its wait; a new one that offered nothing has nothing to refresh.
    @Test func aNoticeThatOfferedNothingRefreshesNothing() async throws {
        let wait = ComputerStepReturn()
        var refreshes = 0
        await wait.refreshOnceDone(in: try settings("done")) { refreshes += 1 }
        #expect(refreshes == 0)
    }

    @Test func aRefreshCutShortIsStillDue() async throws {
        let wait = ComputerStepReturn()
        let done = try settings("done")
        wait.offer(access)
        let cut = Task { await wait.refreshOnceDone(in: done) { withUnsafeCurrentTask { $0?.cancel() } } }
        await cut.value
        #expect(wait.isDone(in: done))

        var refreshes = 0
        await wait.refreshOnceDone(in: done) { refreshes += 1 }
        #expect(refreshes == 1)
        #expect(!wait.isDone(in: done))
    }
}
