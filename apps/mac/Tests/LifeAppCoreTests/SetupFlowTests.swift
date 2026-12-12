import CoreGraphics
import Foundation
import LifeAppWire
import LifeWire
import Testing

@testable import LifeAppCore

/// A made-up gateway for the web address: the name it shows and the lines a pick streams.
private struct Gateway: WebAddressGateway {
    var name: String? = "k3f9q2m7xa.hostedbyme.app"
    var lines: [WebAddressPickLine] = []
    var isReachable = true
    var readyAddress: String?

    func webAddress() async -> WebAddressStatus? {
        guard isReachable else { return nil }
        let address = readyAddress.map { #""\#($0)""# } ?? "null"
        let expires = readyAddress == nil ? "null" : #""2027-01-01T00:00:00Z""#
        let name = name.map { #""\#($0)""# } ?? "null"
        return try? JSONDecoder().decode(
            WebAddressStatus.self, from: Data(#"{"address":\#(address),"expires":\#(expires),"name":\#(name)}"#.utf8))
    }

    func checkWebAddress(_ name: String) async -> WebAddressCheck? { nil }

    func pickWebAddress(_ name: String?, _ line: @escaping @MainActor (WebAddressPickLine) -> Void) async {
        for each in lines { await line(each) }
    }
}

/// Setup on made-up ports: the helper answers what `replies` says (else nothing, exit 0), every run is kept, the window's
/// close is counted, and a short wait doesn't wait.
@MainActor private final class Replay {
    var info: Info
    var ran: [[String]] = []
    var streamed: [[String]] = []
    var closed = 0
    var replies: [String: SetupHost.Ran] = [:]
    var computerResult: Result<Computer, HelperReadFailure> = .failure(.unreachable)
    var languageResult: Result<LanguageMode, HelperReadFailure> = .success(.local)
    var integrations: [Integration] = []
    var afterWrite: (() -> Void)?
    var languageReader: (@MainActor ([String], Bool) async -> Result<LanguageMode, HelperReadFailure>)?
    let defaults: UserDefaults
    let supervisor: Supervisor

    init(started: Bool = true, paired: Bool = false) throws {
        info = try answer(started: started, paired: paired, wanted: [])
        let suite = "setup-flow-\(UUID().uuidString)"
        defaults = try #require(UserDefaults(suiteName: suite))
        defaults.removePersistentDomain(forName: suite)
        var read: (@MainActor () -> Info)?
        var readIntegrations: (@MainActor () -> [Integration])?
        supervisor = Supervisor(
            readInfo: { infoResult(read?()) },
            process: { _ in
                let p = Process()
                p.executableURL = URL(filePath: "/usr/bin/true")
                return p
            }, refreshVoice: { 0 }, readIntegrations: { _ in .success(readIntegrations?() ?? []) })
        read = { self.info }
        readIntegrations = { self.integrations }
    }

    func setup(step: SetupStep? = nil, gateway: Gateway = Gateway()) -> Setup {
        Setup(
            supervisor: supervisor, step: step,
            host: SetupHost(
                run: { args, _ in
                    self.ran.append(args)
                    if args.first == "settings", args.count > 1 { self.afterWrite?() }
                    return self.replies[args.joined(separator: " ")] ?? (0, "", "")
                },
                stream: { args, _ in
                    self.streamed.append(args); return 0
                }, computer: { self.computerResult },
                languageMode: { names, capable in
                    if let read = self.languageReader { return await read(names, capable) }
                    return self.languageResult
                },
                icloudAccounts: { "" },
                open: { _ in }, activate: {}, closeWindow: { self.closed += 1 }, signIn: { _, _, _ in },
                qrImage: { _ in
                    CGContext(
                        data: nil, width: 1, height: 1, bitsPerComponent: 8, bytesPerRow: 0,
                        space: CGColorSpaceCreateDeviceGray(), bitmapInfo: 0)?.makeImage()
                },
                defaults: defaults,
                sleep: { wait in
                    // The 3 s after a pairing passes at once; the code's 5 minutes don't pass in a test.
                    if wait > .seconds(10) { try await Task.sleep(for: wait) }
                }),
            gateway: { gateway })
    }
}

@MainActor @Suite struct SetupFlowTests {
    @Test("setup-pair-resume: read the old place without rewriting it or accepting it as a link")
    func resumePair() async throws {
        let replay = try Replay()
        defer { replay.supervisor.stop() }
        await replay.supervisor.refresh()
        replay.defaults.set("phone", forKey: Setup.keptStep)
        let setup = replay.setup()
        #expect(setup.step == .pair)
        #expect(replay.defaults.string(forKey: Setup.keptStep) == "phone")
        #expect(SetupStep.opened("phone", try setupCatalog()) == nil)
        setup.openPage("pair")
        #expect(replay.defaults.string(forKey: Setup.keptStep) == "pair")
    }

    @Test("setup-flow-order: steps come in the catalog's order, an answered one skipped, and the place is kept")
    func stepsInOrderSkippedAndKept() async throws {
        let replay = try Replay()
        let setup = replay.setup()
        defer { replay.supervisor.stop() }
        await replay.supervisor.refresh()
        await setup.address.read()
        // Started: "you" is answered. Not answered yet: the AI (not working), far (no pick), the copy (none).
        #expect(setup.live == [.computer, .ai, .langs, .sources, .messaging, .far, .backup, .pair, .address])
        #expect(setup.step == .computer && !setup.canGoBack)
        setup.advance()
        #expect(setup.step == .ai && setup.canGoBack)
        #expect(replay.defaults.string(forKey: Setup.keptStep) == "ai")
        setup.back()
        #expect(setup.step == .computer)
        setup.advance()
        // Opened again (macOS's Quit & Reopen): the same step.
        #expect(replay.setup().step == .ai)
    }

    @Test(
        "setup-flow-explicit-step: a step opened from outside stays though answered; the address is skipped without a name"
    )
    func explicitStepStaysAndAddressSkips() async throws {
        let replay = try Replay()
        let setup = replay.setup(gateway: Gateway(name: nil))
        await replay.supervisor.refresh()
        await setup.address.read()
        #expect(!setup.live.contains(.address) && !setup.live.contains(.you))
        setup.jump(to: .you)
        #expect(setup.step == .you && setup.live.contains(.you))
        setup.pause()
        #expect(!setup.live.contains(.you))
    }

    @Test(
        "setup-phone-pairs: pairing on the pairing step goes to the address, or ends setup when there is none to pick")
    func phonePairingGoesToAddressOrFinishes() async throws {
        for hasName in [true, false] {
            let replay = try Replay()
            replay.replies["pair --link"] = (0, "https://example.test/pair?code=ABC123\n", "")
            let setup = replay.setup(step: .pair, gateway: Gateway(name: hasName ? "k3f9q2m7xa.hostedbyme.app" : nil))
            await replay.supervisor.refresh()
            setup.enterPair()
            try await eventually { setup.pairingCode == "ABC123" }
            #expect(setup.qr != nil && !setup.pairedAtEntry)
            replay.info = try answer(paired: true, wanted: [])
            await setup.refresh()
            #expect(setup.paired)
            if hasName {
                try await eventually { setup.step == .address }
                #expect(replay.closed == 0)
            } else {
                try await eventually { replay.closed == 1 }
                #expect(replay.defaults.string(forKey: Setup.keptStep) == nil)
            }
        }
    }

    @Test("setup-phone-paired-at-entry: a phone already paired when he comes never closes the window")
    func aPhonePairedBeforeNeverCloses() async throws {
        let replay = try Replay(paired: true)
        let setup = replay.setup(step: .pair)
        await replay.supervisor.refresh()
        setup.enterPair()
        await setup.refresh()
        #expect(setup.pairedAtEntry && !setup.paired && replay.closed == 0)
    }

    @Test("web-address-phases: a pick ends ready, waiting, refused back at picking, or finishes later")
    func addressPickerPhases() async throws {
        let replay = try Replay()
        let cases: [([WebAddressPickLine], WebAddressPicker.Phase)] = [
            (
                [.stage(.name), .stage(.certificate), .done(address: "https://sam.hostedbyme.app")],
                .ready(address: "https://sam.hostedbyme.app")
            ),
            ([.stage(.name), .waiting], .waiting),
            ([.refused(why: "Taken.")], .picking),
            ([.error("Life’s gateway didn’t answer.")], .later),
        ]
        await replay.supervisor.refresh()
        defer { replay.supervisor.stop() }
        for (lines, phase) in cases {
            let picker = WebAddressPicker(supervisor: replay.supervisor) { Gateway(lines: lines) }
            await picker.read()
            #expect(picker.shown == "k3f9q2m7xa" && picker.picked == "k3f9q2m7xa" && picker.canContinue)
            await picker.pick()
            #expect(picker.phase == phase)
            if phase == .picking { #expect(picker.refused == "Taken.") }
        }
        // His own name, typed: Continue waits on the relay's word; no gateway leaves it finishing by itself.
        let alone = WebAddressPicker(supervisor: replay.supervisor) { nil }
        alone.pickOwn()
        alone.type("My Name!")
        #expect(alone.name == WebAddressName.typed("My Name!") && alone.check == .checking && !alone.canContinue)
        await alone.pick()
        #expect(alone.phase == .later)
    }
}

@MainActor @Test("setup-waits-for-catalog: retain a requested page and seed English only from the real catalog")
func waitsForCatalog() async throws {
    let replay = try Replay(started: false)
    let setup = replay.setup()
    defer { replay.supervisor.stop() }
    setup.openPage("langs")
    #expect(setup.catalog == nil && setup.langs.isEmpty && setup.live.isEmpty)
    await setup.refresh()
    #expect(setup.step == .langs && setup.catalog != nil && setup.langs.count == 1)
    let catalog = try setupCatalog()
    #expect(catalog.initialLanguage(for: "xx") == catalog.languages.first { $0.code == "en" }?.name)
    #expect(catalog.initialLanguage(for: "fr") == catalog.languages.first { $0.code == "fr" }?.name)
    setup.langs = ["French"]
    await setup.refresh()
    #expect(setup.langs == ["French"])
    setup.advance()
    #expect(setup.step == .sources)
}

@MainActor @Test("setup-far-does-not-skip-backup: refresh may mark Far known before ordinary or explicit departure")
func farKeepsCapturedNextStep() async throws {
    for explicit in [false, true] {
        let replay = try Replay()
        defer { replay.supervisor.stop() }
        let file = URL(filePath: #filePath).deletingLastPathComponent()
            .appending(path: "../../../../fixtures/wire/life/read_integrations.json").standardized
        let json = String(decoding: try Data(contentsOf: file), as: UTF8.self)
        let rows = try JSONSerialization.jsonObject(with: Data(json.utf8)) as? [[String: Any]] ?? []
        var ai = try #require(rows.first { $0["id"] as? String == "ai" })
        var far = ai["howFarBack"] as? [String: Any] ?? [:]
        far["picked"] = NSNull()
        ai["howFarBack"] = far
        replay.integrations = try JSONDecoder.life().decode(
            [Integration].self, from: JSONSerialization.data(withJSONObject: [ai]))
        await replay.supervisor.refresh()
        let setup = replay.setup(step: explicit ? .far : nil)
        if !explicit {
            replay.defaults.set("far", forKey: Setup.keptStep)
            // Model initialization reads the persisted place, as Quit & Reopen does.
        }
        let flow = explicit ? setup : replay.setup()
        #expect(flow.step == .far)
        replay.replies["settings"] = (0, "{\"sources\":[]}", "")
        replay.replies["backup check"] = (0, "{\"ready\":false}", "")
        replay.afterWrite = {
            var picked = far
            picked["picked"] = "2026-01-01"
            var changed = ai
            changed["howFarBack"] = picked
            do {
                replay.integrations = try JSONDecoder.life().decode(
                    [Integration].self,
                    from: JSONSerialization.data(withJSONObject: [changed]))
            } catch { Issue.record("invalid made-up integration fixture") }
        }
        await flow.read(from: "2026-01-01")
        #expect(flow.step == .backup)
        #expect(replay.defaults.string(forKey: Setup.keptStep) == "backup")
        flow.advance()
        #expect(flow.step == .pair)
        flow.jump(to: .far)
        replay.afterWrite = nil
        let refused = ["settings", "set", "backfillFrom", try HelperRead.json("2026-02-01"), "--setup"].joined(
            separator: " ")
        replay.replies[refused] = (1, "", "Could not save")
        await flow.read(from: "2026-02-01")
        #expect(flow.step == .far && flow.saveWhy != nil)
        replay.replies["backup check"] = (0, "{\"ready\":true}", "")
        await flow.readSettings()
        await flow.read(from: "2026-03-01")
        #expect(flow.step == .pair)
    }
}

@MainActor
@Test("setup-language-mode-failure-visible: retry reads actual capability and Continue leaves voice unchanged")
func languageFailureHasBothExits() async throws {
    let replay = try Replay()
    let setup = replay.setup(step: .langs)
    defer { replay.supervisor.stop(); setup.pause() }
    await setup.refresh()
    replay.languageResult = .failure(.decode)
    await setup.readLanguageMode()
    #expect(setup.languageMode == nil && setup.languageWhy != nil && setup.langsAnswer == "Continue")
    let file = URL(filePath: #filePath).deletingLastPathComponent()
        .appending(path: "../../../../fixtures/wire/life/life_computer.json").standardized
    replay.computerResult = .success(try JSONDecoder().decode(Computer.self, from: Data(contentsOf: file)))
    await setup.retryLanguages()
    #expect(setup.languageMode == nil && setup.languageWhy != nil)
    let before = replay.ran
    await setup.submitLangs()
    #expect(setup.step == .sources && replay.ran == before)
    setup.jump(to: .langs)
    replay.languageResult = .success(.local)
    await setup.retryLanguages()
    #expect(setup.languageMode == .local && setup.languageWhy == nil && setup.langsAnswer == "Continue")
    let command = ["setup-languages", try HelperRead.json(setup.langs.sorted())].joined(separator: " ")
    replay.replies[command] = (1, "", "Could not save")
    await setup.submitLangs()
    #expect(setup.step == .langs && setup.languageReadFailure == nil && setup.languageWhy != nil)
    let attempts = replay.ran.count
    await setup.submitLangs()
    #expect(setup.step == .langs && replay.ran.count > attempts)
}

@MainActor @Test("setup-language-mode-failure-visible: a late language answer never replaces the current selection")
func lateLanguageReadIsDiscarded() async throws {
    let replay = try Replay()
    let file = URL(filePath: #filePath).deletingLastPathComponent()
        .appending(path: "../../../../fixtures/wire/life/life_computer.json").standardized
    replay.computerResult = .success(try JSONDecoder().decode(Computer.self, from: Data(contentsOf: file)))
    let setup = replay.setup(step: .langs)
    defer { replay.supervisor.stop() }
    await setup.refresh()
    await setup.retryLanguages()
    let (stream, gate) = AsyncStream<LanguageMode>.makeStream()
    defer { gate.finish() }
    var reads = 0
    replay.languageReader = { _, _ in
        reads += 1
        if reads > 1 { return .success(.local) }
        for await mode in stream { return .success(mode) }
        return .failure(.decode)
    }
    let old = Task { await setup.readLanguageMode() }
    try await eventually { reads == 1 }
    setup.langs = ["French"]
    await setup.readLanguageMode()
    gate.yield(.scribe)
    await old.value
    #expect(setup.languageMode == .local && setup.modeLanguages == ["French"])
}

@MainActor @Test("setup-flow-order: the whole catalog can be replayed through model actions without app effects")
func replayEverySetupPage() async throws {
    let replay = try Replay(started: false)
    replay.replies["settings"] = (0, "{\"sources\":[]}", "")
    replay.replies["backup check"] = (0, "{\"ready\":false}", "")
    replay.replies["pair --link"] = (0, "life://pair?code=fixture-code", "")
    let computer = URL(filePath: #filePath).deletingLastPathComponent()
        .appending(path: "../../../../fixtures/wire/life/life_computer.json").standardized
    replay.computerResult = .success(try JSONDecoder().decode(Computer.self, from: Data(contentsOf: computer)))
    let setup = replay.setup(gateway: Gateway(lines: [.waiting]))
    defer { replay.supervisor.stop(); setup.pause() }
    await setup.refresh()
    #expect(setup.step == .computer)
    setup.begin()
    #expect(setup.step == .you)
    setup.name = "Sample Owner"
    #expect(setup.youAnswer != nil)
    setup.advance()
    #expect(setup.step == .ai)
    await setup.pick(.claude)
    #expect(setup.aiAnswer == "Continue")
    setup.advance()
    #expect(setup.step == .langs)
    await setup.retryLanguages()
    await setup.submitLangs()
    #expect(setup.step == .sources)
    await setup.connectOrAdvance()
    #expect(setup.step == .messaging)
    setup.advance()
    #expect(setup.step == .far)
    await setup.submitFar()
    #expect(setup.step == .backup)
    await setup.submitBackup()
    #expect(setup.step == .pair)
    setup.enterPair()
    try await eventually { setup.pairingCode == "fixture-code" }
    replay.info = try answer(paired: true, wanted: [])
    await setup.refresh()
    try await eventually { setup.step == .address }
    await setup.address.pick()
    #expect(setup.address.phase == .waiting)
    setup.finish()
    #expect(replay.closed == 1 && replay.defaults.string(forKey: Setup.keptStep) == nil)
}

@MainActor @Test("secondary backup read failures clear readiness and folders while settings still apply")
func secondaryBackupReadsReset() async throws {
    let replay = try Replay()
    let setup = replay.setup()
    defer { replay.supervisor.stop() }
    replay.replies["settings"] = (0, #"{"sources":["notes"]}"#, "")
    replay.replies["backup check"] = (0, #"{"ready":true}"#, "")
    replay.replies["backup folders"] = (0, #"[{"name":"Cloud","path":"/made-up/cloud"}]"#, "")
    await setup.readSettings(refreshVoice: false)
    await setup.readFolders()
    #expect(setup.hasBackup && setup.folders.count == 1)
    replay.replies["settings"] = (0, #"{"sources":["mail"]}"#, "")
    replay.replies["backup check"] = (1, "", "unavailable")
    replay.replies["backup folders"] = (1, "", "unavailable")
    await setup.readSettings(refreshVoice: false)
    await setup.readFolders()
    #expect(!setup.hasBackup && setup.sources == ["mail"] && setup.folders.isEmpty)
}

@MainActor @Test("web-address-stream-recovers: partial or empty progress never strands setup in making")
func partialWebAddressStreamFinishesLater() async throws {
    let replay = try Replay()
    await replay.supervisor.refresh()
    defer { replay.supervisor.stop() }
    for lines: [WebAddressPickLine] in [[], [.stage(.name)], [.stage(.name), .stage(.certificate)]] {
        let setup = replay.setup(step: .address, gateway: Gateway(lines: lines))
        await setup.address.read()
        await setup.address.pick()
        #expect(setup.address.phase == .later)
        #expect(setup.address.phase != .making)
        setup.finish()
    }
    let ready = "https://sam.hostedbyme.app"
    let picker = WebAddressPicker(supervisor: replay.supervisor) {
        Gateway(lines: [.stage(.name)], readyAddress: ready)
    }
    await picker.pick()
    #expect(picker.phase == .ready(address: ready))
    #expect(replay.closed == 3)
}

@MainActor @Test("mac-secondary-failures-visible: setup secondary failures persist independently and clear on recovery")
func secondarySetupFailuresSurface() async throws {
    let replay = try Replay()
    let setup = replay.setup()
    defer { replay.supervisor.stop() }
    replay.replies["settings"] = (0, #"{"sources":[]}"#, "")
    replay.replies["backup check"] = (1, "", "failed")
    await setup.readSettings()
    #expect(replay.supervisor.failures.contains { $0.id == "backupCheck" })
    replay.replies["voice status"] = (0, "{}", "")
    await setup.readVoiceKey()
    #expect(replay.supervisor.failures.contains { $0.id == "backupCheck" })
    replay.replies["backup folders"] = (0, "bad JSON", "")
    await setup.readFolders()
    #expect(replay.supervisor.failures.contains { $0.id == "backupFolders" })
    replay.replies["imessage-automation"] = (0, "bad JSON", "")
    await setup.readAutomation()
    #expect(setup.automation == .failed("Life couldn't check this Mac."))
    #expect(replay.supervisor.failures.contains { $0.id == "automation" })
    replay.replies["imessage-automation"] = (1, "", "failed")
    await setup.readAutomation()
    #expect(
        replay.supervisor.failures.contains { $0.id == "automation" && $0.reason == "Life couldn't check this Mac." })
    replay.replies["voice start --refresh"] = (-1, "", "failed")
    await setup.refreshVoiceConfiguration()
    #expect(replay.supervisor.failures.contains { $0.id == "voiceRefresh" })
    replay.replies["backup check"] = (0, #"{"ready":false}"#, "")
    replay.replies["backup folders"] = (0, "[]", "")
    replay.replies["voice start --refresh"] = (0, "", "")
    await setup.readSettings()
    await setup.readFolders()
    await setup.refreshVoiceConfiguration()
    #expect(replay.supervisor.failures.map(\.id) == ["automation"])
}

@MainActor @Test("phone validation stays inline on You and init receives a cleaned valid number")
func phoneValidationStaysOnYou() throws {
    let replay = try Replay(started: false)
    let setup = replay.setup()
    defer { replay.supervisor.stop() }
    setup.name = "Sam"
    setup.ai = .claude
    for invalid in ["06123456", "+12", "not a phone"] {
        setup.phone = invalid
        #expect(setup.hasInvalidPhone && setup.youAnswer == nil)
    }
    for valid in ["", "+33 (612) 345-678"] {
        setup.phone = valid
        #expect(!setup.hasInvalidPhone && setup.youAnswer != nil)
    }
    let command = try #require(setup.aiCommand)
    let at = try #require(command.firstIndex(of: "--phone"))
    #expect(command[at + 1] == "+33612345678")
}

@MainActor
@Test("mac-secondary-failures-visible: first-run address reads are quiet; setup close clears only setup errors")
func firstRunAndClosedSetupFailures() async throws {
    let replay = try Replay(started: false)
    await replay.supervisor.refresh()
    defer { replay.supervisor.stop() }
    let picker = WebAddressPicker(supervisor: replay.supervisor) { nil }
    await picker.read()
    #expect(replay.supervisor.failures.isEmpty && !replay.supervisor.isBroken)
    replay.info = try answer(started: true, wanted: [])
    await replay.supervisor.refresh()
    await picker.read()
    #expect(replay.supervisor.failures.contains { $0.id == "webAddress" && $0.canDismiss })
    let setup = replay.setup()
    for operation: Supervisor.Operation in [
        .computer, .settings, .backupCheck, .backupFolders, .voiceStatus, .automation,
    ] {
        replay.supervisor.report(.exited, for: operation)
    }
    replay.supervisor.report(.exited, for: .voiceImport)
    setup.pause()
    #expect(replay.supervisor.failures.map(\.id) == ["voiceImport"])
    replay.supervisor.dismiss("voiceImport")
    #expect(!replay.supervisor.isBroken)
}

@MainActor
@Test("setup-sources-refusal-visible: a refused sources write stays on its row and the voice step, never advancing")
internal func refusedSourcesWriteIsShownAndHolds() async throws {
    let replay: Replay = try Replay()
    defer { replay.supervisor.stop() }
    let file: URL = .init(filePath: #filePath).deletingLastPathComponent()
        .appending(path: "../../../../fixtures/wire/life/read_integrations.json").standardized
    let rows: [[String: Any]] = try JSONSerialization.jsonObject(with: Data(contentsOf: file)) as? [[String: Any]] ?? []
    let notes: [String: Any] = try #require(rows.first { $0["id"] as? String == "source:notes" })
    replay.integrations = try JSONDecoder.life().decode(
        [Integration].self, from: JSONSerialization.data(withJSONObject: [notes]))
    await replay.supervisor.refresh()
    replay.replies["settings"] = (0, "{\"sources\":[]}", "")
    for name in ["notes", "voice"] {
        let write: String = ["settings", "set", "sources", try HelperRead.json([name]), "--setup"].joined(
            separator: " ")
        replay.replies[write] = (1, "", "Could not save")
    }

    let setup: Setup = replay.setup(step: .sources)
    defer { setup.pause() }
    await setup.refresh()
    setup.toggle(try #require(setup.sourceIntegrations.first))
    await setup.connectOrAdvance()
    #expect(setup.rowWhy["source:notes"]?.contains("Could not save") == true)
    #expect(setup.step == .sources && setup.hasFreshTickedSources)

    let computer: URL = .init(filePath: #filePath).deletingLastPathComponent()
        .appending(path: "../../../../fixtures/wire/life/life_computer.json").standardized
    replay.computerResult = .success(try JSONDecoder().decode(Computer.self, from: Data(contentsOf: computer)))
    setup.jump(to: .langs)
    await setup.retryLanguages()
    await setup.submitLangs()
    #expect(replay.ran.contains { $0.first == "setup-languages" })
    #expect(setup.step == .langs && setup.languageWhy?.contains("Could not save") == true)
}

@MainActor @Test("codex-setup-installed: Codex needs only its own sign-in")
internal func codexSetup() async throws {
    let replay: Replay = try Replay(started: true)
    let setup: Setup = replay.setup(step: .ai)
    defer { replay.supervisor.stop(); setup.pause() }
    await setup.refresh()
    await setup.pick(.codexCLI)
    #expect(replay.streamed == [["sign-in", "codex"]])
    #expect(replay.ran.contains(["ai", "codex"]))
    #expect(setup.aiAnswer == "Continue")
}
