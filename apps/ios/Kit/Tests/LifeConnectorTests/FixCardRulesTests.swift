import Foundation
import LifeMessaging
import LifeNavigation
@testable import LifeWire
import Testing
import Wire

private struct FixFixtureEnvelope: Decodable {
    let requestsForOwner: [RequestForOwner]
}

private func realFixCards() throws -> [RequestForOwner] {
    try JSONDecoder.wire.decode(
        FixFixtureEnvelope.self, from: Data(try wireText("life/read_pending_owner_requests_fix.json").utf8)
    ).requestsForOwner
}

private func decodeFixCard(
    ref: String = "fix:messages-automation/test",
    group: String = "fix",
    options: String,
    doneSeenBy: String? = "access",
    desktopSurface: String? = nil,
    recommended: String? = nil,
    needs: String? = nil,
    computerHandoff: String? = nil
) throws -> RequestForOwner {
    let json =
        #"{"ref":"\#(ref)","cardVersion":"0000000000000000","group":"\#(group)","title":"Check Messages","#
        + #""question":"Check Messages?","asker":"life","options":\#(options),"clips":[],"likelyPeople":[],"links":[]"#
        + (doneSeenBy.map { #","doneSeenBy":"\#($0)""# } ?? "")
        + (desktopSurface.map { #","desktopSurface":"\#($0)""# } ?? "")
        + (recommended.map { #","recommended":"\#($0)""# } ?? "")
        + (needs.map { #","needs":\#($0)"# } ?? "")
        + (computerHandoff.map { #","computerHandoff":\#($0)"# } ?? "") + "}"
    return try JSONDecoder.wire.decode(RequestForOwner.self, from: Data(json.utf8))
}

@Test func realFixWireFixtureDecodesDesktopSurfaceRoleFirstInFlightAndNoInventedRecommendation() throws {
    let cards = try realFixCards()
    let messenger = try #require(cards.first { $0.ref == "fix:signed-out/messenger" })
    let instagram = try #require(cards.first { $0.ref == "fix:not-linked/instagram" })
    let whatsapp = try #require(cards.first { $0.ref == "fix:signed-out/whatsapp" })

    for card in [messenger, instagram] {
        #expect(card.doneSeenBy == nil)
        #expect(card.desktopSurface == nil)
        #expect(card.computerHandoff == nil)
        #expect(!card.options.contains { $0.role == .showOnComputer })
        #expect(card.recommended == nil)
    }
    // Broken setup takes no answer, only its fix; what was never connected still offers Later.
    #expect(messenger.isBrokenSetup && whatsapp.isBrokenSetup && !instagram.isBrokenSetup)
    #expect(messenger.options.isEmpty && whatsapp.options.isEmpty)
    #expect(messenger.phoneSignInNetwork == "messenger")
    #expect(instagram.phoneSignInNetwork == "instagram")
    #expect(whatsapp.phoneSignInNetwork == nil)
    #expect(messenger.laterEffect() == nil)
    #expect(instagram.context == "Life can read your Instagram messages and draft replies. You decide what to send.")

    // Messages automation fix (permissions missing) takes `show-on-computer` in-flight branch despite `doneSeenBy: "access"`.
    let msgMissing = try #require(cards.first { $0.ref == "fix:messages-automation/0.26.6 25B200" })
    let msgShow = try #require(msgMissing.options.first { $0.role == .showOnComputer })
    #expect(msgMissing.doneSeenBy == .access)
    #expect(msgMissing.desktopSurface == .menuBar)
    #expect(msgShow.looks == true)
    #expect(msgMissing.effect(for: msgShow) == "Puts this in Life’s menu bar on your computer.")
    #expect(SendTap.isOutwardAction(msgShow, on: msgMissing))
    #expect(SendTap.outOfReachReason(for: msgShow, on: msgMissing) == "Needs your computer to answer.")
    #expect(
        AnswerOutcome.of(
            .running(steps: [], limit: nil), option: msgShow, needs: msgMissing.needs,
            doneSeenBy: msgMissing.doneSeenBy) == nil)

    // Messages automation fix (permissions ready) carries `role: "run-check"` with explicit test-message effect,
    // is never queued offline, and takes `"Checking your computer…"` while running (bound strictly to role, never label).
    let msgReady = try #require(cards.first { $0.ref == "fix:messages-automation/0.26.6 25B201" })
    let runCheck = try #require(msgReady.options.first { $0.role == .runCheck })
    #expect(runCheck.label == "Check Messages again")
    #expect(msgReady.effect(for: runCheck) == "If access is ready, Life sends you a test message and unsends it.")
    #expect(SendTap.isOutwardAction(runCheck, on: msgReady))
    #expect(SendTap.outOfReachReason(for: runCheck, on: msgReady) == "Checking this needs your computer.")
    #expect(
        AnswerOutcome.of(
            .running(steps: [], limit: nil), option: runCheck, needs: msgReady.needs, doneSeenBy: msgReady.doneSeenBy)
            == nil)

    // Opaque label on `role: "run-check"` still binds cleanly by role; label "Check Messages again" without role does not.
    let opaqueRunCheck = try decodeFixCard(
        ref: "fix:messages-automation/test",
        options: #"[{"id":"opaque_check","label":"Run it now","looks":true,"role":"run-check"}]"#,
        doneSeenBy: "access")
    let opaqueOpt = try #require(opaqueRunCheck.options.first)
    #expect(
        opaqueRunCheck.effect(for: opaqueOpt) == "If access is ready, Life sends you a test message and unsends it.")
    #expect(SendTap.isOutwardAction(opaqueOpt, on: opaqueRunCheck))

    // WhatsApp PIN fix card produces a prominent `.code` tile and omits `desktopSurface`.
    #expect(whatsapp.desktopSurface == nil)
    #expect(whatsapp.needParts == [.code(text: "K7TQ 92HD", label: "PIN", canCopy: true)])
}

@Test func showOnComputerUsesDesktopSurfaceWordsAndBindsByRoleNeverLabel() throws {
    let trayCard = try decodeFixCard(
        options:
            #"[{"id":"opt_handoff_1","label":"Open on desktop","looks":true,"role":"show-on-computer"},{"id":"later","label":"Later","role":"later"}]"#,
        desktopSurface: "tray"
    )
    let trayOption = try #require(trayCard.options.first { $0.id == "opt_handoff_1" })
    #expect(trayCard.desktopSurface == .tray)
    #expect(trayCard.effect(for: trayOption) == "Puts this in Life’s tray on your computer.")

    let neutralCard = try decodeFixCard(
        options: #"[{"id":"opt_handoff_1","label":"Open on desktop","looks":true,"role":"show-on-computer"}]"#,
        desktopSurface: nil
    )
    let neutralOption = try #require(neutralCard.options.first { $0.id == "opt_handoff_1" })
    #expect(neutralCard.effect(for: neutralOption) == "Puts this in Life on your computer.")

    // Matching label text without `role: "show-on-computer"` must NOT trigger handoff effect or offline lock.
    let labelOnlyCard = try decodeFixCard(
        ref: "fix:budget/2026-12",
        options: #"[{"id":"raise","label":"Show on my computer"},{"id":"keep","label":"Keep"}]"#,
        doneSeenBy: nil
    )
    let labelOnlyOption = try #require(labelOnlyCard.options.first { $0.id == "raise" })
    #expect(labelOnlyCard.recommended == nil)
    #expect(labelOnlyCard.effect(for: labelOnlyOption) == nil)
    #expect(!SendTap.isOutwardAction(labelOnlyOption, on: labelOnlyCard))
    #expect(SendTap.outOfReachReason(for: labelOnlyOption, on: labelOnlyCard) == nil)
}

@Test func realShownAnswerFixtureDecodesStructuredNextStepAndServerWinsResolution() throws {
    let shownResult = try JSONDecoder.wire.decode(
        AnswerResult.self,
        from: Data(try wireText("life/answer_request_for_owner_fix_shown_on_computer.json").utf8))
    let handoff = try #require(shownResult.computerHandoff)
    #expect(handoff.state == .shown)
    #expect(handoff.nextStep == "Allow Life under Accessibility, then check Messages again")
    #expect(shownResult.leavesOpen)
    #expect(!ActionState<ActionProof>.succeeded(.answered(shownResult), steps: []).isConfirmed(isSend: false))

    let cardWithNoWireHandoff = try decodeFixCard(
        ref: handoff.id,
        options: #"[{"id":"show-on-computer","label":"Show on my computer","looks":true,"role":"show-on-computer"}]"#,
        desktopSurface: "menu-bar",
        computerHandoff: nil
    )
    // Once the server wire has `computerHandoff == nil` (cleared), a stale local `.shown` NEVER resurrects it.
    #expect(cardWithNoWireHandoff.resolvedComputerHandoff(live: handoff) == nil)
    // Only before the first post-tap refresh does a live result bridge a nil wire handoff.
    #expect(cardWithNoWireHandoff.resolvedComputerHandoff(live: handoff, isBeforeFirstRefresh: true) == handoff)

    // Same handoff (`id` and `requestedAt`): local `.shown` bridges wire `.pending` until the next refresh.
    let pendingSameJSON =
        #"{"id":"\#(handoff.id)","title":"Let Life react and reply in Messages again","state":"pending","requestedAt":"2026-11-18T10:00:00.000Z","acknowledgedAt":null}"#
    let pendingSameCard = try decodeFixCard(
        ref: handoff.id,
        options: #"[{"id":"show-on-computer","label":"Show on my computer","looks":true,"role":"show-on-computer"}]"#,
        computerHandoff: pendingSameJSON
    )
    #expect(pendingSameCard.resolvedComputerHandoff(live: handoff)?.state == .shown)

    // Different `requestedAt` (a newer re-tap): server `.pending` wins over the older local `.shown`.
    let pendingNewerJSON =
        #"{"id":"\#(handoff.id)","title":"Let Life react and reply in Messages again","state":"pending","requestedAt":"2026-11-18T10:05:00.000Z","acknowledgedAt":null}"#
    let pendingNewerCard = try decodeFixCard(
        ref: handoff.id,
        options: #"[{"id":"show-on-computer","label":"Show on my computer","looks":true,"role":"show-on-computer"}]"#,
        computerHandoff: pendingNewerJSON
    )
    #expect(pendingNewerCard.resolvedComputerHandoff(live: handoff)?.state == .pending)

    // Server `.shown` wins over stale local `.pending`; `.unknown` is ignored.
    let shownJSON =
        #"{"id":"\#(handoff.id)","title":"Let Life react and reply in Messages again","state":"shown","requestedAt":"2026-11-18T10:00:00.000Z","acknowledgedAt":"2026-11-18T10:00:01.000Z"}"#
    let pendingLocal = try JSONDecoder.wire.decode(
        RequestForOwner.ComputerHandoff.self, from: Data(pendingSameJSON.utf8))
    let shownCard = try decodeFixCard(
        ref: handoff.id,
        options: #"[{"id":"show-on-computer","label":"Show on my computer","looks":true,"role":"show-on-computer"}]"#,
        computerHandoff: shownJSON
    )
    #expect(shownCard.resolvedComputerHandoff(live: pendingLocal)?.state == .shown)

    let unknownHandoff = try JSONDecoder.wire.decode(
        RequestForOwner.ComputerHandoff.self,
        from: Data(
            #"{"id":"\#(handoff.id)","title":"T","state":"future-state","requestedAt":"2026-11-18T10:00:00.000Z","acknowledgedAt":null}"#
                .utf8))
    #expect(cardWithNoWireHandoff.resolvedComputerHandoff(live: unknownHandoff, isBeforeFirstRefresh: true) == nil)
}

@Test func agentTextNeedStaysInRowsWhileFixPinNeedProducesCodeTile() throws {
    let pinNeeds = #"[{"kind":"text","label":"PIN","text":"K7TQ 92HD","copy":true,"line":"PIN: K7TQ 92HD"}]"#
    let agentCard = try decodeFixCard(
        ref: "dec_text_1",
        group: "agent question",
        options: #"[{"id":"done","label":"Done"}]"#,
        doneSeenBy: nil,
        needs: pinNeeds)
    guard case .rows(let rows)? = agentCard.needParts.first, agentCard.needParts.count == 1 else {
        Issue.record("Expected agent text need to stay in .rows, got \(agentCard.needParts)")
        return
    }
    #expect(rows.first?.text == "PIN: K7TQ 92HD")
}

@Test func phoneSignInsDoNotRequireAnyChats() throws {
    let integrations = try JSONDecoder.wire.decode(
        IntegrationList.self,
        from: Data(
            """
            [
              {"id":"network:line","name":"LINE","group":"messaging","icon":"line","privacy":"","requirements":[],"state":"waiting_on_user","canReconnectFromPhone":true},
              {"id":"network:telegram","name":"Telegram","group":"messaging","icon":"telegram","privacy":"","requirements":[],"state":"waiting_on_user"},
              {"id":"network:whatsapp","name":"WhatsApp","group":"messaging","icon":"whatsapp","privacy":"","requirements":[],"state":"working"}
            ]
            """.utf8))
    #expect(integrations.phoneSignIns.compactMap(\.network) == ["line"])
}

@Test func chatReconnectUsesTheMatchingPhoneFlowAndRespectsPendingPINs() throws {
    let integrations = try JSONDecoder.wire.decode(
        IntegrationList.self,
        from: Data(
            """
            [
              {"id":"network:line","name":"LINE","group":"messaging","icon":"line","privacy":"","requirements":[],"state":"waiting_on_user","canReconnectFromPhone":true},
              {"id":"network:messenger","name":"Messenger","group":"messaging","icon":"messenger","privacy":"","requirements":[],"state":"waiting_on_user","canReconnectFromPhone":true},
              {"id":"network:telegram","name":"Telegram","group":"messaging","icon":"telegram","privacy":"","requirements":[],"state":"waiting_on_user"}
            ]
            """.utf8))
    func reach(_ state: String) throws -> NetworkReach {
        try JSONDecoder.wire.decode(NetworkReach.self, from: Data(#"{"state":"\#(state)"}"#.utf8))
    }
    let signedOut = try reach("signed_out")
    for source in ["line", "messenger"] {
        #expect(
            signedOut.reconnectPage(for: source, integrations: integrations, card: nil) == .reconnectNetwork(source))
    }
    for source in ["imessage", "telegram"] {
        #expect(signedOut.reconnectPage(for: source, integrations: integrations, card: nil) == nil)
    }
    for state in ["ready", "connecting", "down", "unknown"] {
        #expect(try reach(state).reconnectPage(for: "line", integrations: integrations, card: nil) == nil)
    }
    let pin = try decodeFixCard(
        ref: "fix:signed-out/line", options: "[]", doneSeenBy: nil,
        needs: #"[{"kind":"text","line":"PIN: 1234","label":"PIN","text":"1234"}]"#)
    #expect(pin.signInPINRef(for: "line") == "fix:signed-out/line")
    #expect(pin.signInPINRef(for: "messenger") == nil)
    #expect(signedOut.reconnectPage(for: "line", integrations: integrations, card: pin) == nil)
    #expect(
        signedOut.reconnectPage(for: "messenger", integrations: integrations, card: pin)
            == .reconnectNetwork("messenger"))
}

@Test func aStoppedNetworkOffersTheStepOnlyItsComputerCanDo() throws {
    let noAccess = #"{"kind":"permission","check":"full_disk_access","done":false}"#
    func integrations(_ id: String, _ requirement: String, _ more: String = "") throws -> IntegrationList {
        try JSONDecoder.wire.decode(
            IntegrationList.self,
            from: Data(
                #"[{"id":"\#(id)","name":"N","group":"messaging","icon":"n","privacy":"","requirements":[\#(requirement)],"state":"waiting_on_user"\#(more)}]"#
                    .utf8))
    }
    func settings(_ steps: [String: String]) throws -> SettingsView {
        let rows = steps.map {
            #"{"id":"\#($0.key)","label":"L","section":"host","status":"\#($0.value)","canOpen":false}"#
        }
        return try JSONDecoder.wire.decode(
            SettingsView.self,
            from: Data(#"{"sections":[],"settings":[],"macSteps":[\#(rows.joined(separator: ","))]}"#.utf8))
    }
    func reach(_ state: String) throws -> NetworkReach {
        try JSONDecoder.wire.decode(NetworkReach.self, from: Data(#"{"state":"\#(state)"}"#.utf8))
    }
    let signedOut = try reach("signed_out")
    let access = "permission:full_disk_access"

    // iMessage is no bridge: its integration is `source:imessage`.
    let imessage = try integrations("source:imessage", noAccess)
    for status in ["needed", "broken", "waiting"] {
        let step = signedOut.computerStep(
            for: "imessage", integrations: imessage, settings: try settings([access: status]))
        #expect(step?.id == access)
    }
    for status in ["done", "unknown"] {
        #expect(
            signedOut.computerStep(for: "imessage", integrations: imessage, settings: try settings([access: status]))
                == nil)
    }
    // Windows has no such step, and nothing is offered before the settings are read.
    #expect(signedOut.computerStep(for: "imessage", integrations: imessage, settings: try settings([:])) == nil)
    #expect(signedOut.computerStep(for: "imessage", integrations: imessage, settings: nil) == nil)
    #expect(
        signedOut.computerStep(for: "imessage", integrations: nil, settings: try settings([access: "needed"])) == nil)
    // No Messages library there: no permission reads it.
    let absent = try integrations("source:imessage", noAccess, #","storeAbsent":true"#)
    #expect(
        signedOut.computerStep(for: "imessage", integrations: absent, settings: try settings([access: "needed"])) == nil
    )
    // A check that couldn't be read is no refusal.
    let unread = try integrations(
        "source:imessage", #"{"kind":"permission","check":"full_disk_access","done":false,"isUnread":true}"#)
    #expect(
        signedOut.computerStep(for: "imessage", integrations: unread, settings: try settings([access: "needed"])) == nil
    )

    // A network the phone can't sign in to has its own step there; one it can keeps Reconnect.
    let both = try settings([access: "needed", "network:line": "needed"])
    let keys = try integrations("network:line", #"{"kind":"key","name":"LINE","done":false}"#)
    #expect(signedOut.computerStep(for: "line", integrations: keys, settings: both)?.id == "network:line")
    let reconnectable = try integrations("network:line", "", #","canReconnectFromPhone":true"#)
    #expect(signedOut.computerStep(for: "line", integrations: reconnectable, settings: both) == nil)
    #expect(
        signedOut.reconnectPage(for: "line", integrations: reconnectable, card: nil) == .reconnectNetwork("line"))

    for state in ["ready", "connecting", "down", "unknown"] {
        #expect(try reach(state).computerStep(for: "imessage", integrations: imessage, settings: both) == nil)
    }
}

@Test func signedOutWhatsAppOffersPhoneRecovery() throws {
    let integrations = try JSONDecoder.wire.decode(
        IntegrationList.self,
        from: Data(
            """
            [{"id":"network:whatsapp","name":"WhatsApp","group":"messaging","icon":"whatsapp","privacy":"",
              "requirements":[{"kind":"sign_in","with":"network","done":false}],
              "state":"waiting_on_user","bridgeLinked":false,"canReconnectFromPhone":true}]
            """.utf8))
    let listed = try JSONDecoder.wire.decode(
        ListedReach.self,
        from: Data(
            """
            {"source":"whatsapp","label":"WhatsApp","unread":0,"state":"signed_out",
             "signals":{"readReceipts":false,"typing":false},"takes":{"readReceipts":false,"typing":false}}
            """.utf8))
    #expect(listed.availability(in: integrations.integration("network:whatsapp")) == "Signed out")
    #expect(
        listed.reach.reconnectPage(for: "whatsapp", integrations: integrations, card: nil)
            == .reconnectNetwork("whatsapp"))
    #expect(integrations.phoneSignIns.compactMap(\.network) == ["whatsapp"])
}
