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

    @Test("A Google return focuses setup and a successful connection cannot reopen a stale consent prompt")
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
        r.replies["connect-google a@example.test"] = (0, "", "")
        await setup.connectOrAdvance()
        #expect(r.activations == 2 && !setup.hasFreshTickedSources && !setup.isGoogleConnected)
        await setup.connectOrAdvance()
        #expect(r.ran.filter { $0.first == "connect-google" }.count == 2 && setup.step == .messaging)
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

    @Test("Check again confirms pairing with the Mac, hides the QR and advances without issuing a second code")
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
        try await eventually { setup.step == .address }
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

    @Test("Transient webAddress failure after pairing shows retry and recovers into AddressStep")
    func transientAddressFailureStaysOnPair() async throws {
        let r = try Replay()
        let isReachable = OSAllocatedUnfairLock(initialState: false)
        let gateway = DynamicAddressGateway { isReachable.withLock { $0 } }
        r.info = try answer(started: true, paired: false, wanted: [])
        let setup = r.setup(step: .pair, gateway: gateway)
        defer { r.supervisor.stop(); setup.pause() }
        r.replies["pair --link"] = (0, "https://example.test/pair?code=ABC123", "")
        await setup.refresh()
        setup.enterPair()
        try await eventually { setup.qr != nil }
        r.info = try answer(started: true, paired: true, wanted: [])
        await setup.checkPhone()
        try await eventually { setup.pairCheckNote?.contains("web address") == true }
        #expect(setup.step == .pair)
        #expect(r.closed == 0)
        #expect(setup.address.lastReadFailed)

        isReachable.withLock { $0 = true }
        await setup.retryAddressAfterPair()
        #expect(setup.step == .address)
        #expect(setup.pairCheckNote == nil)
        #expect(!setup.address.lastReadFailed)
    }

    @Test("Local status timeout is bounded well below URLSession default 60s")
    func boundedLocalStatusTimeout() {
        #expect(Status.localTimeout == 10)
    }
}

private struct DynamicAddressGateway: WebAddressGateway {
    let isReachable: @Sendable () -> Bool

    func webAddress() async -> WebAddressStatus? {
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
