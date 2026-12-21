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

    @Test("A Google return focuses setup, unticks on failure to avoid loops, and retries cleanly when re-ticked")
    func googleReturn() async throws {
        let r = try Replay()
        r.integrations = [try fixtureIntegration("source:notes", ["id": "google"])]
        let setup = r.setup(step: .sources)
        defer { r.supervisor.stop(); setup.pause() }
        await setup.refresh()
        setup.toggle(r.integrations[0])
        setup.googleEmail = "a@example.test"
        r.replies["connect-google a@example.test"] = (1, "", "Could not check Google permissions. private detail")
        await setup.connectOrAdvance()
        #expect(setup.sourceFeedback?.contains("verify Google") == true && r.activations == 1)
        #expect(!setup.ticked.contains("google") && setup.googleEmail == "a@example.test")

        // Exact server SIGN_IN_NOT_FINISHED string stays soft ("may have blocked"), never hard "admin blocked Life".
        setup.toggle(r.integrations[0])
        r.replies["connect-google a@example.test"] = (
            1, "",
            "Sign-in wasn't finished. If you use Google Workspace, your admin may have blocked Life. Try again or skip for now."
        )
        await setup.connectOrAdvance()
        #expect(setup.rowWhy["google"]?.contains("may have blocked") == true)
        #expect(setup.rowWhy["google"]?.contains("admin blocked Life") == false)
        #expect(!setup.ticked.contains("google"))

        // Explicit Workspace admin block produces the hard actionable copy without trapping Connect.
        setup.toggle(r.integrations[0])
        r.replies["connect-google a@example.test"] = (1, "", "oauth error: admin_policy_enforced")
        await setup.connectOrAdvance()
        #expect(setup.rowWhy["google"]?.contains("Google Workspace admin blocked Life") == true)
        #expect(!setup.ticked.contains("google"))

        // Re-ticking retries cleanly and advances on success without reopening a stale prompt.
        setup.toggle(r.integrations[0])
        r.replies["connect-google a@example.test"] = (0, "", "")
        await setup.connectOrAdvance()
        #expect(r.activations == 4 && !setup.hasFreshTickedSources && !setup.isGoogleConnected)
        await setup.connectOrAdvance()
        #expect(r.ran.filter { $0.first == "connect-google" }.count == 4 && setup.step == .messaging)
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

    @Test("A missing settings reply blocks writes, then an already enabled WhatsApp source can continue")
    func whatsApp() async throws {
        let r = try Replay()
        let setup = r.setup(step: .messaging)
        defer { r.supervisor.stop(); setup.pause() }
        await setup.refresh()
        r.replies["settings"] = (1, "", "private")
        await setup.enableWhatsAppReader()
        #expect(setup.saveWhy != nil && !setup.whatsAppSaved)
        r.replies["settings"] = (0, #"{"sources":["whatsapp"]}"#, "")
        await setup.enableWhatsAppReader()
        #expect(setup.whatsAppSaved && setup.messagingAnswer == "Continue" && setup.saveWhy == nil)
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
        #expect(setup.folder?.name == "iCloud Drive" && setup.backupAnswer == "Back up here")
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
        #expect(setup.paired && setup.qr == nil && setup.pairingCode.isEmpty)
        try await eventually { r.closed == 1 }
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

    @Test("Fresh install reads web address once when started flips mid-window so Address precedes Pair")
    func freshInstallReadsAddressOnceBeforePair() async throws {
        let r = try Replay(started: false, paired: false)
        let reads = OSAllocatedUnfairLock(initialState: 0)
        let isReachable = OSAllocatedUnfairLock(initialState: true)
        let gateway = DynamicAddressGateway(
            isReachable: { isReachable.withLock { $0 } },
            onRead: { reads.withLock { $0 += 1 } }
        )
        let setup = r.setup(step: .backup, gateway: gateway)
        defer { r.supervisor.stop(); setup.pause() }
        await setup.refresh()
        // Before init (`started == false`), no gateway read occurred and address isn't live yet.
        #expect(reads.withLock { $0 } == 0)
        #expect(setup.address.shown == nil)

        // Host starts mid-window: refresh latches one address read and does not spam on subsequent polls.
        r.info = try answer(started: true, paired: false, wanted: [])
        await setup.refresh()
        #expect(reads.withLock { $0 } == 1)
        #expect(setup.address.shown == "k3f9q2m7xa")
        await setup.refresh()
        #expect(reads.withLock { $0 } == 1)

        // Reopening after pause re-reads web address cleanly.
        setup.pause()
        await setup.refresh()
        #expect(reads.withLock { $0 } == 2)

        // Leaving Backup lands on Address before Pair, and Back works from Address.
        await setup.advanceFromBackup()
        #expect(setup.step == .address && setup.canGoBack)
        setup.advance()
        #expect(setup.step == .pair)
    }

    @Test("Post-setup voice ChatGPT sign-in and agent OAuth return focus to Life")
    func postSetupOAuthActivatesLife() async throws {
        let r = try Replay(started: true, paired: true)
        r.replies["sign-in codex scope"] = (0, #"{"scope":"separate"}"#, "")
        let setup = r.setup(step: .agents)
        defer { r.supervisor.stop(); setup.pause() }
        await setup.refresh()
        setup.ai = .codexCLI
        setup.flows["ai"] = Flow(lines: [])
        await setup.signInForVoice()
        #expect(r.activations == 1)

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
        #expect(r.activations == 1)
        r.replies["agent-service providers"] = (0, signedRow, "")
        await setup.readAgents(isPoll: true)
        #expect(setup.agentSignIn == nil && r.activations == 2)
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
        #expect(reopened.step == .you)
        #expect(reopened.fullDiskAccess)
        #expect(reopened.fullDiskAccessWhy == nil)
        #expect(r.defaults.string(forKey: Setup.keptStep) == "you")
        #expect(!r.defaults.bool(forKey: Setup.returningFromSettings))
        #expect(r.ran.isEmpty)
    }

    @Test("Pre-existing Full Disk Access skips Step 2 directly to You, while an unavailable probe stays blocked")
    func preExistingAndUnavailableFullDiskAccess() async throws {
        let r = try Replay(started: false, paired: false)
        r.info = try answer(started: false, paired: false, wanted: [], fullDiskAccess: true)
        let granted = r.setup()
        defer { r.supervisor.stop(); granted.pause() }
        await granted.refresh()
        granted.begin()
        #expect(granted.step == .you)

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
    let archive = try fixtureIntegration(
        "source:notes",
        [
            "state": "connecting", "id": "network:whatsapp", "why": "Waiting for a copy", "backfill": "Reading history",
        ])
    #expect(!archive.menuOpensDiskAccess)
    #expect(archive.menuStatus == "Waiting for a copy")
    #expect(archive.menuHelp.contains("WhatsApp"))
    let photos = try fixtureIntegration(
        "source:notes",
        [
            "state": "waiting_on_user", "id": "source:photos", "storeAbsent": true,
            "why": "Life couldn’t find Photos Library.photoslibrary in Pictures.",
        ])
    #expect(!photos.menuOpensDiskAccess)
    #expect(photos.menuHelp.contains("Pictures"))

    // Missing Full Disk Access on WhatsApp: access button only, no sending sign-in.
    let waNoAccess = try fixtureIntegration(
        "source:notes",
        [
            "state": "waiting_on_user", "id": "network:whatsapp", "needsSignIn": true,
            "why": "Turn on Full Disk Access for Life in System Settings.",
        ])
    #expect(waNoAccess.menuOpensDiskAccess)
    #expect(!waNoAccess.menuShowsSignIn)

    // Absent Desktop file: Desktop recovery text, no access prompt and no sending sign-in.
    let waAbsent = try fixtureIntegration(
        "source:notes",
        [
            "state": "broken", "id": "network:whatsapp", "storeAbsent": true, "needsSignIn": true,
            "requirements": [["kind": "permission", "check": "full_disk_access", "done": true]],
            "why":
                "Life can’t find WhatsApp’s local chats on this Mac. Open WhatsApp Desktop on this Mac and link it if it shows a QR code.",
        ])
    #expect(!waAbsent.menuOpensDiskAccess)
    #expect(!waAbsent.menuShowsSignIn)
    #expect(waAbsent.menuStatus.contains("WhatsApp Desktop"))
    #expect(waAbsent.menuHelp.contains("QR code"))

    // First copy in progress: shows copying count in menuStatus, no sending sign-in.
    let waCopying = try fixtureIntegration(
        "source:notes",
        [
            "state": "connecting", "id": "network:whatsapp",
            "requirements": [["kind": "permission", "check": "full_disk_access", "done": true]],
            "backfill": "Copying WhatsApp chats (4,000 archived records saved)",
            "holds": "4,000 messages since 2019",
        ])
    #expect(waCopying.menuStatus == "Copying WhatsApp chats (4,000 archived records saved)")
    #expect(!waCopying.menuShowsSignIn)

    // Sending-only unavailable: offers bridge sign-in, not Full Disk Access.
    let waReadOnly = try fixtureIntegration(
        "source:notes",
        [
            "state": "waiting_on_user", "id": "network:whatsapp", "needsSignIn": true,
            "requirements": [["kind": "permission", "check": "full_disk_access", "done": true]],
            "why": "Reconnect in Life → Settings → Messaging to send again.",
        ])
    #expect(!waReadOnly.menuOpensDiskAccess)
    #expect(waReadOnly.menuShowsSignIn)

    // Healthy WhatsApp: shows holdings and plain privacy line, no troubleshooting notice.
    let waHealthy = try fixtureIntegration(
        "source:notes",
        [
            "state": "working", "id": "network:whatsapp",
            "requirements": [["kind": "permission", "check": "full_disk_access", "done": true]],
            "holds": "48,000 messages since 2014",
            "privacy": "Read from the WhatsApp app on this Mac.",
        ])
    #expect(waHealthy.menuStatus == "48,000 messages since 2014")
    #expect(waHealthy.menuHelp == "Read from the WhatsApp app on this Mac.")
    #expect(!waHealthy.menuShowsSignIn)
}
