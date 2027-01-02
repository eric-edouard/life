import Foundation
import LifeMessaging
import LifeNavigation
import LifeWire
import Testing
import Wire

@MainActor struct ComputerStepReturnTests {
    private let access = "permission:full_disk_access"

    private func settings(_ status: String?, of id: String = "permission:full_disk_access") throws -> SettingsView {
        let step =
            status.map { #"{"id":"\#(id)","label":"L","section":"host","status":"\#($0)","canOpen":false}"# } ?? ""
        return try JSONDecoder.wire.decode(
            SettingsView.self, from: Data(#"{"sections":[],"settings":[],"macSteps":[\#(step)]}"#.utf8))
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

    /// The computer drops a network's step once its keys are in: what he can do next, Reconnect, comes with the refresh.
    @Test func aNetworkStepThatIsGoneOrDoneRefreshesOnceThenOffersReconnect() async throws {
        func line(_ more: String) throws -> IntegrationList {
            try JSONDecoder.wire.decode(
                IntegrationList.self,
                from: Data(
                    #"[{"id":"network:line","name":"LINE","group":"messaging","icon":"n","privacy":"","requirements":[],"state":"waiting_on_user"\#(more)}]"#
                        .utf8))
        }
        let signedOut = try JSONDecoder.wire.decode(NetworkReach.self, from: Data(#"{"state":"signed_out"}"#.utf8))
        for finished in [try settings(nil), try settings("done", of: "network:line")] {
            let wait = ComputerStepReturn()
            var refreshes = 0
            var integrations = try line("")
            let needed = try settings("needed", of: "network:line")
            let offered = signedOut.computerStep(for: "line", integrations: integrations, settings: needed)
            #expect(offered?.id == "network:line")
            wait.offer(offered?.id)
            await wait.refreshOnceDone(in: needed) { refreshes += 1 }
            #expect(refreshes == 0)

            let reconnectable = try line(#","canReconnectFromPhone":true"#)
            for _ in 0..<2 {
                await wait.refreshOnceDone(in: finished) {
                    refreshes += 1
                    integrations = reconnectable
                }
            }
            #expect(refreshes == 1)
            #expect(signedOut.computerStep(for: "line", integrations: integrations, settings: finished) == nil)
            #expect(
                signedOut.reconnectPage(for: "line", integrations: integrations, card: nil)
                    == .reconnectNetwork("line"))
        }
    }

    /// Declining or cancelling the step leaves its status as it was; an unread one is not done either. Only a network's
    /// step is done when gone: a permission's may be missing because this computer has none.
    @Test func anUnchangedUnreadOrMissingStepRefreshesNothing() async throws {
        var refreshes = 0
        for id in [access, "network:line"] {
            let wait = ComputerStepReturn()
            wait.offer(id)
            for status in ["needed", "waiting", "broken", "unknown"] {
                await wait.refreshOnceDone(in: try settings(status, of: id)) { refreshes += 1 }
            }
            await wait.refreshOnceDone(in: nil) { refreshes += 1 }
        }
        let wait = ComputerStepReturn()
        wait.offer(access)
        await wait.refreshOnceDone(in: try settings(nil)) { refreshes += 1 }
        #expect(refreshes == 0)
    }

    /// A notice he left is gone with its wait; a new one that offered nothing has nothing to refresh.
    @Test func aNoticeThatOfferedNothingRefreshesNothing() async throws {
        let wait = ComputerStepReturn()
        var refreshes = 0
        await wait.refreshOnceDone(in: try settings("done")) { refreshes += 1 }
        await wait.refreshOnceDone(in: try settings(nil)) { refreshes += 1 }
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
