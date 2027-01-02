import CoreGraphics
import Foundation
import LifeAppWire
import LifeWire
import Testing
import Wire
import os

@testable import LifeAppCore

/// A made-up gateway for the web address: the name it shows and the lines a pick or change streams.
struct SetupReplayGateway: WebAddressGateway {
    var name: String? = "k3f9q2m7xa.hostedbyme.app"
    var lines: [WebAddressPickLine] = []
    var changeLines: [WebAddressPickLine]?
    var isReachable = true
    var currentAddress: String?
    var readyAddress: String?
    var expires: String?
    var canChange = false
    var pendingName: String?

    func webAddress() async -> WebAddressStatus? {
        guard isReachable else { return nil }
        let addressVal = currentAddress ?? readyAddress
        let address = addressVal.map { #""\#($0)""# } ?? "null"
        let expiresVal = expires ?? (readyAddress == nil ? nil : "2099-01-01T00:00:00Z")
        let expires = expiresVal.map { #""\#($0)""# } ?? "null"
        let name = name.map { #""\#($0)""# } ?? "null"
        let pending = pendingName.map { #""\#($0)""# } ?? "null"
        return try? JSONDecoder().decode(
            WebAddressStatus.self,
            from: Data(
                #"{"address":\#(address),"canChange":\#(canChange),"expires":\#(expires),"name":\#(name),"pendingName":\#(pending)}"#
                    .utf8))
    }

    func checkWebAddress(_ name: String) async -> WebAddressCheck? { nil }

    func pickWebAddress(_ name: String?, _ line: @escaping @MainActor (WebAddressPickLine) -> Void) async {
        for each in lines { await line(each) }
    }

    func changeWebAddress(_ name: String, _ line: @escaping @MainActor (WebAddressPickLine) -> Void) async {
        for each in (changeLines ?? lines) { await line(each) }
    }
}

/// A gateway whose first `webAddress()` read waits on `stream` so tests can verify late reads are discarded.
@MainActor
private final class SlowFirstWebAddressGateway: WebAddressGateway {
    var reads = 0
    let stream: AsyncStream<WebAddressStatus?>
    let second: WebAddressStatus

    init(stream: AsyncStream<WebAddressStatus?>, second: WebAddressStatus) {
        self.stream = stream
        self.second = second
    }

    func webAddress() async -> WebAddressStatus? {
        reads += 1
        if reads > 1 { return second }
        for await answer in stream { return answer }
        return nil
    }

    func checkWebAddress(_ name: String) async -> WebAddressCheck? { nil }
    func pickWebAddress(_ name: String?, _ line: @escaping @MainActor (WebAddressPickLine) -> Void) async {}
}

/// Setup on made-up ports: the helper answers what `replies` says (else nothing, exit 0), every run is kept, the window's
/// close is counted, and a short wait doesn't wait.
@MainActor final class Replay {
    var info: Info
    var ran: [[String]] = []
    var restoreInputs: [String?] = []
    var streamed: [[String]] = []
    var closed = 0, activations = 0
    var replies: [String: SetupHost.Ran] = [:]
    var computerResult: Result<Computer, HelperReadFailure> = .failure(.unreachable)
    var languageResult: Result<LanguageMode, HelperReadFailure> = .success(.local)
    var integrations: [Integration] = []
    var afterWrite: (() -> Void)?
    /// Holds a helper run until it returns, as a sign-in waiting on his browser does.
    var holdRun: (@MainActor ([String]) async -> Void)?
    /// A long wait that passes at once: a helper read's limit.
    var passedLimit: Duration?
    /// Optional hook invoked on each supervisor `readInfo` (including `restart()`), plus total read count.
    var onReadInfo: (@MainActor () async -> Void)?
    var readInfoCount = 0
    var opened: [URL] = []
    var icloud = ""
    var languageReader: (@MainActor ([String], Bool) async -> Result<LanguageMode, HelperReadFailure>)?
    let defaults: UserDefaults
    let supervisor: Supervisor

    init(
        started: Bool = true, paired: Bool = false, fullDiskAccess: Bool? = true,
        now: @escaping @MainActor () -> Date = { Date() }
    ) throws {
        info = try answer(started: started, paired: paired, wanted: [], fullDiskAccess: fullDiskAccess)
        let suite = "setup-flow-\(UUID().uuidString)"
        defaults = try #require(UserDefaults(suiteName: suite))
        defaults.removePersistentDomain(forName: suite)
        var read: (@MainActor () async -> Info)?
        var readIntegrations: (@MainActor () -> [Integration])?
        supervisor = Supervisor(
            readInfo: { infoResult(await read?()) },
            process: { _ in
                let p = Process()
                p.executableURL = URL(filePath: "/usr/bin/true")
                return p
            }, refreshVoice: { 0 }, readIntegrations: { _ in .success(readIntegrations?() ?? []) }, now: now)
        read = {
            self.readInfoCount += 1
            await self.onReadInfo?()
            return self.info
        }
        readIntegrations = { self.integrations }
    }

    func setup(
        step: SetupStep? = nil, gateway: any WebAddressGateway = SetupReplayGateway(),
        pageID: String? = nil,
        streamHandler: (@MainActor ([String], @escaping @MainActor (String) -> Void) async -> Int32)? = nil,
        isWindowVisible: @escaping @MainActor () -> Bool = { true },
        playClip: @escaping @MainActor (Data?) -> Bool = { _ in true }
    ) -> Setup {
        Setup(
            supervisor: supervisor, step: step,
            host: SetupHost(
                run: { args, input in
                    if args.prefix(2) == ["move", "restore"] { self.restoreInputs.append(input) }
                    self.ran.append(args)
                    await self.holdRun?(args)
                    if args.first == "settings", args.count > 1 { self.afterWrite?() }
                    return self.replies[args.joined(separator: " ")] ?? (0, "", "")
                },
                stream: { args, line in
                    self.streamed.append(args)
                    if let streamHandler { return await streamHandler(args, line) }
                    return 0
                }, computer: { self.computerResult },
                languageMode: { names, capable in
                    if let read = self.languageReader { return await read(names, capable) }
                    return self.languageResult
                },
                icloudAccounts: { self.icloud },
                open: { self.opened.append($0) }, activate: { self.activations += 1 },
                closeWindow: { self.closed += 1 },
                signIn: { _, _, _, _ in },
                qrImage: { _ in
                    CGContext(
                        data: nil, width: 1, height: 1, bitsPerComponent: 8, bytesPerRow: 0,
                        space: CGColorSpaceCreateDeviceGray(), bitmapInfo: 0)?.makeImage()
                },
                defaults: defaults,
                sleep: { wait in
                    // The 3 s after a pairing passes at once; the code's 5 minutes don't pass in a test.
                    if wait > .seconds(10), wait != self.passedLimit { return try await Task.sleep(for: wait) }
                    // A poll whose wait never suspends would hold the main actor, and the test with it, for good.
                    await Task.yield()
                }, isWindowVisible: isWindowVisible, playClip: playClip),
            gateway: { gateway },
            pageID: pageID)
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
        // Explicit visits never overwrite the durable first-run cursor.
        #expect(replay.defaults.string(forKey: Setup.keptStep) == "phone")
    }

    @Test(
        "setup-backup-closing: saving the key on deferred backup transitions cleanly to the closing state without bouncing to address"
    )
    func savedBackupLeadsToClosingState() async throws {
        let replay = try Replay(paired: true)
        defer { replay.supervisor.stop() }
        await replay.supervisor.refresh()
        let setup = replay.setup(step: .backup)
        setup.backupKey = "sample"
        setup.hasBackup = true
        #expect(setup.step == .backup && !setup.live.contains(.address))
        replay.replies["backup key-saved"] = (1, "", "")
        await setup.savedKey()
        #expect(setup.backupKey == "sample" && setup.backupWhy == "Life couldn’t save that. Try again.")
        replay.replies["backup key-saved"] = nil
        await setup.savedKey()
        #expect(setup.backupKey == nil && setup.closingState == .connected)
        await setup.savedKey()  // A repeated tap is a no-op.
        #expect(setup.closingState == .connected)
    }

    @Test("setup-backup-key-unsaved: the key comes back after a restart until he says he saved it, then never again")
    func unsavedKeyComesBack() async throws {
        let replay = try Replay()
        defer { replay.supervisor.stop() }
        replay.info = try answer(paired: true, wanted: [], backupKeyUnsaved: true)
        #expect(Setup.needsSetup(replay.info) && Setup.unsavedKeyPage(replay.info) == .backup)
        replay.replies["backup unsaved-key"] = (0, "MADE-UP-KEY\n", "")
        let setup = replay.setup(pageID: "backup")
        await setup.refresh()
        #expect(setup.step == .backup && setup.backupKey == "MADE-UP-KEY")
        #expect(setup.provider == "your cloud")
        await setup.savedKey()
        #expect(replay.ran.contains(["backup", "key-saved"]))
        // Life asks again what is left, so nothing opens setup for a key already saved.
        replay.info = try answer(paired: true, wanted: [])
        try await eventually { replay.supervisor.info.map { !Setup.needsSetup($0) } == true }
        replay.info = try answer(paired: true, wanted: [], backupKeyUnsaved: true)
        // The helper's older answer still says unsaved: it brings nothing back.
        await setup.refresh()
        #expect(setup.backupKey == nil && setup.closingState == .connected)
        #expect(replay.ran.filter { $0 == ["backup", "unsaved-key"] }.count == 1)
        // A backup set before this version has no key waiting: never asked, never shown.
        let done = try Replay(paired: true)
        defer { done.supervisor.stop() }
        let other = done.setup()
        await other.refresh()
        #expect(other.backupKey == nil && !done.ran.contains(["backup", "unsaved-key"]))
    }

    @Test("setup-backup-key-unread: a key that can't be read is asked for again, and setup can't end before it")
    func unreadKeyIsAskedAgain() async throws {
        let replay = try Replay()
        defer { replay.supervisor.stop() }
        replay.info = try answer(paired: true, wanted: [], backupKeyUnsaved: true)
        replay.replies["backup unsaved-key"] = (1, "", "made-up failure")
        let setup = replay.setup(pageID: "backup")
        await setup.refresh()
        #expect(setup.step == .backup && setup.isKeyUnread && setup.isKeyReadFailed)
        setup.advance()
        #expect(setup.closingState == nil && setup.step == .backup)
        await setup.refresh()
        #expect(setup.closingState == nil && setup.backupKey == nil)
        replay.replies["backup unsaved-key"] = (0, "MADE-UP-KEY\n", "")
        await setup.refresh()
        #expect(setup.closingState == nil && setup.step == .backup)
        #expect(setup.backupKey == "MADE-UP-KEY" && !setup.isKeyUnread && !setup.isKeyReadFailed)
    }

    @Test(
        "setup-pair-again: Pair an app after a phone paired in this same setup shows a new code, never the last phone")
    func pairPageOpensAfresh() async throws {
        let replay = try Replay()
        replay.replies["pair --link"] = (0, "https://example.test/pair?code=ABC123\n", "")
        let setup = replay.setup(step: .pair)
        defer { replay.supervisor.stop(); setup.pause() }
        await setup.refresh()
        setup.pairing.enter()
        try await eventually { setup.pairing.code == "ABC123" }
        replay.info = try answer(paired: true, wanted: [])
        await setup.refresh()
        #expect(setup.pairing.mode == .paired && setup.closingState == .connected && setup.pairing.code.isEmpty)

        setup.openPage("pair")
        #expect(setup.step == .pair && setup.pairing.mode == .app && setup.closingState == nil)
        try await eventually { setup.pairing.code == "ABC123" }
    }

    @Test("setup-backup-key-hung: a key read that hangs is ended at its limit, said, and asked for again")
    func hungKeyReadEnds() async throws {
        let replay = try Replay()
        defer { replay.supervisor.stop() }
        replay.info = try answer(paired: true, wanted: [], backupKeyUnsaved: true)
        replay.replies["backup unsaved-key"] = (0, "MADE-UP-KEY\n", "")
        replay.passedLimit = .seconds(15)
        var ended = 0
        replay.holdRun = { args in
            guard args == ["backup", "unsaved-key"] else { return }
            do { try await Task.sleep(for: .seconds(30)) } catch { ended += 1 }
        }
        let setup = replay.setup(pageID: "backup")
        await setup.refresh()
        #expect(ended == 1 && setup.backupKey == nil && setup.isKeyUnread && setup.isKeyReadFailed)
        replay.holdRun = nil
        replay.passedLimit = nil
        await setup.refresh()
        #expect(setup.backupKey == "MADE-UP-KEY" && !setup.isKeyReadFailed)
    }

    @Test("setup-menu-opens: Set up Life opens the unsaved key, then Pair, then the first page again")
    func menuOpens() async throws {
        #expect(Setup.startPage(nil) == nil)
        #expect(Setup.startPage(try answer(started: false, paired: false)) == nil)
        #expect(Setup.startPage(try answer(paired: false)) == .pair)
        #expect(Setup.startPage(try answer(paired: false, backupKeyUnsaved: true)) == .backup)
        #expect(Setup.startPage(try answer(paired: true)) == nil)
        let replay = try Replay(paired: true)
        defer { replay.supervisor.stop() }
        await replay.supervisor.refresh()
        let setup = replay.setup()
        // Where he left off in a page of its own is not where a finished setup starts again.
        setup.jump(to: .langs)
        setup.openPage(nil)
        #expect(setup.step == .computer && setup.closingState == nil)
    }

    @Test("setup-review: a finished setup walks the first-run pages again from the first, then ends")
    func reviewSetup() async throws {
        let replay = try Replay(paired: true)
        defer { replay.supervisor.stop() }
        await replay.supervisor.refresh()
        let setup = replay.setup()
        setup.openPage(nil)
        #expect(setup.step == .computer && setup.closingState == nil && !setup.canGoBack)
        // Sources and messaging share one dot.
        #expect(setup.progressSteps == setup.live.filter { $0 != .messaging })
        while setup.closingState == nil, setup.step != .pair { setup.advance() }
        #expect(setup.step == .pair)
        setup.advance()
        #expect(setup.closingState == .connected)
    }

    @Test("setup-power-unlock-alone: saved on their own page, both end setup, never on Welcome")
    func alonePagesClose() async throws {
        for paired in [true, false] {
            let replay = try Replay(paired: paired)
            defer { replay.supervisor.stop() }
            replay.replies["settings never-sleep plugged-in"] = (0, #"{"granted":true}"#, "")
            let setup = replay.setup(pageID: "power")
            await setup.refresh()
            #expect(setup.step == .power)
            setup.choosePower(.pluggedIn)
            await setup.submitPower()
            #expect(setup.closingState == (paired ? .connected : .pairLater))
        }
    }

    @Test("setup-languages-again: the page starts from the languages he saved, never this Mac's own")
    func languagesStartFromSaved() async throws {
        let replay = try Replay(paired: true)
        defer { replay.supervisor.stop() }
        replay.info = try answer(paired: true, wanted: [], languages: ["French", "Thai"])
        let setup = replay.setup(pageID: "langs")
        await setup.refresh()
        #expect(setup.langs == ["French", "Thai"])
        // His own picks on the page are never undone by a later read.
        setup.toggle("German")
        await setup.refresh()
        #expect(setup.langs == ["French", "Thai", "German"])
    }

    @Test(
        "setup-flow-order: first run connects apps and offers backup before pairing, answered pages skipped")
    func stepsInOrderSkippedAndKept() async throws {
        let replay = try Replay()
        let setup = replay.setup()
        defer { replay.supervisor.stop() }
        await replay.supervisor.refresh()
        // Started with FDA granted: access is answered, and with nothing connected there is no history to choose.
        #expect(setup.live == [.computer, .ai, .computerScreen, .sources, .messaging, .backup, .pair])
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
        "setup-flow-explicit-step: a step opened from outside stays though answered; outside-only address opens explicitly"
    )
    func explicitStepStaysAndAddressOpensFromOutside() async throws {
        let replay = try Replay()
        let setup = replay.setup(gateway: SetupReplayGateway(name: nil))
        await replay.supervisor.refresh()
        #expect(!setup.live.contains(.address) && !setup.live.contains(.power))
        setup.jump(to: .power)
        #expect(setup.step == .power && setup.live.contains(.power))
        setup.jump(to: .address)
        #expect(setup.step == .address && setup.live.contains(.address))
        setup.pause()
        #expect(!setup.live.contains(.address) && !setup.live.contains(.power))
    }

    @Test("setup-pair-unlock: in first run a paired phone leads to Unlock, whose Not now ends setup connected")
    func firstRunPairingLeadsToUnlock() async throws {
        let replay = try Replay()
        replay.defaults.set(SetupStep.pair.rawValue, forKey: Setup.keptStep)
        replay.replies["pair --link"] = (0, "https://example.test/pair?code=ABC123\n", "")
        let setup = replay.setup()
        defer { replay.supervisor.stop(); setup.pause() }
        await setup.refresh()
        #expect(setup.step == .pair && !setup.live.contains(.unlock))
        setup.pairing.enter()
        try await eventually { setup.pairing.code == "ABC123" }
        let fixture = URL(filePath: #filePath).deletingLastPathComponent()
            .appending(path: "../../../../fixtures/wire/life/life_app.json").standardized
        var object = try #require(
            JSONSerialization.jsonObject(with: Data(contentsOf: fixture)) as? [String: Any])
        object["started"] = true
        object["phonePaired"] = true
        object["unlockFromPhone"] = false
        replay.info = try JSONDecoder().decode(Info.self, from: JSONSerialization.data(withJSONObject: object))
        await setup.refresh()
        #expect(setup.pairing.isPaired && setup.step == .unlock && setup.closingState == nil && !setup.canGoBack)
        await setup.leaveUnlockOff()
        #expect(setup.closingState == .connected)
    }

    @Test(
        "setup-phone-pairs: pairing confirms immediately into You're connected without waiting on address reads or auto-closing"
    )
    func phonePairingConfirmsIntoConnectedState() async throws {
        for isReachable in [true, false] {
            let replay = try Replay()
            replay.replies["pair --link"] = (0, "https://example.test/pair?code=ABC123\n", "")
            let setup = replay.setup(
                step: .pair,
                gateway: SetupReplayGateway(
                    name: nil,
                    isReachable: isReachable,
                    currentAddress: isReachable ? "https://k3f9q2m7xa.hostedbyme.app" : nil,
                    readyAddress: nil,
                    canChange: isReachable
                ))
            await replay.supervisor.refresh()
            setup.pairing.enter()
            try await eventually { setup.pairing.code == "ABC123" }
            #expect(setup.pairing.qr != nil && !setup.pairing.pairedAtEntry)
            replay.info = try answer(paired: true, wanted: [])
            await setup.refresh()
            // Pairing confirms immediately into `.connected`, hides QR, clears keptStep, and NEVER auto-closes.
            #expect(setup.pairing.isPaired && setup.closingState == .connected && !setup.canGoBack)
            #expect(setup.pairing.qr == nil && replay.closed == 0)
            #expect(replay.defaults.string(forKey: Setup.keptStep) == nil)
            #expect(replay.defaults.stringArray(forKey: Setup.keptTicked) == nil)
            // Uncertified address must never claim remote-ready.
            #expect(setup.address.readyAddress == nil)
        }
    }

    @Test("setup-pair-later: deferring pairing shows Almost ready, keeps setup resumable, and never claims connected")
    func pairLaterStaysIncompleteAndResumable() async throws {
        let replay = try Replay()
        replay.replies["pair --link"] = (0, "https://example.test/pair?code=ABC123\n", "")
        let setup = replay.setup(step: .pair)
        await replay.supervisor.refresh()
        setup.pairing.enter()
        try await eventually { setup.pairing.code == "ABC123" }
        setup.pairLater()
        #expect(!setup.pairing.isPaired && setup.closingState == .pairLater && setup.pairing.qr == nil)
        #expect(replay.defaults.string(forKey: Setup.keptStep) == "pair")
        #expect(replay.closed == 0)
        // Reopening resumes at .pair.
        let reopened = replay.setup()
        await reopened.refresh()
        #expect(reopened.step == .pair && reopened.closingState == nil)
    }

    @Test(
        "web-address-change-after-random: Settings AddressStep renames an existing random address via changeWebAddress")
    func addressPickerRenamesExistingRandomAddressViaChange() async throws {
        let replay = try Replay()
        await replay.supervisor.refresh()
        defer { replay.supervisor.stop() }
        let gateway = SetupReplayGateway(
            name: nil,
            lines: [.error("must not call pickName when already registered")],
            changeLines: [.done(address: "https://garden.hostedbyme.app")],
            currentAddress: "https://k3f9q2m7xa.hostedbyme.app",
            readyAddress: "https://k3f9q2m7xa.hostedbyme.app",
            canChange: true
        )
        let picker = WebAddressPicker(supervisor: replay.supervisor) { gateway }
        await picker.read()
        #expect(picker.currentAddress == "https://k3f9q2m7xa.hostedbyme.app" && picker.canChange)
        #expect(picker.shown == "k3f9q2m7xa")
        // Keeping the existing random address does not call pickWebAddress or error.
        await picker.pick()
        #expect(picker.phase == .ready(address: "https://k3f9q2m7xa.hostedbyme.app"))
        // Picking a custom name routes through changeWebAddress (`op: "change"`).
        picker.phase = .picking
        picker.pickOwn()
        picker.name = "garden"
        await picker.pick()
        #expect(picker.phase == .ready(address: "https://garden.hostedbyme.app"))

        // Failed rename followed by reading the old certified random address MUST NOT masquerade as success.
        let failedGateway = SetupReplayGateway(
            name: nil,
            lines: [],
            changeLines: [.error("gateway timeout")],
            currentAddress: "https://k3f9q2m7xa.hostedbyme.app",
            readyAddress: "https://k3f9q2m7xa.hostedbyme.app",
            canChange: true
        )
        let failedPicker = WebAddressPicker(supervisor: replay.supervisor) { failedGateway }
        await failedPicker.read()
        failedPicker.pickOwn()
        failedPicker.name = "garden"
        await failedPicker.pick()
        #expect(failedPicker.phase == .later)
        #expect(failedPicker.canChange)

        // Interrupted rename with pendingName beside the old certified address stays out of `.ready(oldAddress)`.
        let pendingGateway = SetupReplayGateway(
            name: nil,
            lines: [],
            changeLines: [.error("lost reply")],
            currentAddress: "https://k3f9q2m7xa.hostedbyme.app",
            readyAddress: "https://k3f9q2m7xa.hostedbyme.app",
            canChange: true,
            pendingName: "garden"
        )
        let pendingPicker = WebAddressPicker(supervisor: replay.supervisor) { pendingGateway }
        await pendingPicker.read()
        pendingPicker.pickOwn()
        pendingPicker.name = "garden"
        await pendingPicker.pick()
        #expect(pendingPicker.phase == .later)
        #expect(pendingPicker.pendingName == "garden")

        // Temporary refusal ("too many requests") where the server retains pendingName refreshes and stays out of `.picking`.
        let tempRefusedGateway = SetupReplayGateway(
            name: nil,
            lines: [],
            changeLines: [.refused(why: "too many requests")],
            currentAddress: "https://k3f9q2m7xa.hostedbyme.app",
            readyAddress: "https://k3f9q2m7xa.hostedbyme.app",
            canChange: true,
            pendingName: "garden"
        )
        let tempRefusedPicker = WebAddressPicker(supervisor: replay.supervisor) { tempRefusedGateway }
        await tempRefusedPicker.read()
        tempRefusedPicker.pickOwn()
        tempRefusedPicker.name = "garden"
        await tempRefusedPicker.pick()
        #expect(tempRefusedPicker.phase == .later)
        #expect(tempRefusedPicker.pendingName == "garden")
        #expect(tempRefusedPicker.refused == "too many requests")

        // Definitive refusal ("name not free") where the server clears pendingName returns cleanly to `.picking`.
        let defRefusedGateway = SetupReplayGateway(
            name: nil,
            lines: [],
            changeLines: [.refused(why: "name not free")],
            currentAddress: "https://k3f9q2m7xa.hostedbyme.app",
            readyAddress: "https://k3f9q2m7xa.hostedbyme.app",
            canChange: true,
            pendingName: nil
        )
        let defRefusedPicker = WebAddressPicker(supervisor: replay.supervisor) { defRefusedGateway }
        await defRefusedPicker.read()
        defRefusedPicker.pickOwn()
        defRefusedPicker.name = "taken"
        await defRefusedPicker.pick()
        #expect(defRefusedPicker.phase == .picking)
        #expect(defRefusedPicker.pendingName == nil)
        #expect(defRefusedPicker.refused == "name not free")
    }

    @Test(
        "web-address-expired-certificate: expired cert never claims ready, ignores late reads, and recovers once renewed"
    )
    func addressPickerExpiredCertificateRecoversOnRecheck() async throws {
        let fixedNow = try #require(Date(wire: "2027-01-02T12:00:00Z"))
        let replay = try Replay(now: { fixedNow })
        await replay.supervisor.refresh()
        defer { replay.supervisor.stop() }

        let gateway = OSAllocatedUnfairLock(
            initialState: SetupReplayGateway(
                name: nil,
                currentAddress: "https://sam-notes.hostedbyme.app",
                expires: "2027-01-01T00:00:00Z",
                canChange: false
            ))
        let picker = WebAddressPicker(supervisor: replay.supervisor) { gateway.withLock { $0 } }
        await picker.read()
        #expect(picker.currentAddress == "https://sam-notes.hostedbyme.app")
        #expect(picker.readyAddress == nil)
        #expect(picker.isExpired)
        #expect(picker.phase == .picking)

        // Previously ready address whose cert later expires must leave `.ready`.
        picker.phase = .ready(address: "https://sam-notes.hostedbyme.app")
        await picker.read()
        #expect(picker.readyAddress == nil && picker.isExpired && picker.phase == .picking)

        // Once Life renews the certificate in the background, rechecking enters `.ready`.
        gateway.withLock { $0.expires = "2027-03-09T00:00:00.000Z" }
        await picker.read()
        #expect(picker.readyAddress == "https://sam-notes.hostedbyme.app")
        #expect(!picker.isExpired)
        #expect(picker.phase == .ready(address: "https://sam-notes.hostedbyme.app"))

        // Random address with expired cert stays out of `.ready` on keep or failed rename, honors waiting/refusal,
        // and clears expiry on successful rename unless a subsequent fresh poll reports an expired cert.
        let randomGateway = OSAllocatedUnfairLock(
            initialState: SetupReplayGateway(
                name: nil,
                changeLines: [.error("gateway timeout")],
                currentAddress: "https://k3f9q2m7xa.hostedbyme.app",
                expires: "2027-01-01T00:00:00Z",
                canChange: true
            ))
        let randomPicker = WebAddressPicker(supervisor: replay.supervisor) { randomGateway.withLock { $0 } }
        await randomPicker.read()
        #expect(randomPicker.isExpired && randomPicker.readyAddress == nil && randomPicker.canChange)
        await randomPicker.pick()
        #expect(randomPicker.phase == .later && randomPicker.readyAddress == nil)
        randomPicker.phase = .picking
        randomPicker.pickOwn()
        randomPicker.name = "garden"
        await randomPicker.pick()
        #expect(randomPicker.phase == .later && randomPicker.isExpired && randomPicker.readyAddress == nil)

        randomGateway.withLock { $0.changeLines = [.waiting] }
        randomPicker.phase = .picking
        randomPicker.pickOwn()
        randomPicker.name = "garden"
        await randomPicker.pick()
        #expect(randomPicker.phase == .waiting)

        randomGateway.withLock { $0.changeLines = [.refused(why: "name not free")] }
        randomPicker.phase = .picking
        randomPicker.pickOwn()
        randomPicker.name = "garden"
        await randomPicker.pick()
        #expect(randomPicker.phase == .picking && randomPicker.refused == "name not free")

        randomGateway.withLock { $0.changeLines = [.done(address: "https://garden.hostedbyme.app")] }
        await randomPicker.pick()
        #expect(
            randomPicker.phase == .ready(address: "https://garden.hostedbyme.app")
                && !randomPicker.isExpired && randomPicker.readyAddress == "https://garden.hostedbyme.app")

        // A fresh poll returning an expired cert after `.done` leaves `.ready`.
        randomGateway.withLock {
            $0.currentAddress = "https://garden.hostedbyme.app"
            $0.canChange = false
            $0.expires = "2027-01-01T00:00:00Z"
        }
        await randomPicker.read()
        #expect(randomPicker.isExpired && randomPicker.readyAddress == nil && randomPicker.phase == .picking)

        // A late read from an earlier request never overwrites a newer recovery read.
        let (stream, gate) = AsyncStream<WebAddressStatus?>.makeStream()
        defer { gate.finish() }
        let expiredPayload = try JSONDecoder().decode(
            WebAddressStatus.self,
            from: Data(
                #"{"address":"https://sam-notes.hostedbyme.app","expires":"2027-01-01T00:00:00Z","name":null}"#.utf8))
        let renewedPayload = try JSONDecoder().decode(
            WebAddressStatus.self,
            from: Data(
                #"{"address":"https://sam-notes.hostedbyme.app","expires":"2027-03-09T00:00:00Z","name":null}"#.utf8))
        let slowGateway = SlowFirstWebAddressGateway(stream: stream, second: renewedPayload)
        let racingPicker = WebAddressPicker(supervisor: replay.supervisor) { slowGateway }
        let staleRead = Task { await racingPicker.read() }
        try await eventually { slowGateway.reads == 1 }
        await racingPicker.read()
        gate.yield(expiredPayload)
        _ = await staleRead.value
        #expect(
            racingPicker.phase == .ready(address: "https://sam-notes.hostedbyme.app")
                && !racingPicker.isExpired && !racingPicker.isReading)
    }

    @Test("d5-agents-off-never-claims-ready: disabled agent service stays notReady even with a signed-in Claude row")
    func disabledAgentServiceNeverClaimsReady() async throws {
        let replay = try Replay(started: true, paired: true)
        defer { replay.supervisor.stop() }
        replay.info = try JSONDecoder().decode(
            Info.self,
            from: Data(
                """
                {"started":true,"phonePaired":true,"openAtLogin":true,"updateChecks":true,"restartAfterSeconds":5,\
                "nightlyEveryMinutes":60,"gatewayCommand":["gateway"],"nightlyCommand":["night"],"supervised":[],\
                "status":{"url":"http://127.0.0.1:1/","key":"k"},\
                "aiOverview":{"at":"2026-12-21T22:30:00Z","memory":{"provider":"Claude"},\
                "agents":{"configured":"Agents are turned off","effective":"Off"},\
                "askLife":{"configured":"Agents are turned off","effective":"Off","source":"unset"}},\
                "setup":{"firstRunPages":["computer","ai","pair"],"outsidePages":["ai","agents","pair"],\
                "languages":[{"code":"en","name":"English"}],"farAnswers":["a","b","c"],\
                "aiPicks":[{"id":"claude","name":"Claude","line":"l","fig":"f"}],\
                "addressSuffix":".hostedbyme.app","automationActs":[]}}
                """.utf8))
        replay.replies["agent-service providers"] = (
            0,
            """
            [{"instanceId":"claudeAgent","label":"Claude","enabled":true,"ready":true,"signedIn":true,\
            "canAddAccount":false,"canInstall":false,"canRemove":false,"canSignIn":false,"canSignOut":true,"canUpdate":false}]
            """,
            ""
        )
        let setup = replay.setup(step: .ai)
        defer { setup.pause() }
        await setup.refresh()
        setup.ai = .claude
        await setup.agentAccounts.read()
        #expect(setup.aiReadiness?.agents == .notReady("Agents are turned off"))
    }

    @Test("setup-phone-paired-at-entry: a phone already paired when he comes never closes the window")
    func aPhonePairedBeforeNeverCloses() async throws {
        let replay = try Replay(paired: true)
        let setup = replay.setup(step: .pair)
        await replay.supervisor.refresh()
        setup.pairing.enter()
        await setup.refresh()
        #expect(setup.pairing.pairedAtEntry && !setup.pairing.isPaired && replay.closed == 0)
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
            let picker = WebAddressPicker(supervisor: replay.supervisor) { SetupReplayGateway(lines: lines) }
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
    #expect(setup.closingState == .pairLater)
}

/// Regression case: setup-far-does-not-skip-backup
@MainActor
@Test(
    "setup-far-inline-deferred: deferred source flow chains sources -> messaging -> far -> closing and keeps Far on refused write"
)
func farKeepsCapturedNextStep() async throws {
    let replay = try Replay(started: true, paired: true)
    defer { replay.supervisor.stop() }
    let file = URL(filePath: #filePath).deletingLastPathComponent()
        .appending(path: "../../../../fixtures/wire/life/read_integrations.json").standardized
    let json = String(decoding: try Data(contentsOf: file), as: UTF8.self)
    let rows = try JSONSerialization.jsonObject(with: Data(json.utf8)) as? [[String: Any]] ?? []
    var ai = try #require(rows.first { $0["id"] as? String == "ai" })
    var far = ai["howFarBack"] as? [String: Any] ?? [:]
    far["picked"] = NSNull()
    ai["howFarBack"] = far
    let whatsapp = try fixtureIntegration(
        "network:telegram", ["id": "network:whatsapp", "state": "working", "bridgeLinked": true, "requirements": []])
    let aiRow = try JSONDecoder.wire.decode(Integration.self, from: JSONSerialization.data(withJSONObject: ai))
    replay.integrations = [aiRow, whatsapp]
    await replay.supervisor.refresh()

    // Deferred source-connection flow from "Set up Life…" / "Connect sources": sources -> messaging -> far -> connected.
    let flow = replay.setup(step: .sources)
    #expect(flow.step == .sources && !flow.canGoBack)
    flow.advance()
    #expect(flow.step == .messaging && flow.canGoBack)
    flow.back()
    #expect(flow.step == .sources && !flow.canGoBack)
    flow.advance()
    #expect(flow.step == .messaging)
    flow.advance()
    #expect(flow.step == .far && flow.canGoBack && flow.canImportWhatsApp)
    flow.back()
    #expect(flow.step == .messaging)
    flow.advance()
    #expect(flow.step == .far)

    // Refused backfillFrom keeps the step with saveWhy visible.
    let refused = ["settings", "set", "backfillFrom", try HelperRead.json("2026-02-01"), "--setup"].joined(
        separator: " ")
    replay.replies[refused] = (1, "", "Could not save")
    await flow.read(from: "2026-02-01")
    #expect(flow.step == .far && flow.saveWhy != nil && flow.closingState == nil)

    // Accepted backfillFrom marks Far known on refresh and transitions cleanly to `.connected`.
    replay.replies["settings"] = (0, "{\"sources\":[\"voice\"]}", "")
    replay.replies["backup check"] = (0, "{\"ready\":false}", "")
    replay.afterWrite = {
        var picked = far
        picked["picked"] = "2026-01-01"
        var changed = ai
        changed["howFarBack"] = picked
        do {
            let updatedAI = try JSONDecoder.wire.decode(
                Integration.self, from: JSONSerialization.data(withJSONObject: changed))
            replay.integrations = [updatedAI, whatsapp]
        } catch { Issue.record("invalid made-up integration fixture") }
    }
    await flow.read(from: "2026-01-01")
    #expect(flow.closingState == .connected)

    // Returning through the map's "Import older chats" opens Messaging with WhatsAppHistoryTile and skips Far (already picked).
    flow.openPage("messaging")
    #expect(flow.step == .messaging && flow.showsWhatsAppHistoryInMessaging && !flow.canGoBack)
    flow.advance()
    #expect(flow.closingState == .connected)
}

@MainActor
@Test("setup-voice-asked-by-status: what the server says of transcription decides, even when voice is in sources")
func transcriptionStatusDecides() async throws {
    let replay = try Replay(started: true, paired: true)
    defer { replay.supervisor.stop() }
    let raw = try Data(
        contentsOf: URL(filePath: #filePath).deletingLastPathComponent()
            .appending(path: "../../../../fixtures/wire/life/life_app.json").standardized)
    var obj = try #require(JSONSerialization.jsonObject(with: raw) as? [String: Any])
    obj["started"] = true
    obj["phonePaired"] = true
    obj["transcriptionStatus"] = "needed"
    replay.info = try JSONDecoder().decode(Info.self, from: JSONSerialization.data(withJSONObject: obj))
    await replay.supervisor.refresh()
    let setup = replay.setup()
    replay.replies["settings"] = (0, "{\"sources\":[\"notes\",\"voice\"]}", "")
    await setup.readSettings(refreshVoice: false)
    #expect(setup.needsTranscriptionSetup)

    obj["transcriptionStatus"] = "done"
    replay.info = try JSONDecoder().decode(Info.self, from: JSONSerialization.data(withJSONObject: obj))
    await setup.refresh()
    #expect(!setup.needsTranscriptionSetup)
}

@MainActor
@Test(
    "setup-language-mode-failure-visible: failed capability read retries on primary CTA and explicit skip leaves voice unchanged"
)
func languageFailureHasBothExits() async throws {
    let replay = try Replay()
    let setup = replay.setup(step: .langs)
    defer { replay.supervisor.stop(); setup.pause() }
    await setup.refresh()
    replay.languageResult = .failure(.decode)
    await setup.readLanguageMode()
    // WP4: failed capability check NEVER offers Continue as primary; primary CTA is Try again.
    #expect(setup.languageMode == nil && setup.languageWhy != nil && setup.langsAnswer == "Try again")
    let file = URL(filePath: #filePath).deletingLastPathComponent()
        .appending(path: "../../../../fixtures/wire/life/life_computer.json").standardized
    replay.computerResult = .success(try JSONDecoder().decode(Computer.self, from: Data(contentsOf: file)))
    // Primary submit retries capability check instead of advancing without saving.
    await setup.submitLangs()
    #expect(setup.step == .langs && setup.closingState == nil && setup.languageMode == nil && setup.languageWhy != nil)
    // Explicit "Set up later" / skip leaves voice unchanged and closes.
    let before = replay.ran
    setup.advance()
    #expect(setup.closingState == .pairLater && replay.ran == before)
    setup.jump(to: .langs)
    replay.languageResult = .success(.local)
    await setup.submitLangs()
    #expect(setup.languageMode == .local && setup.languageWhy == nil && setup.langsAnswer == "Continue")
    let command = ["setup-languages", try HelperRead.json(setup.langs.sorted()), "local"].joined(separator: " ")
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
    gate.yield(.mai)
    await old.value
    #expect(setup.languageMode == .local && setup.modeLanguages == ["French"])
}

@MainActor @Test("setup-flow-order: the whole catalog can be replayed through model actions without app effects")
func replayEverySetupPage() async throws {
    let replay = try Replay(started: false)
    replay.replies["settings"] = (0, "{\"sources\":[]}", "")
    replay.replies["settings never-sleep plugged-in"] = (0, "{\"granted\":true}", "")
    replay.replies["backup check"] = (0, "{\"ready\":false}", "")
    replay.replies["pair --link"] = (0, "life://pair?code=fixture-code", "")
    let computer = URL(filePath: #filePath).deletingLastPathComponent()
        .appending(path: "../../../../fixtures/wire/life/life_computer.json").standardized
    replay.computerResult = .success(try JSONDecoder().decode(Computer.self, from: Data(contentsOf: computer)))
    let setup = replay.setup(gateway: SetupReplayGateway(lines: [.waiting]))
    defer { replay.supervisor.stop(); setup.pause() }
    await setup.refresh()
    #expect(setup.step == .computer)
    setup.begin()
    #expect(setup.step == .permissions)
    setup.completePermissions()
    #expect(setup.step == .ai && setup.needsIdentityConfirmation)
    setup.name = "Sample Owner"
    #expect(setup.youAnswer != nil)
    setup.confirmYou()
    #expect(setup.step == .ai)
    await setup.pick(.claude)
    #expect(setup.aiAnswer == "Continue")
    // Closed right here, it reopens at the page after the AI.
    #expect(replay.defaults.string(forKey: Setup.keptStep) == "computer_screen")
    setup.advance()
    #expect(setup.step == .computerScreen)
    setup.advance()
    #expect(setup.step == .sources)
    setup.advance()
    #expect(setup.step == .messaging)
    setup.advance()
    #expect(setup.step == .backup)
    setup.advance()
    #expect(setup.step == .pair)
    setup.pairing.enter()
    try await eventually { setup.pairing.code == "fixture-code" }
    replay.info = try answer(started: true, paired: true, wanted: [])
    await setup.refresh()
    #expect(setup.closingState == .connected && replay.closed == 0)
    #expect(replay.defaults.string(forKey: Setup.keptStep) == nil)
    // A page opens cleanly after the end.
    setup.jump(to: .sources)
    #expect(setup.step == .sources && setup.closingState == nil)
    // Settings-only AddressStep remains reachable explicitly.
    setup.jump(to: .address)
    #expect(setup.step == .address)
    await setup.address.pick()
    #expect(setup.address.phase == .waiting)
    setup.finish()
    #expect(replay.closed == 1)
    // PowerStep remains reachable from Settings / phone Mac steps after dropping from first-run order.
    setup.jump(to: .power)
    #expect(setup.step == .power)
    setup.choosePower(.pluggedIn)
    await setup.submitPower()
    #expect(replay.ran.contains(["settings", "never-sleep", "plugged-in"]))
}

@MainActor @Test("Only a confirmed laptop offers closed-lid power, and a refusal preserves the old choice")
func optionalPowerModes() async throws {
    for battery in ["false", "null", "true"] {
        let replay = try Replay()
        let power = replay.setup(pageID: "power")
        defer { replay.supervisor.stop(); power.pause() }
        replay.replies["settings never-sleep status"] = (
            0, #"{"isWanted":false,"hasBattery":\#(battery),"isPluggedInOnly":false,"isGranted":false}"#, ""
        )
        await power.refresh()
        await power.readPower()
        #expect(power.powerMode == .off)
        #expect(!power.needsPowerApproval)
        power.choosePower(.closedLid)
        if battery == "true" {
            #expect(power.needsPowerApproval)
            replay.replies["settings never-sleep closed-lid"] = (0, #"{"granted":false}"#, "")
            await power.submitPower()
            #expect(power.powerMode == .off && power.saveWhy != nil && power.closingState == nil)
        } else {
            #expect(power.powerMode == .off && !power.canChooseClosedLid)
        }
        power.choosePower(.pluggedIn)
        #expect(!power.needsPowerApproval && power.saveWhy == nil)
        replay.replies["settings never-sleep plugged-in"] = (0, #"{"granted":true}"#, "")
        await power.submitPower()
        #expect(power.closingState == .pairLater)
        let attempts = replay.ran.filter { $0 == ["settings", "never-sleep", "closed-lid"] }
        #expect(attempts.count == (battery == "true" ? 1 : 0))
        #expect(!replay.ran.contains { $0.starts(with: ["settings", "set"]) })
    }
}

@MainActor @Test("A saved grant does not override plugged-in mode or ask twice. Unknown hardware keeps saved intent.")
func savedPowerModes() async throws {
    let replay = try Replay()
    let power = replay.setup(pageID: "power")
    defer { replay.supervisor.stop(); power.pause() }
    await power.refresh()
    replay.replies["settings never-sleep status"] = (
        0, #"{"isWanted":true,"isPluggedInOnly":false,"isGranted":true}"#, ""
    )
    await power.readPower()
    #expect(power.powerMode == nil && !power.canChooseClosedLid)
    await power.submitPower()
    #expect(power.closingState == nil)
    replay.replies["settings never-sleep status"] = (
        0, #"{"isWanted":true,"hasBattery":true,"isPluggedInOnly":true,"isGranted":true,"isHeld":true}"#, ""
    )
    await power.readPower()
    #expect(power.powerMode == .pluggedIn && power.hasLidHold)
    power.choosePower(.closedLid)
    #expect(power.powerMode == .closedLid && !power.needsPowerApproval)
    power.jump(to: .power)
    replay.replies["settings never-sleep status"] = (
        0, #"{"isWanted":true,"hasBattery":true,"isPluggedInOnly":false,"isGranted":true}"#, ""
    )
    await power.readPower()
    #expect(power.powerMode == .closedLid && !power.needsPowerApproval)
    #expect(!replay.ran.contains { $0 == ["settings", "never-sleep", "closed-lid"] })
    power.choosePower(.off)
    replay.replies["settings never-sleep off"] = (0, #"{"granted":true}"#, "")
    await power.submitPower()
    #expect(power.closingState == .pairLater)
}

@MainActor
@Test(
    "Mac initialization never invokes an administrator prompt. Power is a separate choice."
)
func alwaysOnPowerFlowOnInit() async throws {
    let off = try Replay(started: false)
    let setupOff = off.setup(step: .ai)
    defer { off.supervisor.stop(); setupOff.pause() }
    await setupOff.refresh()
    setupOff.name = "Sample Owner"
    #expect(setupOff.powerMode == nil)
    setupOff.confirmYou()
    await setupOff.pick(.claude)
    let initOff = try #require(off.ran.first { $0.first == "init" })
    let idxOff = try #require(initOff.firstIndex(of: "--never-sleep"))
    #expect(initOff[idxOff + 1] == "false")
    #expect(!off.ran.contains { $0.starts(with: ["settings", "never-sleep"]) })
    #expect(setupOff.aiAnswer == "Continue")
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
        let setup = replay.setup(step: .address, gateway: SetupReplayGateway(lines: lines))
        await setup.address.read()
        await setup.address.pick()
        #expect(setup.address.phase == .later)
        #expect(setup.address.phase != .making)
        setup.finish()
    }
    let ready = "https://sam.hostedbyme.app"
    let picker = WebAddressPicker(supervisor: replay.supervisor) {
        SetupReplayGateway(lines: [.stage(.name)], readyAddress: ready)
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
func phoneValidationStaysOnYou() async throws {
    let replay = try Replay(started: false)
    let setup = replay.setup()
    defer { replay.supervisor.stop() }
    await setup.refresh()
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
    setup.confirmYou()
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
    replay.integrations = [try fixtureIntegration("source:notes")]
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
    #expect(replay.ran.contains { $0.first == "setup-languages" && $0.last == "local" })
    #expect(setup.step == .langs && setup.languageWhy?.contains("Could not save") == true)
}

@MainActor @Test("First setup retries local creation before ChatGPT and keeps helper output private")
internal func retryFirstSetup() async throws {
    let replay = try Replay(started: false)
    let setup = replay.setup(step: .ai)
    defer { replay.supervisor.stop(); setup.pause() }
    await setup.refresh()
    setup.name = "Example"
    setup.confirmYou()
    setup.ai = .codexCLI
    let command = try #require(setup.aiCommand)
    #expect(command.first == "init")
    let key = command.joined(separator: " ")
    replay.replies[key] = (1, "", "492 | function()\nerror: git commit: Enter passphrase for private-key")
    await setup.pick(.codexCLI)
    #expect(setup.flows["ai"]?.why?.hasPrefix("Life couldn’t set up its local folder.") == true)
    #expect(!setup.showsCodexControls && setup.aiAnswer == nil && replay.streamed.isEmpty)
    replay.replies[key] = (0, "", "")
    await setup.runFlow("ai")
    #expect(replay.ran.filter { $0 == command }.count == 2)
    #expect(replay.streamed == [["sign-in", "codex"]])
    #expect(setup.aiAnswer == "Continue")
}

private let codexChoices = """
    [{"id":"gpt-6.1-sol","name":"gpt-6.1-sol · Mid list price"},
     {"id":"gpt-6.3-astra","name":"gpt-6.3-astra · High list price"}]
    """

@MainActor @Test("A missing ChatGPT login opens sign-in before retrying models")
internal func retryModelLogin() async throws {
    let replay = try Replay()
    let setup = replay.setup(step: .ai)
    defer { replay.supervisor.stop(); setup.pause() }
    await setup.refresh()
    setup.configuredEngine = "codex"
    replay.replies["sign-in codex models"] = (1, "", "Sign in to Codex to refresh models.\n")
    await setup.codex.loadModels()
    #expect(setup.codex.lastFailedAction == .signingIn)
    replay.replies["sign-in codex models"] = (0, #"[{"id":"model-a","name":"model-a"}]"#, "")
    await setup.codex.retry()
    #expect(replay.streamed == [["sign-in", "codex"]])
    #expect(setup.codex.models.map(\.id) == ["model-a"] && setup.codex.why == nil)
    replay.replies["sign-in codex models"] = (1, "", "private-key")
    await setup.codex.loadModels()
    #expect(setup.codex.why == "Couldn’t load models.")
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

@MainActor
@Test(
    "mai-voice-setup-openrouter: hybrid and mai require OpenRouter key, support sign-in on Claude/Codex, and reuse existing key"
)
internal func maiVoiceSetupOpenRouter() async throws {
    let replay = try Replay(started: true)
    let file = URL(filePath: #filePath).deletingLastPathComponent()
        .appending(path: "../../../../fixtures/wire/life/life_computer.json").standardized
    replay.computerResult = .success(try JSONDecoder().decode(Computer.self, from: Data(contentsOf: file)))
    replay.replies["voice status"] = (0, #"{"openRouterKey":false}"#, "")
    let setup = replay.setup(step: .langs)
    defer { replay.supervisor.stop(); setup.pause() }
    await setup.refresh()
    setup.langs = ["English", "Other"]
    replay.languageResult = .success(.hybrid)
    await setup.retryLanguages()
    await setup.readVoiceKey()
    #expect(setup.languageMode == .hybrid && !setup.voiceKeySet && setup.langsAnswer == nil)
    // Connecting OpenRouter works even without OpenRouter AI or Pi, then unlocks explicit hybrid choice.
    replay.replies["voice status"] = (0, #"{"openRouterKey":true}"#, "")
    await setup.connectOpenRouterForVoice()
    #expect(replay.streamed.contains(["sign-in", "openrouter"]))
    #expect(setup.voiceKeySet && setup.langsAnswer == "Use local and cloud transcription")
    // Incapable cloud-only choice shows explicit whole-audio answer.
    replay.languageResult = .success(.mai)
    await setup.readLanguageMode()
    #expect(setup.languageMode == .mai && setup.langsAnswer == "Use cloud transcription")
}

@MainActor @Test("codex-setup-install-cancel-retry: progress lines, cancel, retry and updateChecks reflection")
internal func codexInstallCancelAndRetry() async throws {
    let replay: Replay = try Replay(started: true)
    let (installGate, releaseInstall): (AsyncStream<Void>, AsyncStream<Void>.Continuation) = AsyncStream<Void>
        .makeStream()
    var isFirstAttempt: Bool = true
    var seenWaits: [String] = []
    var currentSetup: Setup?
    let setup: Setup = replay.setup(step: .ai) { args, onLine in
        guard args == ["sign-in", "codex"] else { return 0 }
        onLine("installing")
        if let wait = currentSetup?.flows["ai"]?.lines.first?.wait { seenWaits.append(wait) }
        if isFirstAttempt {
            isFirstAttempt = false
            for await _ in installGate { break }
            return Task.isCancelled ? -1 : 1
        }
        onLine("signing-in")
        if let wait = currentSetup?.flows["ai"]?.lines.first?.wait { seenWaits.append(wait) }
        return 0
    }
    currentSetup = setup
    defer { replay.supervisor.stop(); setup.pause() }
    await setup.refresh()
    #expect(setup.catalog?.aiPicks.contains { $0.id == "codex" } == true)
    #expect(setup.codexUpdateChecksEnabled == replay.info.updateChecks)
    replay.replies["sign-in codex models"] = (0, codexChoices, "")

    let firstPick: Task<Void, Never> = Task { await setup.pick(.codexCLI) }
    try await eventually { setup.flows["ai"]?.lines.first?.wait == "Installing Codex…" }
    #expect(setup.flows["ai"]?.cancellable == true)
    setup.cancelFlow("ai")
    releaseInstall.finish()
    await firstPick.value
    #expect(setup.flows["ai"]?.why == "Cancelled." && setup.aiAnswer == nil)

    #expect(!setup.showsCodexControls)
    await setup.runFlow("ai")
    #expect(seenWaits == ["Installing Codex…", "Installing Codex…", "Waiting for sign-in…"])
    #expect(setup.aiAnswer == "Continue" && setup.showsCodexControls)
    #expect(!replay.ran.contains(["sign-in", "codex", "models"]))
    await setup.codex.loadModels()
    #expect(setup.codex.models.map(\.id) == ["gpt-6.1-sol", "gpt-6.3-astra"])
}

@MainActor @Test("claude-sign-in-cancel: a Claude sign-in keeps its page to open again, and Cancel frees the cards")
internal func claudeSignInCancel() async throws {
    let replay: Replay = try Replay(started: true)
    let (gate, release): (AsyncStream<Void>, AsyncStream<Void>.Continuation) = AsyncStream<Void>.makeStream()
    let setup: Setup = replay.setup(step: .ai) { args, onLine in
        guard args == ["sign-in", "claude"] else { return 0 }
        onLine("open: https://claude.ai/oauth/authorize?state=made-up")
        for await _ in gate { break }
        return -1
    }
    defer { release.finish(); replay.supervisor.stop(); setup.pause() }
    await setup.refresh()
    let picked: Task<Void, Never> = Task { await setup.pick(.claude) }
    try await eventually { setup.flows["ai"]?.opened != nil }
    #expect(setup.flows["ai"]?.opened?.absoluteString == "https://claude.ai/oauth/authorize?state=made-up")
    #expect(setup.flows["ai"]?.cancellable == true && setup.isAIRunning)
    setup.cancelFlow("ai")
    release.finish()
    await picked.value
    #expect(setup.flows["ai"]?.why == "Cancelled." && !setup.isAIRunning && setup.aiAnswer == nil)
}

/// Life running on Claude, which works, with `ai <pick>` changing what `life settings` answers.
@MainActor private func replayOnClaude() throws -> Replay {
    let replay: Replay = try Replay(started: true)
    replay.integrations = [try fixtureIntegration("ai", ["state": "working"])]
    replay.replies["settings"] = (0, #"{"engine":"claude"}"#, "")
    replay.holdRun = { args in
        if args.first == "ai" { replay.replies["settings"] = (0, #"{"engine":"\#(args[1])"}"#, "") }
    }
    return replay
}

@MainActor
@Test("ai-change-kept: a working AI stays until the new one is signed in; a cancel or a quit halfway saves nothing")
internal func aiChangeKeepsTheWorkingOne() async throws {
    let replay: Replay = try replayOnClaude()
    let (gate, release): (AsyncStream<Void>, AsyncStream<Void>.Continuation) = AsyncStream<Void>.makeStream()
    // Held until `release` ends it, and never after.
    let stream: @MainActor ([String], @escaping @MainActor (String) -> Void) async -> Int32 = { args, _ in
        if args == ["sign-in", "codex"] { for await _ in gate { break } }
        return 0
    }
    let setup: Setup = replay.setup(step: .ai, streamHandler: stream)
    defer { release.finish(); replay.supervisor.stop(); setup.pause() }
    await setup.readSettings()
    await setup.refresh()

    // Halfway: nothing is saved yet, so a Life that quits here opens again on Claude.
    let picked: Task<Void, Never> = Task { await setup.pick(.codexCLI) }
    try await eventually { replay.streamed.contains(["sign-in", "codex"]) }
    #expect(!replay.ran.contains { $0.first == "ai" })
    let reopened: Setup = replay.setup(step: .ai)
    defer { reopened.pause() }
    await reopened.readSettings()
    await reopened.refresh()
    #expect(reopened.configuredEngine == "claude" && reopened.aiCardStatus("claude") == .inUse)

    // Cancelled, even if the sign-in ends well just after.
    setup.cancelFlow("ai")
    release.finish()
    await picked.value
    #expect(setup.flows["ai"]?.why == "Cancelled." && !replay.ran.contains { $0.first == "ai" })
    #expect(setup.aiReadiness?.memory == .ready("Claude") && setup.aiAnswer == "Continue")
    setup.changeAIAccount()
    #expect(setup.aiCardStatus("claude") == .inUse && setup.aiCardStatus("codex") == .setUp)

    // Signed in, it is saved.
    await setup.pick(.codexCLI)
    #expect(replay.ran.contains(["ai", "codex"]) && setup.configuredEngine == "codex" && !setup.needsAICommand)
    #expect(setup.flows["ai"]?.done == true && setup.aiAnswer == "Continue")
}

@MainActor @Test("ai-change-credits: a change to DeepSeek is saved once his credits are in, before its first word")
internal func aiChangeWaitsForCredits() async throws {
    let replay: Replay = try replayOnClaude()
    var hasCredits = false
    let setup: Setup = replay.setup(step: .ai) { args, _ in
        args == ["sign-in", "openrouter", "credits"] && !hasCredits ? 1 : 0
    }
    defer { replay.supervisor.stop(); setup.pause() }
    await setup.readSettings()
    await setup.refresh()
    await setup.pick(.openrouter)
    #expect(setup.flows["ai"]?.at == 1 && setup.flows["ai"]?.failed == true)
    #expect(!replay.ran.contains { $0.first == "ai" } && setup.configuredEngine == "claude")

    hasCredits = true
    replay.integrations = [
        try fixtureIntegration(
            "ai",
            ["state": "working", "requirements": [["with": "openrouter", "kind": "credits", "done": true]]])
    ]
    await setup.runFlow("ai")
    #expect(replay.ran.contains(["ai", "openrouter"]) && setup.configuredEngine == "openrouter")
    #expect(setup.flows["ai"]?.done == true)
}

@MainActor
@Test("ai-change-both: Claude and DeepSeek over DeepSeek is saved after the sign-in; a cancel leaves DeepSeek in use")
internal func aiChangeToBothWaitsForClaude() async throws {
    let replay: Replay = try replayOnClaude()
    replay.replies["settings"] = (0, #"{"engine":"openrouter"}"#, "")
    replay.integrations = [
        try fixtureIntegration(
            "ai",
            ["state": "working", "requirements": [["with": "openrouter", "kind": "credits", "done": true]]])
    ]
    let (gate, release): (AsyncStream<Void>, AsyncStream<Void>.Continuation) = AsyncStream<Void>.makeStream()
    // Held until `release` ends it, and never after.
    let stream: @MainActor ([String], @escaping @MainActor (String) -> Void) async -> Int32 = { args, _ in
        if args == ["sign-in", "claude"] { for await _ in gate { break } }
        return 0
    }
    let setup: Setup = replay.setup(step: .ai, streamHandler: stream)
    defer { release.finish(); replay.supervisor.stop(); setup.pause() }
    await setup.readSettings()
    await setup.refresh()

    let picked: Task<Void, Never> = Task { await setup.pick(.both) }
    try await eventually { replay.streamed.contains(["sign-in", "claude"]) }
    setup.cancelFlow("ai")
    release.finish()
    await picked.value
    await setup.refresh()
    // DeepSeek works, which says nothing of Claude's sign-in.
    #expect(setup.flows["ai"]?.failed == true && setup.flows["ai"]?.done != true)
    #expect(!replay.ran.contains { $0.first == "ai" } && setup.configuredEngine == "openrouter")

    await setup.runFlow("ai")
    #expect(replay.ran.contains(["ai", "both"]) && setup.flows["ai"]?.done == true)
}

@MainActor @Test("ai-change-unread: DeepSeek with a balance nobody could read is kept until the new AI is signed in")
internal func aiChangeKeepsAnUnreadBalance() async throws {
    let replay: Replay = try replayOnClaude()
    replay.replies["settings"] = (0, #"{"engine":"openrouter"}"#, "")
    let unread: [String: Any] = ["with": "openrouter", "kind": "credits", "done": false, "isUnread": true]
    replay.integrations = [
        try fixtureIntegration("ai", ["state": "waiting_on_user", "requirements": [unread]])
    ]
    let setup: Setup = replay.setup(step: .ai) { args, _ in args == ["sign-in", "claude"] ? 1 : 0 }
    defer { replay.supervisor.stop(); setup.pause() }
    await setup.readSettings()
    await setup.refresh()
    await setup.pick(.claude)
    #expect(setup.flows["ai"]?.failed == true)
    #expect(!replay.ran.contains { $0.first == "ai" } && setup.configuredEngine == "openrouter")
}

@MainActor
@Test(
    "ai-failure-settles: a payment that lands later ends the setup once its credits are seen, never for Claude's sign-in",
    arguments: [("claude", true, false), ("credits", false, false), ("credits", true, true)])
internal func aiFailureSettles(failsAt: String, hasCredits: Bool, isDone: Bool) async throws {
    let replay: Replay = try replayOnClaude()
    replay.integrations = [try fixtureIntegration("ai", ["state": "off"])]
    let (gate, release): (AsyncStream<Void>, AsyncStream<Void>.Continuation) = AsyncStream<Void>.makeStream()
    // Held at the line he stops: Claude's own sign-in, or OpenRouter's, the last before his credits are asked for.
    let held: [String] = ["sign-in", failsAt == "claude" ? "claude" : "openrouter"]
    let stream: @MainActor ([String], @escaping @MainActor (String) -> Void) async -> Int32 = { args, _ in
        if args == held { for await _ in gate { break } }
        return 0
    }
    let setup: Setup = replay.setup(step: .ai, streamHandler: stream)
    defer { release.finish(); replay.supervisor.stop(); setup.pause() }
    await setup.readSettings()
    await setup.refresh()
    let picked: Task<Void, Never> = Task { await setup.pick(.both) }
    try await eventually { replay.streamed.contains(held) }
    setup.cancelFlow("ai")
    release.finish()
    await picked.value
    #expect(setup.flows["ai"]?.failed == true && !setup.needsAICommand)

    let credits: [[String: Any]] = hasCredits ? [["with": "openrouter", "kind": "credits", "done": true]] : []
    replay.integrations = [try fixtureIntegration("ai", ["state": "working", "requirements": credits])]
    await setup.refresh()
    #expect(setup.flows["ai"]?.done == isDone && setup.flows["ai"]?.failed == !isDone)
}

@MainActor @Test("codex-setup-update-remove-models: update, remove and compatible model selection")
internal func codexUpdateRemoveAndModels() async throws {
    let replay: Replay = try Replay(started: true)
    let setup: Setup = replay.setup(step: .ai) { args, onLine in
        if args == ["sign-in", "codex", "update"] {
            onLine("updating")
            onLine("updated: 0.52.0")
        } else if args == ["sign-in", "codex", "remove"] {
            onLine("removing")
            onLine("removed")
        }
        return 0
    }
    defer { replay.supervisor.stop(); setup.pause() }
    await setup.refresh()
    replay.replies["sign-in codex models"] = (0, codexChoices, "")
    replay.replies["sign-in codex model gpt-6.3-astra"] = (0, "selected: gpt-6.3-astra\n", "")
    replay.replies["sign-in codex model gpt-6.1-sol"] = (1, "", "Model unavailable")

    await setup.pick(.codexCLI)
    await setup.codex.selectModel("gpt-6.3-astra")
    #expect(setup.codex.selectedModel == "gpt-6.3-astra")
    await setup.codex.selectModel("gpt-6.1-sol")
    #expect(setup.codex.selectedModel == "gpt-6.3-astra" && setup.codex.why == "Model unavailable")
    #expect(setup.codex.lastFailedAction == .selectingModel("gpt-6.1-sol"))

    let refreshed = """
        [{"id":"gpt-6.3-astra","name":"gpt-6.3-astra · High list price"},
         {"id":"gpt-6.4-next","name":"gpt-6.4-next"}]
        """
    replay.replies["sign-in codex models"] = (0, refreshed, "")
    await setup.codex.update()
    #expect(setup.codex.status == "Updated Codex to 0.52.0.")
    #expect(setup.codex.models.first?.name == "gpt-6.3-astra · High list price")
    #expect(setup.codex.models.map(\.id) == ["gpt-6.3-astra", "gpt-6.4-next"])
    #expect(setup.codex.selectedModel == "gpt-6.3-astra")

    await setup.codex.remove()
    #expect(setup.codex.models.isEmpty && setup.codex.selectedModel == nil)
    #expect(setup.flows["ai"] == nil && setup.aiAnswer == nil)
    #expect(setup.codex.status?.contains("kept") == true)
}

/// The made-up fixture's integration `id`, as setup reads it, with `changes` applied over it.
@MainActor func fixtureIntegration(_ id: String, _ changes: [String: Any] = [:]) throws -> Integration {
    let file: URL = .init(filePath: #filePath).deletingLastPathComponent()
        .appending(path: "../../../../fixtures/wire/life/read_integrations.json").standardized
    let rows: [[String: Any]] = try JSONSerialization.jsonObject(with: Data(contentsOf: file)) as? [[String: Any]] ?? []
    var row: [String: Any] = try #require(rows.first { $0["id"] as? String == id })
    row.merge(changes) { _, new in new }
    return try JSONDecoder.wire.decode([Integration].self, from: JSONSerialization.data(withJSONObject: [row]))[0]
}

@MainActor
@Test("setup-google-sign-in: one sign-in at a time, a waiting line while it runs, plain words when it isn't finished")
internal func googleSignInOneAtATime() async throws {
    let replay: Replay = try Replay()
    replay.integrations = [try fixtureIntegration("source:gmail", ["id": "google", "isHiddenInSetup": false])]
    let (gate, release): (AsyncStream<Void>, AsyncStream<Void>.Continuation) = AsyncStream<Void>.makeStream()
    replay.holdRun = { args in
        if args.first == "connect-google" { for await _ in gate { break } }
    }
    replay.replies["connect-google ana@example.test"] = (1, "", "")
    await replay.supervisor.refresh()
    let setup: Setup = replay.setup(step: .sources)
    defer { release.finish(); replay.supervisor.stop(); setup.pause() }
    await setup.refresh()
    setup.toggle(try #require(setup.sourceIntegrations.first { $0.id == "google" }))
    setup.googleEmail = "ana@example.test"
    #expect(setup.googleSignInNote == nil)
    #expect(Setup.googleUnverifiedNote.contains("permission to send mail"))
    #expect(Setup.googleUnverifiedNote.contains("Connecting sends nothing"))

    let first: Task<Void, Never> = Task { await setup.connectOrAdvance() }
    try await eventually { replay.ran.contains { $0.first == "connect-google" } }
    #expect(setup.googleSignInNote == "Finish signing in to Google in your browser…")
    // A second tap, on either button, starts no second sign-in.
    await setup.connect()
    setup.extraGoogle = "bo@example.test"
    await setup.connectAnotherGoogle()
    #expect(replay.ran.filter { $0.first == "connect-google" } == [["connect-google", "ana@example.test"]])

    release.finish()
    await first.value
    #expect(!setup.isSigningInToGoogle && setup.googleSignInNote == nil)
    #expect(setup.rowWhy["google"]?.contains("Google Workspace") == true)
    #expect(setup.ticked.contains("google"))
}

@MainActor
@Test("setup-google-cancel: Cancel ends Google's sign-in alone, and a broken Google can be connected again")
internal func googleSignInCancelled() async throws {
    let replay: Replay = try Replay()
    replay.integrations = [
        try fixtureIntegration("source:gmail", ["id": "google", "isHiddenInSetup": false, "state": "off"]),
        try fixtureIntegration("source:notes", ["id": "source:notes", "state": "off"]),
    ]
    replay.holdRun = { args in
        guard args.first == "connect-google" else { return }
        while !Task.isCancelled { await Task.yield() }
    }
    replay.replies["connect-google ana@example.test"] = (143, "", "")
    replay.replies["settings"] = (0, #"{"sources":[]}"#, "")
    let setup: Setup = replay.setup(step: .sources)
    defer { replay.supervisor.stop(); setup.pause() }
    await setup.refresh()
    for source in setup.sourceIntegrations { setup.toggle(source) }
    setup.googleEmail = "ana@example.test"
    let connecting: Task<Void, Never> = Task { await setup.connect() }
    try await eventually { setup.isSigningInToGoogle }
    setup.cancelGoogleSignIn()
    await connecting.value
    #expect(setup.rowWhy["google"] == "Sign-in stopped. You can connect Google later.")
    #expect(replay.ran.contains { $0.starts(with: ["settings", "set", "sources"]) && $0[3].contains("notes") })

    #expect(!setup.needsGoogleReconnect)
    // Offline reads "connecting": still signed in, nothing to reconnect.
    replay.integrations = [try fixtureIntegration("source:gmail", ["id": "google", "state": "connecting"])]
    await setup.refresh()
    #expect(setup.isGoogleConnected && !setup.needsGoogleReconnect)
    for state in ["broken", "waiting_on_user"] {
        replay.integrations = [try fixtureIntegration("source:gmail", ["id": "google", "state": state])]
        await setup.refresh()
        #expect(setup.needsGoogleReconnect)
    }
}

@MainActor
@Test("wp1-identity-confirmation: iCloud email is suggested (never silently saved), edits invalidate confirmation")
internal func wp1IdentityConfirmationAndSuggestedEmail() async throws {
    let replay: Replay = try Replay(started: false, paired: false, fullDiskAccess: true)
    replay.icloud = "hidden-icloud@example.test"
    let setup: Setup = replay.setup()
    defer { replay.supervisor.stop(); setup.pause() }
    await setup.start()
    setup.pause()
    // Discovered iCloud address stays in suggestedEmail; never silently populates hidden email field.
    #expect(setup.suggestedEmail == "hidden-icloud@example.test")
    #expect(setup.email.isEmpty)
    setup.begin()
    #expect(setup.step == .permissions)
    setup.completePermissions()
    #expect(setup.step == .ai && setup.needsIdentityConfirmation)
    setup.name = "Sample Person"
    setup.confirmYou()
    #expect(setup.step == .ai)
    #expect(setup.hasMatchingIdentityConfirmation)
    setup.ai = .claude
    let cmd: [String] = try #require(setup.aiCommand)
    #expect(!cmd.contains("--email"))
    #expect(!cmd.contains("--draft-replies"))
    setup.draftReplies = false
    #expect(setup.aiCommand?.suffix(2) == ["--draft-replies", "false"])
    // Editing email or power invalidates the frozen confirmation and refuses init until re-confirmed.
    setup.editIdentity()
    #expect(!setup.hasMatchingIdentityConfirmation)
    #expect(setup.aiCommand == nil)
    // Explicitly accepting the suggestion populates email and requires fresh confirmation.
    setup.acceptSuggestedEmail()
    #expect(setup.email == "hidden-icloud@example.test" && setup.suggestedEmail == nil)
    setup.jump(to: .ai)
    setup.confirmYou()
    let cmdWithEmail: [String] = try #require(setup.aiCommand)
    #expect(cmdWithEmail.contains("--email") && cmdWithEmail.contains("hidden-icloud@example.test"))
    #expect(cmdWithEmail.contains("--never-sleep") && cmdWithEmail.contains("false"))

    setup.editIdentity()
    #expect(setup.needsIdentityConfirmation && setup.aiCommand == nil)
}

@MainActor
@Test("setup-full-disk-access: opening Full Disk Access from Sources routes to Permissions focused on that row")
internal func fullDiskAccessRoutesToPermissionsRow() async throws {
    let replay: Replay = try Replay()
    replay.integrations = [try fixtureIntegration("source:notes", ["state": "waiting_on_user"])]
    await replay.supervisor.refresh()
    let setup: Setup = replay.setup(step: .sources)
    defer { replay.supervisor.stop(); setup.pause() }
    await setup.refresh()
    setup.openFullDiskAccess()
    #expect(setup.step == .permissions)
    #expect(setup.expandedPermission == .fullDiskAccess)
}

@MainActor
@Test("agent-accounts-stale-poll: a poll's list read before his change never overwrites the newer list")
internal func agentsPollNeverOverwritesAChange() async throws {
    let replay: Replay = try Replay()
    let row = { (id: String) in
        """
        {"instanceId":"\(id)","label":"\(id)","enabled":true,"ready":true,"signedIn":true,"canAddAccount":false,\
        "canInstall":false,"canRemove":\(id != "codex"),"canSignIn":false,"canSignOut":true,"canUpdate":false}
        """
    }
    let both = "[\(row("codex")),\(row("codex_1"))]"
    let (gate, release): (AsyncStream<Void>, AsyncStream<Void>.Continuation) = AsyncStream<Void>.makeStream()
    var runs = 0
    replay.holdRun = { _ in
        runs += 1
        // The poll's list waits until his removal and its own list are answered, then answers what T3 had before.
        if runs == 1 {
            for await _ in gate { break }
            replay.replies["agent-service providers"] = (0, both, "")
        } else {
            replay.replies["agent-service providers"] = (0, "[\(row("codex"))]", "")
        }
    }
    await replay.supervisor.refresh()
    let setup: Setup = replay.setup()
    defer { release.finish(); replay.supervisor.stop(); setup.pause() }
    let poll: Task<Void, Never> = Task { await setup.agentAccounts.read(isPoll: true) }
    try await eventually { runs == 1 }
    await setup.agentAccounts.removeAccount("codex_1")
    #expect(setup.agentAccounts.accounts?.map(\.instanceId) == ["codex"])
    release.finish()
    await poll.value
    #expect(setup.agentAccounts.accounts?.map(\.instanceId) == ["codex"])
}

@MainActor
@Test("ai-accounts-prevent-overlap: blocks concurrent AI, Codex and agent edits while updating or signing in")
internal func preventOverlappingAIAndAgentEdits() async throws {
    let replay: Replay = try Replay(started: true)
    let (gate, release): (AsyncStream<Void>, AsyncStream<Void>.Continuation) = AsyncStream<Void>.makeStream()
    let setup: Setup = replay.setup(step: .agents) { args, _ in
        if args == ["sign-in", "codex", "update"] {
            for await _ in gate { break }
            return -1
        }
        return 0
    }
    defer { release.finish(); replay.supervisor.stop(); setup.pause() }
    await setup.refresh()
    setup.configuredEngine = "codex"

    let updateTask: Task<Void, Never> = Task { await setup.codex.update() }
    try await eventually { setup.codex.action == .updating }
    #expect(setup.isAIBusy)
    await setup.pick(.claude)
    await setup.agentAccounts.turn("codex", on: false)
    await setup.agentAccounts.signOut("codex")
    #expect(!replay.ran.contains { $0.first == "ai" })
    #expect(!replay.ran.contains { $0 == ["agent-service", "providers"] })

    setup.codex.cancel()
    release.finish()
    await updateTask.value
    #expect(setup.codex.why == "Cancelled." && !setup.isAIBusy)

    replay.replies["agent-service providers"] = (
        0, #"{"phase":"waiting","flowId":"f1","url":"https://example.test/auth"}"#, ""
    )
    await setup.agentAccounts.signIn("codex")
    #expect(setup.agentAccounts.signIn?.instanceId == "codex")
    let runsBefore = replay.ran.count
    await setup.pick(.claude)
    await setup.codex.update()
    await setup.agentAccounts.turn("claude", on: false)
    #expect(replay.ran.count == runsBefore)
    replay.replies["agent-service providers"] = (0, #"{"phase":"cancelled"}"#, "")
    await setup.agentAccounts.cancelSignIn()
    #expect(setup.agentAccounts.signIn == nil)
}

@MainActor
@Test("primary-codex-account: distinguishes the primary Codex account from added and other accounts")
internal func primaryCodexAccountMatching() async throws {
    let replay: Replay = try Replay(started: true)
    let setup: Setup = replay.setup(step: .agents)
    defer { replay.supervisor.stop(); setup.pause() }
    let decodeAccount = { (json: String) throws -> AgentAccount in
        try JSONDecoder().decode(AgentAccount.self, from: Data(json.utf8))
    }
    let primary: AgentAccount = try decodeAccount(
        """
        {"instanceId":"codex","label":"Codex","enabled":true,"ready":true,"signedIn":false,\
        "canAddAccount":true,"canInstall":false,"canRemove":false,"canSignIn":true,"canSignOut":true,"canUpdate":false}
        """)
    let added: AgentAccount = try decodeAccount(
        """
        {"instanceId":"codex_1","label":"Codex work","enabled":true,"ready":true,"signedIn":true,\
        "canAddAccount":false,"canInstall":false,"canRemove":true,"canSignIn":false,"canSignOut":true,"canUpdate":false}
        """)
    let claude: AgentAccount = try decodeAccount(
        """
        {"instanceId":"claude","label":"Claude","enabled":true,"ready":true,"signedIn":true,\
        "canAddAccount":true,"canInstall":false,"canRemove":false,"canSignIn":false,"canSignOut":true,"canUpdate":false}
        """)
    #expect(setup.agentAccounts.isPrimaryCodex(primary))
    #expect(!setup.agentAccounts.isPrimaryCodex(added))
    #expect(!setup.agentAccounts.isPrimaryCodex(claude))
}

@MainActor
@Test("agent-limit-summary-and-backup-controls: formats windows across midnight and sends confirmed backup ops")
internal func agentLimitSummaryAndBackupControls() async throws {
    let decodeAccount = { (json: String) throws -> AgentAccount in
        try JSONDecoder().decode(AgentAccount.self, from: Data(json.utf8))
    }
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = try #require(TimeZone(secondsFromGMT: 3600))
    let locale = Locale(identifier: "en_US_POSIX")
    let now = try #require(ISO8601DateFormatter().date(from: "2026-12-21T22:00:00+01:00"))

    let sameDay = try decodeAccount(
        """
        {"instanceId":"codex","label":"Codex","enabled":true,"ready":true,"signedIn":true,\
        "limit":{"kind":"session","windowDurationMins":300,"resetsAt":"2026-12-21T23:30:00+01:00"},\
        "canAddAccount":false,"canInstall":false,"canRemove":false,"canSignIn":false,"canSignOut":true,"canUpdate":false}
        """)
    let sameDayText = try #require(sameDay.limitSummary(now: now, calendar: calendar, locale: locale))
    #expect(sameDayText.contains("Codex reached its 5-hour limit. Resets today at "))

    let nextDay = try decodeAccount(
        """
        {"instanceId":"codex","label":"Codex","enabled":true,"ready":true,"signedIn":true,\
        "limit":{"kind":"session","windowDurationMins":300,"resetsAt":"2026-12-22T01:30:00+01:00"},\
        "canAddAccount":false,"canInstall":false,"canRemove":false,"canSignIn":false,"canSignOut":true,"canUpdate":false}
        """)
    let nextDayText = try #require(nextDay.limitSummary(now: now, calendar: calendar, locale: locale))
    #expect(nextDayText.contains("Codex reached its 5-hour limit. Resets Tue, Dec 22 at "))

    let weekly = try decodeAccount(
        """
        {"instanceId":"claudeAgent","label":"Claude","enabled":true,"ready":true,"signedIn":true,\
        "limit":{"kind":"weekly","windowDurationMins":10080,"resetsAt":"2026-12-28T09:00:00+01:00"},\
        "canAddAccount":false,"canInstall":false,"canRemove":false,"canSignIn":false,"canSignOut":true,"canUpdate":false}
        """)
    let weeklyText = try #require(weekly.limitSummary(now: now, calendar: calendar, locale: locale))
    #expect(weeklyText.contains("Claude reached its weekly limit. Resets Mon, Dec 28 at "))

    let replay: Replay = try Replay(started: true)
    let setup: Setup = replay.setup(step: .agents)
    defer { replay.supervisor.stop(); setup.pause() }
    replay.replies["agent-service providers"] = (0, "[]", "")
    let saved = await setup.agentAccounts.setBackup(instanceId: "claudeAgent", model: "claude-opus-5-5")
    let cleared = await setup.agentAccounts.clearBackup()
    #expect(saved && cleared)
    #expect(replay.ran.filter { $0 == ["agent-service", "providers"] }.count == 4)
}

@MainActor
@Test(
    "d4-ai-capability-proof: session reuse, independent readiness, and DeepSeek agent handoff"
)
internal func d4AICapabilityProof() async throws {
    let replay: Replay = try Replay(started: true)
    let setup: Setup = replay.setup(step: .ai) { args, onLine in
        if args == ["sign-in", "claude"] {
            onLine("reused")
            return 0
        }
        return 0
    }
    defer { replay.supervisor.stop(); setup.pause() }
    await setup.refresh()

    // 1. Claude session reuse + independent Memory OK / Agent Not Ready proof.
    replay.replies["agent-service providers"] = (
        0,
        """
        [{"instanceId":"claudeAgent","label":"Claude","enabled":true,"ready":false,"signedIn":false,\
        "canAddAccount":false,"canInstall":false,"canRemove":false,"canSignIn":true,"canSignOut":false,"canUpdate":false}]
        """,
        ""
    )
    await setup.pick(.claude)
    #expect(setup.flows["ai"]?.lines[1].text == "Using your signed-in Claude account")
    #expect(setup.aiReadiness?.memory == .ready("Claude"))
    if case .notReady(let detail) = setup.aiReadiness?.agents {
        #expect(detail.contains("Sign in to Claude"))
    } else {
        Issue.record(
            "Expected agent notReady while memory is ready, got \(String(describing: setup.aiReadiness?.agents))")
    }

    // 2. Opening AI accounts from AIStep returns cleanly back to .ai on Done (and refreshes readiness).
    setup.openAgentsFromAI()
    #expect(setup.step == .agents && setup.agentAccounts.returnTo == .ai)
    replay.replies["agent-service providers"] = (
        0,
        """
        [{"instanceId":"claudeAgent","label":"Claude","enabled":true,"ready":true,"signedIn":true,\
        "canAddAccount":false,"canInstall":false,"canRemove":false,"canSignIn":false,"canSignOut":true,"canUpdate":false}]
        """,
        ""
    )
    setup.closeAgents()
    #expect(setup.step == .ai && setup.agentAccounts.returnTo == nil)
    try await eventually {
        if case .ready = setup.aiReadiness?.agents { return true }
        return false
    }

    // 3. Inverse case: Memory failed while agent account is ready.
    replay.integrations = [try fixtureIntegration("ai", ["state": "waiting_on_user"])]
    await setup.refresh()
    setup.flows["ai"]?.why = "Memory sign-in did not finish."
    if case .notReady(let memWhy) = setup.aiReadiness?.memory, case .ready = setup.aiReadiness?.agents {
        #expect(memWhy.contains("Memory sign-in"))
    } else {
        Issue.record(
            "Expected inverse readiness (memory notReady, agents ready), got \(String(describing: setup.aiReadiness))")
    }

    // 4. OpenRouter memory-only readiness stays memoryOnly even if an unrelated ChatGPT row is signed in on T3.
    let memoryOnlyInfo: Info = try JSONDecoder().decode(
        Info.self,
        from: Data(
            """
            {"started":true,"phonePaired":false,"openAtLogin":true,"updateChecks":true,"restartAfterSeconds":5,\
            "nightlyEveryMinutes":60,"gatewayCommand":["gateway"],"nightlyCommand":["night"],"supervised":[],\
            "status":{"url":"http://127.0.0.1:1/","key":"k"},\
            "aiOverview":{"at":"2026-12-21T22:30:00Z","choicesAt":"2026-12-21T22:29:00Z",\
            "memory":{"provider":"OpenRouter"},\
            "agents":{"configured":"Agents are turned off","effective":"Off"},\
            "askLife":{"configured":"Memory only","effective":"Off","source":"memory_only"}},\
            "setup":{"firstRunPages":["computer","ai","pair"],"outsidePages":["ai","agents","pair"],\
            "languages":[{"code":"en","name":"English"}],"farAnswers":["a","b","c"],\
            "aiPicks":[{"id":"openrouter","name":"OpenRouter","line":"l","fig":"f"}],\
            "addressSuffix":".hostedbyme.app","automationActs":[]}}
            """.utf8))
    replay.info = memoryOnlyInfo
    replay.replies["agent-service providers"] = (
        0,
        """
        [{"instanceId":"codex","label":"ChatGPT","enabled":true,"ready":true,"signedIn":true,\
        "canAddAccount":false,"canInstall":false,"canRemove":false,"canSignIn":false,"canSignOut":true,"canUpdate":false}]
        """,
        ""
    )
    await setup.refresh()
    setup.ai = .openrouter
    setup.flows["ai"] = Flow(lines: [], cancellable: true)
    await setup.agentAccounts.read()
    if case .ready = setup.aiReadiness?.memory, case .memoryOnly(let note) = setup.aiReadiness?.agents {
        #expect(note.contains("OpenRouter is set for memory only"))
    } else {
        Issue.record(
            "Expected OpenRouter memoryOnly agents status even with signed-in ChatGPT row, got \(String(describing: setup.aiReadiness))"
        )
    }

    // 6. Claude memory + explicit custom ChatGPT agent shows ready for ChatGPT even when Claude agent row is signed out.
    let customInfo: Info = try JSONDecoder().decode(
        Info.self,
        from: Data(
            """
            {"started":true,"phonePaired":false,"openAtLogin":true,"updateChecks":true,"restartAfterSeconds":5,\
            "nightlyEveryMinutes":60,"gatewayCommand":["gateway"],"nightlyCommand":["night"],"supervised":[],\
            "status":{"url":"http://127.0.0.1:1/","key":"k"},\
            "aiOverview":{"at":"2026-12-21T22:30:00Z","choicesAt":"2026-12-21T22:29:00Z","memory":{"provider":"Claude"},\
            "agents":{"configured":"Chosen by you","effective":"Codex"},\
            "askLife":{"configured":"Chosen by you","effective":"Codex","instanceId":"codex","source":"custom"}},\
            "setup":{"firstRunPages":["computer","ai","pair"],"outsidePages":["ai","agents","pair"],\
            "languages":[{"code":"en","name":"English"}],"farAnswers":["a","b","c"],\
            "aiPicks":[{"id":"claude","name":"Claude","line":"l","fig":"f"}],\
            "addressSuffix":".hostedbyme.app","automationActs":[]}}
            """.utf8))
    replay.info = customInfo
    replay.replies["agent-service providers"] = (
        0,
        """
        [{"instanceId":"claudeAgent","label":"Claude","enabled":true,"ready":false,"signedIn":false,\
        "canAddAccount":false,"canInstall":false,"canRemove":false,"canSignIn":true,"canSignOut":false,"canUpdate":false}]
        """,
        ""
    )
    await setup.refresh()
    setup.ai = .claude
    setup.flows["ai"] = Flow(lines: [], cancellable: true)
    await setup.agentAccounts.read()
    #expect(setup.aiReadiness?.agents == .ready("Codex"))
}

@MainActor @Test("An agent account nobody has read yet is being checked, never ready")
internal func unreadAgentAccountIsChecking() async throws {
    let replay: Replay = try Replay(started: true)
    let setup: Setup = replay.setup(step: .ai)
    defer { replay.supervisor.stop(); setup.pause() }
    let signedOut: String = """
        [{"instanceId":"claudeAgent","label":"Claude","enabled":true,"ready":false,"signedIn":false,\
        "canAddAccount":false,"canInstall":false,"canRemove":false,"canSignIn":true,"canSignOut":false,"canUpdate":false}]
        """
    for source: String in ["inherited_setup", "inherited_agents", "custom", "hand_over"] {
        func info(choicesAt: String) throws -> Info {
            try JSONDecoder().decode(
                Info.self,
                from: Data(
                    """
                    {"started":true,"phonePaired":false,"openAtLogin":true,"updateChecks":true,"restartAfterSeconds":5,\
                    "nightlyEveryMinutes":60,"gatewayCommand":["gateway"],"nightlyCommand":["night"],"supervised":[],\
                    "status":{"url":"http://127.0.0.1:1/","key":"k"},\
                    "aiOverview":{"at":"2026-12-21T22:30:00Z",\(choicesAt)"memory":{"provider":"Claude"},\
                    "agents":{"configured":"c","effective":"Claude","instanceId":"claudeAgent"},\
                    "askLife":{"configured":"c","effective":"Claude","instanceId":"claudeAgent","source":"\(source)"}},\
                    "setup":{"firstRunPages":["computer","ai","pair"],"outsidePages":["ai","agents","pair"],\
                    "languages":[{"code":"en","name":"English"}],"farAnswers":["a","b","c"],\
                    "aiPicks":[{"id":"claude","name":"Claude","line":"l","fig":"f"}],\
                    "addressSuffix":".hostedbyme.app","automationActs":[]}}
                    """.utf8))
        }
        setup.agentAccounts.accounts = nil
        setup.agentAccounts.why = nil
        setup.ai = .claude
        replay.info = try info(choicesAt: "")
        await setup.supervisor.refresh()
        #expect(setup.aiReadiness?.agents == .checking("Checking agent account…"))

        replay.info = try info(choicesAt: #""choicesAt":"2026-12-21T22:29:00Z","#)
        await setup.supervisor.refresh()
        #expect(setup.aiReadiness?.agents == .ready("Claude"))
        // "Claude and DeepSeek": memory runs on OpenRouter, agents on Claude.
        setup.ai = .openrouter
        #expect(setup.aiReadiness?.agents == .ready("Claude"))
        setup.ai = .claude

        // A catalog saved before T3 stopped answering says nothing of now.
        replay.info = try info(choicesAt: #""choicesAt":"2026-12-21T22:20:00Z","#)
        await setup.supervisor.refresh()
        #expect(setup.aiReadiness?.agents == .checking("Checking agent account…"))
        replay.replies["agent-service providers"] = (1, "", "Life could not reach your agents.")
        await setup.agentAccounts.read()
        #expect(setup.aiReadiness?.agents == .notReady("Life could not reach your agents."))

        replay.replies["agent-service providers"] = (0, signedOut, "")
        await setup.agentAccounts.read()
        #expect(setup.aiReadiness?.agents == .notReady("Sign in to Claude in AI accounts so Ask Life can run."))

        // The same row with no sign-in to offer: unread, never called signed out.
        let unread: String = signedOut.replacingOccurrences(of: #""canSignIn":true"#, with: #""canSignIn":false"#)
        replay.replies["agent-service providers"] = (0, unread, "")
        await setup.agentAccounts.read()
        #expect(
            setup.aiReadiness?.agents
                == .notReady("Life couldn’t confirm Claude is ready. Check it in AI accounts."))
    }
}

@MainActor @Test("An AI never signed in says so after Life restarts, instead of checking forever")
internal func aiNeverSignedInAfterRestart() async throws {
    let replay: Replay = try Replay(started: true)
    replay.replies["settings"] = (0, #"{"engine":"claude"}"#, "")
    replay.integrations = [
        try fixtureIntegration("ai", ["state": "waiting_on_user", "why": "Claude needs its sign-in."])
    ]
    let setup: Setup = replay.setup(step: .ai)
    defer { replay.supervisor.stop(); setup.pause() }
    await setup.readSettings()
    await setup.refresh()
    #expect(setup.flows["ai"] == nil)
    #expect(setup.aiReadiness?.memory == .notReady("Claude needs its sign-in."))
}

@MainActor @Test("A sign-in that lands after a failed setup is ready, but never on the AI before an unsaved pick")
internal func aiRecoversAfterFailure() async throws {
    let replay: Replay = try Replay(started: true)
    replay.integrations = [try fixtureIntegration("ai", ["state": "waiting_on_user"])]
    let setup: Setup = replay.setup(step: .ai) { args, _ in args.first == "sign-in" ? 1 : 0 }
    defer { replay.supervisor.stop(); setup.pause() }
    await setup.refresh()
    await setup.pick(.claude)
    let why: String = try #require(setup.flows["ai"]?.why)
    #expect(setup.aiReadiness?.memory == .notReady(why) && setup.canDeferAISetup && setup.aiAnswer == nil)

    replay.integrations = [try fixtureIntegration("ai", ["state": "working"])]
    setup.needsAICommand = true
    await setup.refresh()
    #expect(setup.aiReadiness?.memory == .notReady(why) && setup.aiAnswer == nil)

    setup.needsAICommand = false
    await setup.refresh()
    #expect(setup.aiReadiness?.memory == .ready("Claude"))
    #expect(!setup.canDeferAISetup && setup.aiAnswer == "Continue")
    // Its red words go too.
    #expect(setup.flows["ai"]?.why == nil && setup.flows["ai"]?.done == true)
}

@MainActor @Test("D7 progress dots track deferred source flow cleanly and hide on standalone outside pages")
internal func deferredSourceFlowDotsAndStandaloneEntry() async throws {
    let replay = try Replay(started: true)
    replay.integrations = [
        try fixtureIntegration("ai", ["howFarBack": ["choices": []]]),
        try fixtureIntegration("source:notes", ["state": "working", "requirements": []]),
    ]
    await replay.supervisor.refresh()
    defer { replay.supervisor.stop() }
    let setup = replay.setup()
    defer { setup.pause() }
    await setup.refresh()

    // Deferred source flow (`sources -> messaging -> far`) groups sources + messaging under one progress dot.
    setup.openPage(SetupStep.sources.rawValue)
    #expect(setup.step == .sources)
    #expect(setup.progressSteps == [.sources, .far])
    setup.advance()
    #expect(setup.step == .messaging)
    #expect(setup.canGoBack)
    #expect(setup.progressSteps == [.sources, .far])
    setup.advance()
    #expect(setup.step == .far)
    #expect(setup.canGoBack)
    #expect(setup.progressSteps == [.sources, .far])

    // Opening messaging directly (e.g. Imports -> Older WhatsApp chats...) clears inSourceFlow, hides Back and dots.
    setup.openPage(SetupStep.messaging.rawValue)
    #expect(setup.step == .messaging)
    #expect(!setup.canGoBack)
    #expect(setup.progressSteps.isEmpty)

    // Standalone outside pages (backup, langs, address) also show no first-run dots.
    for standalone in [SetupStep.backup, .langs, .address] {
        setup.openPage(standalone.rawValue)
        #expect(setup.step == standalone)
        #expect(!setup.canGoBack)
        #expect(setup.progressSteps.isEmpty)
    }
}

@MainActor
@Test("A backup found after Mac access offers Move before sign-in without interrupting identity edits")
func moveOfferAfterPermissions() async throws {
    let replay = try Replay(started: false, paired: false, fullDiskAccess: true)
    let setup = replay.setup(step: .ai)
    defer { replay.supervisor.stop(); setup.pause() }
    await setup.refresh()
    setup.name = "Sample Owner"
    replay.replies["move discover"] = (
        0,
        #"[{"name":"Cloud","folder":"/tmp/cloud","repository":"/tmp/cloud/Life backup/restic","hasConfig":true}]"#,
        ""
    )
    setup.checkForMoveBeforeSignIn()
    #expect(setup.needsIdentityConfirmation && setup.moveOffer == nil)
    setup.confirmYou()
    #expect(setup.checkingForMove)
    await setup.pick(.claude)
    #expect(!replay.ran.contains { $0.first == "init" })
    for _ in 0..<100 where setup.checkingForMove { await Task.yield() }
    #expect(setup.moveOffer?.folder == "/tmp/cloud")
    await setup.pick(.claude)
    #expect(!replay.ran.contains { $0.first == "init" })
    setup.startNewLife()
    #expect(setup.step == .ai && setup.moveOffer == nil && setup.hasMatchingIdentityConfirmation)
    await setup.pick(.claude)
    #expect(replay.ran.contains { $0.first == "init" })
}

@MainActor
@Test("A failed backup search releases provider selection")
func moveOfferAfterPermissionsFailure() async throws {
    let replay = try Replay(started: false)
    let setup = replay.setup(step: .ai)
    defer { replay.supervisor.stop(); setup.pause() }
    await setup.refresh()
    setup.name = "Sample Owner"
    setup.confirmYou()
    replay.replies["move discover"] = (1, "", "Unavailable")
    setup.checkForMoveBeforeSignIn()
    for _ in 0..<100 where setup.checkingForMove { await Task.yield() }
    #expect(!setup.checkingForMove && setup.moveOffer == nil)
    await setup.pick(.claude)
    #expect(replay.ran.contains { $0.first == "init" })
}

@MainActor
@Test("A pre-init link or restart cannot bypass identity confirmation")
internal func preInitDeepLinkAndAlwaysOnPersistence() async throws {
    let withFDA = try Replay(started: false, fullDiskAccess: true)
    defer { withFDA.supervisor.stop() }
    let pairDeepLink = withFDA.setup(pageID: "pair")
    defer { pairDeepLink.pause() }
    await pairDeepLink.refresh()
    #expect(pairDeepLink.step == .ai)
    pairDeepLink.pause()

    let disclosedSetup = withFDA.setup(pageID: "ai")
    defer { disclosedSetup.pause() }
    await disclosedSetup.refresh()
    #expect(disclosedSetup.step == .ai)

    // A cold launch before init must not trust an unconfirmed identity.
    disclosedSetup.name = "Sample Owner"
    disclosedSetup.confirmYou()
    #expect(disclosedSetup.step == .ai)
    disclosedSetup.pause()

    let reopened = withFDA.setup()
    defer { reopened.pause() }
    await reopened.refresh()
    #expect(reopened.needsIdentityConfirmation)
    #expect(reopened.step == .ai)
    #expect(reopened.powerMode == nil)
    reopened.ai = .claude
    #expect(reopened.aiCommand == nil)
    reopened.name = "Sample Owner"
    reopened.confirmYou()
    #expect(reopened.step == .ai)
    await reopened.pick(.claude)
    let initRun = try #require(withFDA.ran.first { $0.first == "init" })
    let nsIndex = try #require(initRun.firstIndex(of: "--never-sleep"))
    #expect(initRun[nsIndex + 1] == "false")
    #expect(!withFDA.ran.contains { $0.starts(with: ["settings", "never-sleep"]) })
}

@MainActor
@Test("wp4-far-save-lock: Back and duplicate submits are blocked while FarStep awaits backfillFrom save")
func farSaveBlocksBackAndDuplicateSubmits() async throws {
    let replay = try Replay(started: true, paired: true)
    let ai = try JSONDecoder.wire.decode(
        Integration.self,
        from: Data(
            """
            {"id":"ai","group":"ai","name":"Claude","icon":"claude","privacy":"Local","state":"working","requirements":[],\
            "howFarBack":{"choices":[{"label":"Last month","from":"2026-11-22","hours":3,"pick":true}]}}
            """.utf8))
    let notes = try JSONDecoder.wire.decode(
        Integration.self,
        from: Data(
            #"{"id":"source:notes","group":"sources","name":"Notes","icon":"notes","privacy":"Local","state":"working","requirements":[]}"#
                .utf8))
    replay.integrations = [ai, notes]
    var gate: CheckedContinuation<(Int32, String, String), Never>?
    var backfillWrites = 0
    let host = SetupHost(
        progress: SetupProgress { _ in (0, "", "") },
        run: { args, _ in
            if args.count >= 3 && args[0] == "settings" && args[1] == "set" && args[2] == "backfillFrom" {
                backfillWrites += 1
                return await withCheckedContinuation { cont in gate = cont }
            }
            if args == ["settings"] { return (0, #"{"engine":"claude","sources":["notes"]}"#, "") }
            if args == ["backup", "check"] { return (0, #"{"ready":false}"#, "") }
            return (0, "{}", "")
        },
        stream: { _, _ in 0 },
        computer: { .failure(.unreachable) },
        languageMode: { _, _ in .success(.local) },
        icloudAccounts: { "" }, open: { _ in }, activate: {}, closeWindow: {},
        signIn: { _, _, _, _ in }, qrImage: { _ in nil }, defaults: replay.defaults
    )
    let setup = Setup(supervisor: replay.supervisor, step: .sources, host: host)
    defer { replay.supervisor.stop(); setup.pause() }
    await setup.refresh()
    setup.advance()
    setup.advance()
    #expect(setup.step == .far && setup.canGoBack)

    let saveTask = Task { await setup.submitFar() }
    try await eventually { gate != nil }
    #expect(setup.savingFar)
    #expect(setup.farAnswer == "Saving your choice…")
    // Duplicate submit and Back must both be blocked while the write is in flight.
    await setup.submitFar()
    setup.back()
    #expect(setup.step == .far)
    #expect(backfillWrites == 1)

    gate?.resume(returning: (0, "", ""))
    await saveTask.value
    #expect(!setup.savingFar)
    #expect(setup.closingState == .connected)
}

@MainActor
@Test("Move sends the recovery field only on stdin and refuses an empty field")
func moveRecoveryField() async throws {
    let replay = try Replay(started: false)
    let setup = replay.setup(step: .move)
    defer { replay.supervisor.stop(); setup.pause() }
    setup.moveFolder = "/tmp/backup"
    setup.moveKey = "  "
    let refused = await setup.restoreMove()
    #expect(!refused && replay.restoreInputs.isEmpty)
    setup.moveKey = "  synthetic-key  "
    replay.replies["move restore /tmp/backup --key-stdin --progress"] = (0, #"{"ok":true}"#, "")
    let restored = await setup.restoreMove()
    #expect(restored)
    #expect(replay.restoreInputs == ["synthetic-key\n"])
    #expect(!replay.ran.flatMap { $0 }.contains { $0.contains("synthetic-key") })
    #expect(setup.moveKey.isEmpty)
}

@MainActor
@Test(
    "after a move, one list: what the helper read and this Mac's permissions, each opening its page and coming back"
)
func moveListOpensEachPageAndComesBack() async throws {
    let replay = try Replay(started: false, paired: false, fullDiskAccess: false)
    replay.replies["settings"] = (0, #"{"engine":"claude","sources":["notes"]}"#, "")
    replay.replies["backup check"] = (0, #"{"ready":true}"#, "")
    replay.replies["move restore /tmp/backup --key-stdin --progress"] = (
        0,
        """
        {"type":"progress","stage":0,"phase":"verifying","label":"Unlocking your backup"}
        {"type":"progress","stage":1,"phase":"restoring_life","label":"Restoring memory and archive"}
        {"type":"progress","stage":3,"phase":"committing","label":"Finishing up on this computer"}
        {"ok":true,"lifeFiles":15,"voiceRestored":true}
        """,
        ""
    )
    replay.holdRun = { args in
        if args.prefix(2) == ["move", "restore"] {
            replay.info = try! answer(started: true, paired: false, wanted: [], fullDiskAccess: false)
            // The read right after the restore fails: what this Mac had before never stands for it.
            replay.replies["settings"] = (1, "", "")
        }
    }

    let setup = replay.setup(step: .move)
    defer { replay.supervisor.stop(); setup.pause() }
    await setup.refresh()
    setup.moveMode = .arrive
    setup.moveFolder = "/tmp/backup"

    let ok = await setup.restoreMove(key: "recovery-key-123")
    #expect(ok)
    #expect(setup.moveMode == .restored)
    #expect(setup.moveStage == 4)
    #expect(setup.effectiveMoveMode == .restored)
    #expect(setup.moveLines == nil, "nothing is said before it was read")
    setup.moveSummary = MoveSummary(brought: "Memory came with it.", lines: [])
    setup.movePermissions = Dictionary(uniqueKeysWithValues: setup.applicablePermissions.map { ($0, .on) })
    #expect(!setup.isMoveDone, "which permissions count isn't known yet")
    setup.moveSummary = nil
    replay.replies["settings"] = (0, #"{"engine":"claude","sources":["notes"]}"#, "")

    // The list: what the helper read, then this Mac's own permissions.
    replay.replies["move summary"] = (
        0,
        """
        {"brought":"Memory and messages came with it.","lines":[
        {"id":"google","name":"Google","state":"todo","act":"Sign in","step":"sources"},
        {"id":"apps","name":"Paired apps","state":"failed","act":"Pair","step":"pair"}]}
        """, ""
    )
    await setup.refresh()
    #expect(setup.hasReadSettings, "a failed read is tried again")
    let lines = try #require(setup.moveLines)
    #expect(lines.prefix(2).map(\.id) == ["google", "apps"])
    #expect(lines[1].state == .failed)
    #expect(lines.contains { $0.id == "full_disk_access" && $0.step == "permissions" })
    #expect(!setup.isMoveDone)

    // Life kept nothing of the move, or a permission wasn't read: neither is done.
    replay.replies["move summary"] = (0, "null", "")
    await setup.refresh()
    #expect(setup.moveLines?.first?.state == .unknown)
    #expect(!setup.isMoveDone)
    replay.replies["move summary"] = (0, #"{"brought":"Memory came with it.","lines":[]}"#, "")
    await setup.refresh()
    setup.movePermissions = [:]
    #expect(setup.moveLines?.isEmpty == false && !setup.isMoveDone)
    // What Life can't be sure of doesn't hold "Done" back.
    setup.movePermissions = Dictionary(uniqueKeysWithValues: setup.applicablePermissions.map { ($0, .on) })
    let others = MoveLine(id: "others", name: "1Password and plugins", state: .unknown, isOptional: true)
    setup.moveSummary = MoveSummary(brought: "Memory came with it.", lines: [others])
    #expect(setup.isMoveDone)
    setup.moveSummary = MoveSummary(brought: "Memory came with it.", lines: lines)

    // Each line opens its page, and that page's end or Back returns to the list.
    setup.openMoveLine(lines[0])
    #expect(setup.step == .sources && setup.canGoBack)
    setup.advance()
    #expect(setup.step == .move && setup.effectiveMoveMode == .restored)
    setup.openMoveLine(lines[1])
    #expect(setup.step == .pair)
    setup.back()
    #expect(setup.step == .move && setup.effectiveMoveMode == .restored)
    let disk = try #require(lines.first { $0.id == "full_disk_access" })
    setup.openMoveLine(disk)
    #expect(setup.step == .permissions && setup.permissionsMode == .move)
    #expect(replay.defaults.bool(forKey: Setup.movePermissionsPending), "a Quit & Reopen comes back to the list")
    setup.completePermissions()
    #expect(setup.step == .move && setup.effectiveMoveMode == .restored)
    #expect(!replay.defaults.bool(forKey: Setup.movePermissionsPending))

    // "Finish later" ends setup and leaves the move open.
    await setup.leaveMoveList()
    #expect(setup.closingState != nil)
    #expect(!replay.ran.contains(["move", "finish"]))
}

@MainActor
@Test("move-ui-honesty-controls: real progress decoding, Back from arrive, and active-elsewhere refresh")
func moveProgressStreamingBackAndActiveElsewhereRefresh() async throws {
    let replay = try Replay(started: false, paired: false, fullDiskAccess: true)
    var seenStages: [(Int, String?)] = []
    let setup = replay.setup(
        step: .move,
        streamHandler: { args, line in
            if args == ["move", "prepare", "--progress"] {
                line(
                    #"{"type":"progress","stage":0,"phase":"waiting_lock","label":"Waiting for memory to finish saving"}"#
                )
                line(#"{"type":"progress","stage":1,"phase":"backup_life","label":"Saving memory and archive"}"#)
                line(#"{"type":"progress","stage":2,"phase":"backup_voice","label":"Saving voice recordings"}"#)
                line(#"{"ok":true}"#)
                return 0
            }
            return 0
        }
    )
    defer { replay.supervisor.stop(); setup.pause() }
    await setup.refresh()

    // 1. Deep-linking `.move` with `moveMode == nil` on a fresh Mac resolves `.arrive` and keeps Back enabled.
    #expect(setup.step == .move)
    #expect(setup.moveMode == nil)
    #expect(setup.effectiveMoveMode == .arrive)
    #expect(setup.canGoBack)

    // 1b. Back button on fresh Mac arrive screen returns to Welcome (.computer).
    setup.openMove(mode: .arrive)
    #expect(setup.step == .move)
    #expect(setup.canGoBack)
    setup.back()
    #expect(setup.step == .computer)
    #expect(setup.moveMode == nil)

    // 2. Active-elsewhere discovery clears error code automatically once old computer parks.
    setup.openMove(mode: .arrive, folder: "/tmp/cloud")
    replay.replies["move discover /tmp/cloud"] = (
        0,
        #"[{"name":"iCloud Drive","folder":"/tmp/cloud","repository":"/tmp/cloud/Life backup/restic","hasConfig":true,"activeHost":{"hostId":"old","platform":"macos","state":"active","updatedAt":"2026-12-26T10:00:00Z"}}]"#,
        ""
    )
    await setup.discoverMoveSources(extraFolder: "/tmp/cloud")
    #expect(setup.moveSources.first?.activeHost?.state == "active")
    #expect(setup.moveSources.first?.isActiveElsewhere == true)
    setup.moveErrorCode = "active_elsewhere"
    setup.moveError = "Another computer"
    replay.replies["move discover /tmp/cloud"] = (
        0,
        #"[{"name":"Cloud","folder":"/tmp/cloud","repository":"/tmp/cloud/Life backup/restic","hasConfig":true,"isActiveHere":true,"activeHost":{"hostId":"this-mac","platform":"darwin","state":"active","updatedAt":"2026-12-26T10:01:00Z"}}]"#,
        ""
    )
    await setup.discoverMoveSources(extraFolder: "/tmp/cloud", silent: true)
    #expect(setup.moveSources.first?.isActiveElsewhere == false)
    #expect(setup.moveErrorCode == nil)
    #expect(setup.moveError == nil)
    setup.moveErrorCode = "active_elsewhere"
    setup.moveFolder = "/tmp/another"
    #expect(setup.moveErrorCode == nil)
    setup.moveFolder = "/tmp/cloud"
    setup.moveErrorCode = "active_elsewhere"

    replay.replies["move discover /tmp/cloud"] = (
        0,
        #"[{"name":"iCloud Drive","folder":"/tmp/cloud","repository":"/tmp/cloud/Life backup/restic","hasConfig":true,"activeHost":{"hostId":"old","platform":"macos","state":"parked","updatedAt":"2026-12-26T10:02:00Z"}}]"#,
        ""
    )
    await setup.discoverMoveSources(extraFolder: "/tmp/cloud", silent: true)
    #expect(setup.moveSources.first?.activeHost?.state == "parked")
    #expect(setup.moveErrorCode == nil)

    // 3. prepareMove streams real progress without any fake timer and lands in .resting.
    setup.moveMode = .leave
    await setup.prepareMove()
    seenStages.append((setup.moveStage, setup.moveStageDetail))
    #expect(setup.moveMode == .resting)
    #expect(seenStages.first?.0 == 4)
    #expect(seenStages.first?.1 == nil)
}

@MainActor
@Test("Set up later confirms identity once and goes to connecting apps without a sign-in")
func freshSetupWithoutAI() async throws {
    let replay = try Replay(started: false)
    let setup = replay.setup(step: .ai)
    defer { replay.supervisor.stop(); setup.pause() }
    await setup.refresh()
    await setup.startWithoutAI()
    #expect(!replay.ran.contains { $0.first == "init" })
    setup.name = "Sample Owner"
    setup.email = "sample@example.test"
    setup.confirmYou()
    let started = try answer(started: true, paired: false, wanted: [], fullDiskAccess: true)
    replay.holdRun = { [weak replay] args in
        if args.first == "init" { replay?.info = started }
    }
    await setup.startWithoutAI()
    await setup.startWithoutAI()
    let calls = replay.ran.filter { $0.first == "init" }
    #expect(calls.count == 1)
    let args = try #require(calls.first)
    #expect(args.contains("later") && args.contains("sample@example.test"))
    #expect(setup.step == .computerScreen && replay.streamed.isEmpty)
}
