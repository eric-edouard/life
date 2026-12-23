import LifeMessaging
import LifeNavigation
import LifeWire
import Testing

@Suite("NetworkSignInStage")
struct NetworkSignInStageTests {
    private func step(_ json: String) throws -> BridgeSignInStep {
        let reply = try NetworkReconnectReply.parsed(
            #"{"status":"step","step":{"loginId":"L1","stepId":"s",\#(json)}}"#)
        guard case .step(let step) = reply else { throw MCPError.failed("not a step") }
        return step
    }

    private let form = #""type":"user_input","fallbackFlow":"qr","fields":[{"id":"phone","name":"Phone"}]"#

    @Test func whatsAppAsksForACodeThenShowsIt() throws {
        let first = NetworkSignInStage("whatsapp", label: "WhatsApp", phase: .idle)
        #expect(first.title == "Sign in to WhatsApp" && first.button == "Get a code" && first.act == .start)
        #expect(first.lines.map(\.mark) == [.now, .next, .next] && first.link == .apart)

        let phone = try step(form)
        let asks = NetworkSignInStage("whatsapp", label: "WhatsApp", phase: .step(phone))
        #expect(asks.content == .form(phone) && asks.act == .submit && asks.otherFlow == "qr")

        let code = NetworkSignInStage(
            "whatsapp", label: "WhatsApp",
            phase: .waiting(try step(#""type":"display_and_wait","display":{"type":"code","data":"ABCD-EFGH"}"#)))
        #expect(code.title == "Type this in WhatsApp" && code.content == .code("ABCD-EFGH"))
        #expect(code.button == "Copy and open WhatsApp" && code.act == .copyCode && !code.isBusy)
        #expect(code.lines.map(\.mark) == [.done, .now, .next] && code.link == .joining)
    }

    @Test func aCodeToScanHasNothingToTap() throws {
        let scan = NetworkSignInStage(
            "telegram", label: "Telegram",
            phase: .waiting(
                try step(#""type":"display_and_wait","fallbackFlow":"phone","display":{"type":"qr","data":"tg"}"#)))
        #expect(scan.content == .qrCode("tg") && scan.button == nil && scan.otherFlow == "phone")
    }

    @Test func anAppThatCannotOpenOnlyCopies() throws {
        let code = NetworkSignInStage(
            "linkedin", label: "LinkedIn",
            phase: .waiting(try step(#""type":"display_and_wait","display":{"type":"code","data":"12"}"#)))
        #expect(code.button == "Copy the code")
    }

    /// Only a network that keeps his password on its own page may say so: LINE's is kept on his computer.
    @Test func thePasswordLineIsTrueOfEachNetwork() throws {
        let sent = NetworkReconnectStore.Phase.sending(try step(form))
        let lead = { NetworkSignInStage($0, label: $1, phase: sent).lead }
        #expect(lead("instagram", "Instagram") == "Your password goes to Instagram, not to Life.")
        #expect(lead("line", "LINE") == "Your computer keeps your LINE password, so it can sign in again.")
        #expect(!lead("telegram", "Telegram").contains("password"))
    }

    @Test func aFailureMarksTheStepItStoppedAt() {
        let failed = NetworkReconnectStore.Phase.failed("Your computer isn’t answering right now. Try again.")
        let early = NetworkSignInStage("line", label: "LINE", phase: failed)
        #expect(early.lines.map(\.mark) == [.stopped, .next, .next] && early.button == "Try again")
        #expect(early.lead == "Your computer isn’t answering right now. Try again.")
        let late = NetworkSignInStage("line", label: "LINE", phase: failed, hasBegun: true)
        #expect(late.lines.map(\.mark) == [.done, .stopped, .next])
    }

    @Test func connectedCloses() {
        let done = NetworkSignInStage("line", label: "LINE", phase: .done)
        #expect(done.link == .joined && done.lines.isEmpty && done.act == .close && done.button == "Done")
    }

    @Test func iMessageWaitsForMessagesOnTheComputer() {
        #expect(NetworkSignInStage(messages: .absent, label: "iMessage").button == "Check again")
        #expect(NetworkSignInStage(messages: .looking, label: "iMessage").isBusy)
        let still = NetworkSignInStage(messages: .stillAbsent(nil), label: "iMessage")
        #expect(still.lines.map(\.mark) == [.done, .stopped, .next] && still.act == .lookAgain)
        #expect(NetworkSignInStage(messages: .found, label: "iMessage").act == .close)
    }

    @Test @MainActor func theStoreKnowsWhenHisPartIsDone() async throws {
        let phone = try step(form)
        let store = NetworkReconnectStore(network: "whatsapp") { request in
            if request.answers.isEmpty { return .step(phone) }
            throw MCPError.unreachable
        }
        await store.run(.start("whatsapp"))
        #expect(!store.hasBegun)
        store.submit(["phone": "+33600000001"])
        #expect(store.hasBegun)
        store.stop()
    }
}
