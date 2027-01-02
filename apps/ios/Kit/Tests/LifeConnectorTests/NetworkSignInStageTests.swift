import Foundation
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

    private let web =
        #""type":"cookies","cookies":{"url":"https://example.test/","fields":[]}"#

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

    @Test func whatsAppScanAckReplacesQrWithConnectingState() throws {
        let qr = NetworkSignInStage(
            "whatsapp", label: "WhatsApp",
            phase: .waiting(
                try step(#""type":"display_and_wait","fallbackFlow":"phone","display":{"type":"qr","data":"2@qr"}"#)))
        #expect(qr.content == .qrCode("2@qr") && qr.title == "Scan this with WhatsApp" && !qr.isBusy)

        let connecting = NetworkSignInStage(
            "whatsapp", label: "WhatsApp",
            phase: .waiting(try step(#""type":"display_and_wait","display":{"type":"nothing"}"#)))
        #expect(connecting.content == nil)
        #expect(connecting.title == "Connecting to WhatsApp…")
        #expect(connecting.isBusy == true)
        #expect(connecting.otherFlow == nil)
    }

    @Test func telegramLoginLinkOpensOnThisPhone() throws {
        let link = "tg://login?token=AQID"
        let stage = NetworkSignInStage(
            "telegram", label: "Telegram",
            phase: .waiting(
                try step(
                    #""type":"display_and_wait","fallbackFlow":"phone","display":{"type":"qr","data":"tg://login?token=AQID"}"#
                )))
        #expect(stage.title == "Approve in Telegram")
        #expect(stage.content == .qrCode(link))
        #expect(stage.button == "Open Telegram" && stage.act == .openApp)
        #expect(stage.otherFlow == "phone")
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
        #expect(
            lead("instagram", "Instagram").hasPrefix("Your password goes to Instagram, not to Life. Life then uses"))
        #expect(lead("line", "LINE") == "Your computer keeps your LINE password, so it can sign in again.")
        #expect(!lead("telegram", "Telegram").contains("password"))
    }

    /// Before he types it, and on no other network's form.
    @Test func theFormSaysWhatIsKept() throws {
        let asks = NetworkReconnectStore.Phase.step(
            try step(#""type":"user_input","fields":[{"id":"password","name":"Password","type":"password"}]"#))
        #expect(NetworkSignInStage("line", label: "LINE", phase: asks).lead.contains("keeps your LINE password"))
        #expect(!NetworkSignInStage("telegram", label: "Telegram", phase: asks).lead.contains("password"))
    }

    /// A proven older app opens Updates, the computer reached or not; any other failure only tries again.
    @Test func onlyAnOlderAppOpensUpdates() {
        let older = NetworkSignInStage("telegram", label: "Telegram", phase: .needsUpdate("Update Life"))
        #expect(older.button == "Open Updates" && older.act == .openUpdates && !older.asksComputer)
        let failed = NetworkSignInStage("telegram", label: "Telegram", phase: .failed("Not now"))
        #expect(failed.button == "Try again" && failed.act == .start && failed.asksComputer)
    }

    /// What he sent ticks his step; WhatsApp's "Get a code" waits for the code.
    @Test func whatHeDidIsTicked() throws {
        let marks = { source, phase in
            NetworkSignInStage(source, label: source, phase: .sending(phase)).lines.map(\.mark)
        }
        #expect(marks("line", try step(form)) == [.done, .now, .next])
        #expect(marks("line", try step(web)) == [.done, .now, .next])
        #expect(marks("whatsapp", try step(form)) == [.now, .next, .next])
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

    /// From the server's own read: iMessage is `source:imessage`, and each of its states says what is missing.
    @Test func iMessageSaysWhatItsComputerLacks() throws {
        let reads = try IntegrationList.parsed(wireText("life/read_integrations_imessage.json")).all
        #expect(
            try IntegrationList.parsed(wireText("life/read_integrations_imessage.json"))
                .integration(ofNetwork: "imessage") == reads[0])
        let states = reads.map { NetworkSignInStage.Messages($0) }
        #expect(states == [.notSetUp, .needsAccess, .empty, .found])
        let looked = states.map { NetworkSignInStage(messages: $0, look: .looked(nil), label: "iMessage") }
        #expect(looked[0].lines.map(\.mark) == [.stopped, .next, .next])
        #expect(looked[1].lines.map(\.mark) == [.stopped, .next] && looked[1].lead.contains("Full Disk Access"))
        #expect(looked[2].lines.map(\.mark) == [.done, .stopped, .next] && looked[2].act == .lookAgain)
        #expect(looked[3].act == .close && looked[3].link == .joined)
    }

    /// Messages is ticked only once found, and an old answer never reads as connected when the computer is away.
    @Test func lookingClaimsNothing() throws {
        let first = NetworkSignInStage(messages: .notSetUp, label: "iMessage")
        #expect(first.button == "Check again" && first.lines.map(\.mark) == [.now, .next, .next])
        let looking = NetworkSignInStage(messages: .notSetUp, look: .looking, label: "iMessage")
        #expect(looking.isBusy && !looking.lines.map(\.mark).contains(.done))
        let away = NetworkSignInStage(messages: .found, look: .looked("No answer."), label: "iMessage")
        #expect(away.link == .apart && away.lead == "No answer.")
        #expect(NetworkSignInStage.Messages(nil) == .unknown(nil))
        // Access it couldn't check: neither "needs access" nor "no messages".
        let unread = #"""
            {"id":"source:imessage","name":"iMessage","icon":"x","privacy":"","group":"sources","state":"connecting",
             "requirements":[{"kind":"permission","check":"full_disk_access","done":false,"isUnread":true}]}
            """#
        let unsure = try JSONDecoder().decode(Integration.self, from: Data(unread.utf8))
        #expect(NetworkSignInStage.Messages(unsure) == .unknown(nil))
    }

    /// A number or a password it refused is no step done; the network waiting, or its own page signed in on, is.
    @Test @MainActor func theStoreKnowsWhenHisPartIsDone() async throws {
        let phone = try step(form)
        let page = try step(web)
        let code = try step(#""type":"display_and_wait","display":{"type":"code","data":"ABCD"}"#)

        let refused = NetworkReconnectStore(network: "whatsapp") { request in
            if request.answers?.isEmpty ?? true { return .step(phone) }
            throw MCPError.refused("Not done: that number isn’t right")
        }
        await refused.run(.start("whatsapp"))
        refused.submit(["phone": "+33600000001"])
        #expect(!refused.hasBegun)
        await refused.run(.answering(phone, of: "whatsapp", with: ["phone": "+33600000001"]))
        #expect(!refused.hasBegun && refused.phase == .failed("that number isn’t right"))

        let onItsPage = NetworkReconnectStore(network: "instagram") { _ in .step(page) }
        await onItsPage.run(.start("instagram"))
        #expect(!onItsPage.hasBegun)
        onItsPage.submit(["session": "made up"])
        #expect(onItsPage.hasBegun)
        onItsPage.stop()

        let waits = NetworkReconnectStore(network: "whatsapp") { request in
            if request.stepId == nil { return .step(code) }
            throw MCPError.unreachable
        }
        await waits.run(.start("whatsapp"))
        #expect(waits.hasBegun)
    }
}

private extension Optional where Wrapped == [String: String] {
    var isEmpty: Bool { self?.isEmpty ?? true }
}
