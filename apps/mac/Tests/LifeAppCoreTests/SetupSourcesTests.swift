import Foundation
import LifeAppWire
import LifeWire
import os
import Testing

@testable import LifeAppCore

@MainActor @Suite struct SetupSourcesTests {
    @Test("An ordinary reopen resumes setup only before the Mac and iPhone are paired")
    func reopen() throws {
        #expect(Setup.needsSetup(try answer(started: false, paired: false)))
        #expect(Setup.needsSetup(try answer(started: true, paired: false)))
        #expect(!Setup.needsSetup(try answer(started: true, paired: true)))
    }

    @Test("Connect saves six local choices once and never waits on stale off rows to continue")
    func staleSources() async throws {
        let r = try Replay()
        r.integrations = try ["imessage", "calls", "mail", "notes", "screentime", "photos"].map {
            try fixtureIntegration("source:notes", ["id": "source:" + $0])
        }
        let setup = r.setup(step: .sources)
        defer { r.supervisor.stop(); setup.pause() }
        await setup.refresh()
        for row in setup.sourceIntegrations { setup.toggle(row) }
        #expect(setup.sourcesAnswer == "Connect 6")
        r.replies["settings"] = (0, #"{"sources":["other"]}"#, "")
        let (gate, release) = AsyncStream<Void>.makeStream()
        defer { release.finish() }
        r.holdRun = { args in if args.starts(with: ["settings", "set"]) { for await _ in gate { break } } }
        let save = Task { await setup.connectOrAdvance() }
        try await eventually { r.ran.contains { $0.starts(with: ["settings", "set"]) } }
        #expect(setup.sourceProgress != nil)
        await setup.connectOrAdvance()
        setup.skipSources()
        #expect(setup.step == .sources)
        release.finish()
        await save.value
        let writes = r.ran.filter { $0.starts(with: ["settings", "set"]) }
        #expect(writes.count == 1 && writes[0][3].contains("other"))
        #expect(setup.sourcesAnswer == "Continue" && setup.sourceProgress == nil)
        #expect(setup.sourceFeedback?.contains("saved") == true)
        #expect(setup.sourceIntegrations.allSatisfy { $0.state == .off })
        #expect(r.defaults.bool(forKey: Setup.returningFromSettings))
        #expect(r.setup().step == .sources)
        await setup.connectOrAdvance()
        #expect(setup.step == .messaging && !r.defaults.bool(forKey: Setup.returningFromSettings))
    }

    @Test("Skip with Google ticked performs no write and starts no consent")
    func skipWithTicks() async throws {
        let r = try Replay()
        r.integrations = [try fixtureIntegration("source:notes", ["id": "google"])]
        let setup = r.setup(step: .sources)
        defer { r.supervisor.stop(); setup.pause() }
        await setup.refresh()
        setup.toggle(r.integrations[0])
        #expect(setup.hasFreshTickedSources)
        setup.skipSources()
        #expect(setup.step == .messaging && r.ran.isEmpty && setup.ticked.isEmpty)
    }

    @Test("A refused Google stays ticked with its address, holds back no other source, and retries or is skipped")
    func googleReturn() async throws {
        let r = try Replay()
        r.integrations = [
            try fixtureIntegration("source:notes", ["id": "google"]),
            try fixtureIntegration("source:notes", ["id": "source:mail"]),
        ]
        r.replies["settings"] = (0, #"{"sources":[]}"#, "")
        let setup = r.setup(step: .sources)
        defer { r.supervisor.stop(); setup.pause() }
        await setup.refresh()
        for row in setup.sourceIntegrations { setup.toggle(row) }
        setup.googleEmail = "a@example.test"
        r.replies["connect-google a@example.test"] = (1, "", "Could not check Google permissions. private detail")
        await setup.connectOrAdvance()
        #expect(setup.rowWhy["google"]?.contains("verify Google") == true && r.activations == 1)
        // Its row says why, so the foot doesn't say it again.
        #expect(setup.sourceFeedback == nil)
        #expect(setup.ticked == ["google"] && setup.googleEmail == "a@example.test")
        #expect(r.ran.filter { $0.starts(with: ["settings", "set"]) }.count == 1)
        #expect(setup.sourcesAnswer == "Connect Google" && setup.hasFreshTickedSources)

        // Exact server SIGN_IN_NOT_FINISHED string stays soft ("may have blocked"), never hard "admin blocked Life".
        r.replies["connect-google a@example.test"] = (
            1, "",
            "Sign-in wasn't finished. If you use Google Workspace, your admin may have blocked Life. Try again or skip for now."
        )
        await setup.connectOrAdvance()
        #expect(setup.rowWhy["google"]?.contains("may have blocked") == true)
        #expect(setup.rowWhy["google"]?.contains("admin blocked Life") == false)

        // An explicit Workspace admin block says so, and Skip still leaves the step without asking Google again.
        r.replies["connect-google a@example.test"] = (1, "", "oauth error: admin_policy_enforced")
        await setup.connectOrAdvance()
        #expect(setup.rowWhy["google"]?.contains("Google Workspace admin blocked Life") == true)
        #expect(setup.step == .sources)
        setup.skipSources()
        #expect(setup.step == .messaging && setup.ticked.isEmpty)
        #expect(r.ran.filter { $0.first == "connect-google" }.count == 3)
    }

    @Test("A second try at Google after a refusal succeeds and the step continues")
    func googleRetry() async throws {
        let r = try Replay()
        r.integrations = [try fixtureIntegration("source:notes", ["id": "google"])]
        let setup = r.setup(step: .sources)
        defer { r.supervisor.stop(); setup.pause() }
        await setup.refresh()
        setup.toggle(r.integrations[0])
        setup.googleEmail = "a@example.test"
        r.replies["connect-google a@example.test"] = (1, "", "")
        await setup.connectOrAdvance()
        r.replies["connect-google a@example.test"] = (0, "", "")
        await setup.connectOrAdvance()
        #expect(setup.rowWhy.isEmpty && !setup.hasFreshTickedSources && !setup.isGoogleConnected)
        await setup.connectOrAdvance()
        #expect(r.ran.filter { $0.first == "connect-google" }.count == 2 && setup.step == .messaging)
    }

    @Test("Unsaved ticked sources survive Quit & Reopen after opening Full Disk Access")
    func tickedSourcesPersistAcrossQuitAndReopen() async throws {
        let r = try Replay()
        r.integrations = try ["imessage", "mail", "notes"].map {
            try fixtureIntegration("source:notes", ["id": "source:" + $0])
        }
        let first = r.setup(step: .sources)
        defer { r.supervisor.stop(); first.pause() }
        await first.refresh()
        first.toggle(r.integrations[0])
        first.toggle(r.integrations[2])
        first.openFullDiskAccess()
        #expect(r.defaults.stringArray(forKey: Setup.keptTicked) == ["source:imessage", "source:notes"])

        // Fresh Setup instance simulates macOS Quit & Reopen returning to Step 5.
        let reopened = r.setup()
        defer { reopened.pause() }
        await reopened.refresh()
        #expect(reopened.step == .sources)
        #expect(reopened.ticked == ["source:imessage", "source:notes"])
        #expect(reopened.sourcesAnswer == "Connect 2")
        reopened.finish()
        #expect(r.defaults.stringArray(forKey: Setup.keptTicked) == nil)
    }

    @Test("A linked WhatsApp source can continue without another settings write")
    func whatsApp() async throws {
        let r = try Replay()
        r.integrations = [
            try fixtureIntegration(
                "network:telegram", ["id": "network:whatsapp", "state": "working", "requirements": []])
        ]
        let setup = r.setup(step: .messaging)
        defer { r.supervisor.stop(); setup.pause() }
        await setup.refresh()
        #expect(setup.messagingAnswer == "Continue")
        #expect(!r.ran.contains { $0.starts(with: ["settings", "set"]) })
    }

    @Test("WhatsApp history is optional after linking and never changes the approved range")
    func whatsAppHistory() async throws {
        let r = try Replay()
        let setup = r.setup(step: .far)
        defer { r.supervisor.stop(); setup.pause() }
        await setup.refresh()
        #expect(!setup.canImportWhatsApp)
        r.integrations = [
            try fixtureIntegration(
                "network:telegram",
                [
                    "id": "network:whatsapp", "state": "working", "bridgeLinked": true,
                ])
        ]
        await r.supervisor.refresh()
        #expect(setup.canImportWhatsApp)
        r.replies["archive whatsapp-history status"] = (0, #"{"phase":"ready","added":0}"#, "")
        let ready = await setup.whatsAppHistory(start: false)
        #expect(ready?.phase == .ready)
        #expect(!r.ran.contains(["archive", "whatsapp-history", "start"]))
        r.replies["archive whatsapp-history start"] = (0, #"{"phase":"copying","added":0}"#, "")
        let started = await setup.whatsAppHistory(start: true)
        #expect(started?.phase == .copying)
        r.replies["archive whatsapp-history status"] = (0, #"{"phase":"done","added":120}"#, "")
        let done = await setup.whatsAppHistory(start: false)
        #expect(done?.added == 120)
        #expect(!r.ran.contains { $0.starts(with: ["settings", "set"]) })
    }

    @Test("A failed cloud read differs from an empty result and a late drive appears without navigating")
    func cloud() async throws {
        let r = try Replay()
        let setup = r.setup(step: .backup)
        defer { r.supervisor.stop(); setup.pause() }
        await setup.refresh()
        #expect(!setup.checkedFolders)
        r.replies["backup folders"] = (1, "", "private")
        await setup.readFolders()
        #expect(setup.checkedFolders && setup.backupWhy != nil)
        r.replies["backup folders"] = (0, "[]", "")
        await setup.readFolders()
        #expect(setup.backupWhy == nil && setup.folders.isEmpty)
        r.replies["backup folders"] = (0, #"[{"name":"iCloud Drive","path":"/fake/drive"}]"#, "")
        await setup.discoverFolders()
        // Found, never picked for him: nothing starts until he picks it.
        #expect(setup.folders.first?.name == "iCloud Drive" && setup.folder == nil && !setup.canStartBackup)
        await setup.startBackup()
        #expect(!r.ran.contains { $0.starts(with: ["backup", "start"]) })
        setup.select(folder: try #require(setup.folders.first))
        #expect(setup.canStartBackup)
        r.replies["backup start /fake/drive"] = (0, "MADE-UP-KEY", "")
        await setup.startBackup()
        #expect(setup.backupKey == "MADE-UP-KEY")
    }

    @Test("Check again confirms pairing with the Mac, hides the QR and finishes setup without issuing a second code")
    func pairing() async throws {
        let r = try Replay()
        let setup = r.setup(step: .pair)
        defer { r.supervisor.stop(); setup.pause() }
        r.replies["pair --link"] = (0, "https://example.test/pair?code=ABC123", "")
        await setup.refresh()
        setup.enterPair()
        try await eventually { setup.qr != nil }
        await setup.checkPhone()
        #expect(!setup.paired && setup.pairCheckNote != nil)
        r.info = try answer(paired: true, wanted: [])
        await setup.checkPhone()
        #expect(setup.paired && setup.closingState == .connected && setup.qr == nil && setup.pairingCode.isEmpty)
        #expect(r.closed == 0)
        #expect(r.ran.filter { $0.first == "pair" }.count == 1)
    }

    @Test("Supervisor restart awaits an in-flight refresh and retries unreachable integrations until bound")
    func restartGatewayRebound() async throws {
        let info = try answer(started: true, paired: false)
        let working = try fixtureIntegration("source:notes", ["id": "source:notes", "state": "working"])
        let (gate, release) = AsyncStream<Void>.makeStream()
        defer { release.finish() }
        var infoCalls = 0
        var integrationCalls = 0
        let supervisor = Supervisor(
            readInfo: {
                infoCalls += 1
                if infoCalls == 1 {
                    for await _ in gate { break }
                }
                return .success(info)
            },
            process: { _ in Process() },
            refreshVoice: { 0 },
            readIntegrations: { _ in
                integrationCalls += 1
                return integrationCalls == 1 ? .failure(.unreachable) : .success([working])
            },
            readHandoffs: { _, _, waitMs in
                if waitMs > 0 { try? await Task.sleep(for: .milliseconds(waitMs)) }
                return .success(ComputerHandoffsReply(handoffs: [], version: "0"))
            },
            handoffDelay: { _ in
                // instant in tests
            },
            runProcess: { _ in
                // no real child process spawned
            })
        defer { supervisor.stop() }
        // Start an in-flight refresh (like the 3s setup poll) before calling restart().
        let firstPoll = Task { await supervisor.refresh() }
        try await eventually { infoCalls == 1 }
        let restartTask = Task { await supervisor.restart() }
        release.finish()
        await firstPoll.value
        await restartTask.value
        #expect(infoCalls == 2)
        #expect(integrationCalls == 2)
        #expect(supervisor.integrationsFailure == nil)
        #expect(supervisor.integrations.first?.state == .working)
    }

    @Test("D5: setup does not couple to web-address reads, before or after pairing")
    func pairingDoesNotReadTheAddress() async throws {
        let r = try Replay(started: false, paired: false)
        let reads = OSAllocatedUnfairLock(initialState: 0)
        let isReachable = OSAllocatedUnfairLock(initialState: true)
        let gateway = DynamicAddressGateway(
            isReachable: { isReachable.withLock { $0 } },
            onRead: { reads.withLock { $0 += 1 } }
        )
        let setup = r.setup(step: .pair, gateway: gateway)
        defer { r.supervisor.stop(); setup.pause() }
        await setup.refresh()
        #expect(reads.withLock { $0 } == 0)

        // Even after host starts, pre-pair refresh does not block on or spam web-address reads.
        r.info = try answer(started: true, paired: false, wanted: [])
        await setup.refresh()
        #expect(reads.withLock { $0 } == 0)
        #expect(!setup.live.contains(.address))

        // Confirming pairing ends setup at once.
        setup.enterPair()
        r.info = try answer(started: true, paired: true, wanted: [])
        await setup.refresh()
        #expect(setup.closingState == .connected)
        #expect(reads.withLock { $0 } == 0)

        // Settings-only AddressStep remains explicitly openable and reads on demand.
        setup.jump(to: .address)
        #expect(setup.step == .address && setup.closingState == nil)
        await setup.address.read()
        #expect(setup.address.shown == "k3f9q2m7xa")
    }

    @Test("Post-setup agent OAuth returns focus to Life")
    func postSetupOAuthActivatesLife() async throws {
        let r = try Replay(started: true, paired: true)
        let setup = r.setup(step: .agents)
        defer { r.supervisor.stop(); setup.pause() }
        await setup.refresh()
        // Agent account completing sign-in in poll also activates Life.
        let pendingRow =
            #"[{"instanceId":"claude","label":"Claude","enabled":true,"ready":false,"signedIn":false,"canAddAccount":false,"canInstall":false,"canRemove":false,"canSignIn":true,"canSignOut":false,"canUpdate":false}]"#
        let signedRow =
            #"[{"instanceId":"claude","label":"Claude","enabled":true,"ready":true,"signedIn":true,"canAddAccount":false,"canInstall":false,"canRemove":false,"canSignIn":false,"canSignOut":true,"canUpdate":false}]"#
        r.replies["agent-service providers"] = (0, #"{"phase":"browser","url":"https://example.test/auth"}"#, "")
        await setup.signInAgent("claude")
        #expect(setup.agentSignIn?.instanceId == "claude")
        r.replies["agent-service providers"] = (0, pendingRow, "")
        await setup.readAgents(isPoll: true)
        #expect(r.activations == 0)
        r.replies["agent-service providers"] = (0, signedRow, "")
        await setup.readAgents(isPoll: true)
        #expect(setup.agentSignIn == nil && r.activations == 1)
    }

    @Test("A delayed browser link from a previous sign-in cannot take over a new attempt")
    func staleSignInLink() async throws {
        let r = try Replay(started: true, paired: true)
        let setup = r.setup(step: .agents)
        defer { r.supervisor.stop(); setup.pause() }
        r.replies["agent-service providers"] = (0, #"{"phase":"starting","flowId":"new"}"#, "")
        await setup.signInAgent("alpha")
        r.replies["agent-service providers"] = (
            0, #"{"phase":"waiting","flowId":"old","url":"https://example.test/stale"}"#, ""
        )
        let reads = r.ran.count
        r.holdRun = { _ in
            if r.ran.count >= reads + 2 { withUnsafeCurrentTask { $0?.cancel() } }
        }
        await Task { await setup.followAgents() }.value
        #expect(r.ran.count >= reads + 2)
        #expect(setup.agentSignIn?.step.flowId == "new")
        #expect(setup.agentSignIn?.step.url == nil)
    }

    @Test("Local status timeout is bounded well below URLSession default 60s")
    func boundedLocalStatusTimeout() {
        #expect(Status.localTimeout == 10)
    }

    @Test(
        "Early Mac Full Disk Access is required before init, persists across Quit & Reopen, and auto-advances on grant")
    func earlyFullDiskAccessRequiredBeforeInit() async throws {
        let r = try Replay(started: false, paired: false)
        r.info = try answer(started: false, paired: false, wanted: [], fullDiskAccess: false)
        let first = r.setup()
        defer { r.supervisor.stop(); first.pause() }
        await first.refresh()
        #expect(first.step == .computer)

        first.begin()
        #expect(first.step == .fullDiskAccess)
        // Advancing while Full Disk Access is missing is blocked, with zero init or provider sign-in calls.
        first.advance()
        #expect(first.step == .fullDiskAccess)
        #expect(r.ran.isEmpty)

        await first.checkFullDiskAccess()
        #expect(first.step == .fullDiskAccess)
        #expect(first.fullDiskAccessWhy?.contains("Quit & Reopen") == true)

        first.openFullDiskAccess()
        #expect(r.defaults.string(forKey: Setup.keptStep) == "full_disk_access")
        #expect(r.defaults.bool(forKey: Setup.returningFromSettings))
        #expect(r.opened.last?.absoluteString.contains("Privacy_AllFiles") == true)

        // Simulate macOS Quit & Reopen with FDA now granted on `life app` (zero gateway integrations needed pre-init).
        r.info = try answer(started: false, paired: false, wanted: [], fullDiskAccess: true)
        let reopened = r.setup()
        defer { reopened.pause() }
        await reopened.refresh()
        #expect(reopened.step == .computerScreen)
        #expect(reopened.fullDiskAccess)
        #expect(reopened.fullDiskAccessWhy == nil)
        #expect(r.defaults.string(forKey: Setup.keptStep) == "computer_screen")
        #expect(!r.defaults.bool(forKey: Setup.returningFromSettings))
        // The next page only looks at what macOS allows: nothing is asked or set up.
        #expect(r.ran.allSatisfy { $0 == ["computer-screen", "status"] })
    }

    @Test("Pre-existing Full Disk Access skips Step 2, while an unavailable probe stays blocked")
    func preExistingAndUnavailableFullDiskAccess() async throws {
        let r = try Replay(started: false, paired: false)
        r.info = try answer(started: false, paired: false, wanted: [], fullDiskAccess: true)
        let granted = r.setup()
        defer { r.supervisor.stop(); granted.pause() }
        await granted.refresh()
        granted.begin()
        #expect(granted.step == .computerScreen)

        let r2 = try Replay(started: false, paired: false)
        r2.info = try answer(started: false, paired: false, wanted: [], fullDiskAccess: nil)
        let unknown = r2.setup()
        defer { r2.supervisor.stop(); unknown.pause() }
        await unknown.refresh()
        unknown.begin()
        #expect(unknown.step == .fullDiskAccess)
        unknown.advance()
        #expect(unknown.step == .fullDiskAccess)
        await unknown.checkFullDiskAccess()
        #expect(unknown.fullDiskAccessWhy?.contains("couldn’t verify") == true)

        // An already-started install with revoked FDA is never trapped on Step 2 when stepping Back.
        let r3 = try Replay(started: true, paired: false)
        r3.info = try answer(started: true, paired: false, wanted: [], fullDiskAccess: false)
        let startedRevoked = r3.setup(step: .sources)
        defer { r3.supervisor.stop(); startedRevoked.pause() }
        await startedRevoked.refresh()
        #expect(!startedRevoked.live.contains(.fullDiskAccess))
    }
}

private struct DynamicAddressGateway: WebAddressGateway {
    let isReachable: @Sendable () -> Bool
    var onRead: (@Sendable () -> Void)? = nil

    func webAddress() async -> WebAddressStatus? {
        onRead?()
        guard isReachable() else { return nil }
        return try? JSONDecoder().decode(
            WebAddressStatus.self,
            from: Data(#"{"address":null,"expires":null,"name":"k3f9q2m7xa.hostedbyme.app"}"#.utf8))
    }

    func checkWebAddress(_ name: String) async -> WebAddressCheck? { nil }
    func pickWebAddress(_ name: String?, _ line: @escaping @MainActor (WebAddressPickLine) -> Void) async {
        // unused in this test
    }
}

@MainActor @Test("Menu rows explain progress and open permissions only for a blocked requirement")
func menuIntegrationStatus() throws {
    let pendant = try fixtureIntegration("pendant", ["state": "connecting"])
    #expect(pendant.menuStatus.contains("speech"))
    #expect(pendant.menuHelp.contains("phone"))
    let waiting = try fixtureIntegration("source:notes", ["state": "waiting_on_user"])
    #expect(waiting.menuOpensDiskAccess)
    let unknown = try fixtureIntegration("source:notes", ["state": "future"])
    #expect(!unknown.menuOpensDiskAccess)
    #expect(unknown.menuStatus == "Status unavailable")
    let photos = try fixtureIntegration(
        "source:notes",
        [
            "state": "waiting_on_user", "id": "source:photos", "storeAbsent": true,
            "why": "Life couldn’t find Photos Library.photoslibrary in Pictures.",
        ])
    #expect(!photos.menuOpensDiskAccess)
    #expect(photos.menuHelp.contains("Pictures"))

    let waSignedOut = try fixtureIntegration(
        "source:notes",
        [
            "state": "waiting_on_user", "id": "network:whatsapp", "needsSignIn": true,
            "requirements": [["kind": "sign_in", "with": "network", "done": false]],
            "why": "On your phone, open Life → Settings → Phone → Text and messaging → Messaging networks.",
        ])
    #expect(!waSignedOut.menuOpensDiskAccess)
    #expect(waSignedOut.menuShowsSignIn)

    // Healthy WhatsApp: shows holdings and plain privacy line, no troubleshooting notice.
    let waHealthy = try fixtureIntegration(
        "source:notes",
        [
            "state": "working", "id": "network:whatsapp",
            "requirements": [["kind": "sign_in", "with": "network", "done": true]],
            "holds": "48,000 messages since 2014",
            "privacy": "Link WhatsApp to read and send.",
        ])
    #expect(waHealthy.menuStatus == "48,000 messages since 2014")
    #expect(waHealthy.menuHelp == "Link WhatsApp to read and send.")
    #expect(!waHealthy.menuShowsSignIn)

    let voiceBroken = try fixtureIntegration(
        "pendant", ["id": "voice", "name": "Voice", "state": "broken", "why": "Speech service isn’t running."])
    #expect(voiceBroken.menuTitle == "Voice service stopped")
    #expect(voiceBroken.menuStatus == "Speech service isn’t running.")
    let voiceWorking = try fixtureIntegration("pendant", ["id": "voice", "name": "Voice", "state": "working"])
    #expect(voiceWorking.menuTitle == "Voice")
    #expect(pendant.menuTitle == pendant.name)
}
