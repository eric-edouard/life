import AppKit
import LifeAppCore
import LifeAppWire
import LifeWire
import SwiftUI
import Testing
@testable import LifeApp

/// Setup's controls say what they do and stay where they are, on the real pages at the window's one size.
@MainActor
@Suite(.serialized)
internal struct SetupBlockersRenderedUITests {
    @Test("Both Start choices work while a setup opt-out is waiting")
    internal func startsDuringSave() async throws {
        for moving in [false, true] {
            let (gate, release) = AsyncStream<Void>.makeStream()
            defer { release.finish() }
            let progress = SetupProgress { args in
                if args.last == "status" { return (0, #""on""#, "") }
                for await _ in gate { break }
                return (1, "", "")
            }
            let page = try Page(
                info: ["started": false], step: nil, progress: progress,
                run: { args in
                    if args == ["move", "discover"], moving {
                        return (
                            0,
                            #"[{"name":"Cloud","folder":"/tmp/cloud","repository":"/tmp/cloud/Life backup/restic","hasConfig":true}]"#,
                            ""
                        )
                    }
                    return (0, "{}", "")
                })
            defer { page.close() }
            await page.show { progress.isReady }
            if moving { await page.setup.discoverMoveSources() }
            progress.set(false)
            await page.settle { progress.isSaving }
            let start = moving ? page.cardElement("Start a new Life") : page.button("Start")
            _ = try #require(start).accessibilityPerformPress?()
            await page.settle { page.setup.step != .computer }
            #expect(page.setup.step != .computer && progress.isSaving)
        }
    }

    @Test("rendered-share-progress-explains-start-and-the-retry-names-its-direction")
    internal func shareProgress() async throws {
        let helper: FakeHelper = .init()
        let progress: SetupProgress = .init { args in
            if args == ["settings", "setup-report", "status"] { return (0, #""off""#, "") }
            return (args.contains("set") && helper.refuses ? 1 : 0, "", "")
        }
        let page: Page = try .init(info: ["started": false], step: .computer, progress: progress)
        defer { page.close() }
        await page.show { progress.isReady }
        let disclosure = "Runs from Start until your phone is paired."
        #expect(!progress.isOn && page.says(disclosure))
        #expect(page.setupSharing == progress.isOn)
        try await page.captureSwitch("mac-1-default-off")

        progress.set(true)
        await page.settle { progress.isOn }
        #expect(progress.isOn && page.says(disclosure))
        #expect(page.setupSharing == progress.isOn)
        try await page.captureSwitch("mac-1-sharing-on")

        progress.set(false)
        await page.settle { !progress.isSaving }
        #expect(!progress.isOn && page.says(disclosure))
        #expect(page.setupSharing == progress.isOn)
        try await page.captureSwitch("mac-1-sharing-off")

        progress.set(true)
        await page.settle { progress.isOn }
        #expect(!progress.failed)
        #expect(progress.isOn && page.says(disclosure))

        helper.refuses = true
        progress.set(false)
        await page.settle { progress.failed }
        #expect(page.button("Turn off") != nil && page.says("Sharing is paused here."))
        #expect(!progress.isOn && page.says(disclosure))
        #expect(page.setupSharing == progress.isOn)
        try await page.captureSwitch("mac-1-turn-off-failed")
    }

    @Test("rendered-ai-cards-say-what-a-tap-does-and-a-failed-setup-is-never-in-use")
    internal func aiCards() async throws {
        let (gate, release): (AsyncStream<Void>, AsyncStream<Void>.Continuation) = AsyncStream<Void>.makeStream()
        let page: Page = try .init(
            info: ["started": true], integrations: [Self.ai("working")], step: .ai,
            stream: { _, _ in
                for await _ in gate { break }; return 1
            },
            run: { args in args == ["settings"] ? (0, #"{"engine":"claude"}"#, "") : (0, "{}", "") })
        defer { page.close() }
        await page.setup.readSettings()
        page.setup.jump(to: .ai)
        await page.show { page.card("Claude") != nil }
        #expect(page.card("Claude")?.contains("In use") == true)
        #expect(page.card("ChatGPT")?.contains("Set up") == true)
        #expect(page.card("OpenRouter")?.contains("Set up") == true)
        try await page.capture("mac-2-cards")

        let pick: Task<Void, Never> = Task { await page.setup.pick(.codexCLI) }
        await page.settle { page.card("ChatGPT")?.contains("Setting up") == true }
        #expect(page.card("ChatGPT")?.contains("Setting up") == true)
        try await page.capture("mac-2-setting-up")

        release.finish()
        await pick.value
        await page.settle { page.setup.flows["ai"]?.failed == true }
        #expect(page.setup.ai == .codexCLI && !page.says("In use") && !page.says("Setting up"))
        let why: String = try #require(page.setup.flows["ai"]?.why)
        #expect(page.count(why) == 1 && page.setup.aiReadiness?.memory == .ready("Claude"))
        try await page.capture("mac-2-failed")

        // Its sign-in failed, so it was never saved: Claude is still the one in use.
        page.setup.changeAIAccount()
        #expect(page.setup.aiCardStatus("claude") == .inUse)
    }

    @Test("rendered-an-address-that-cannot-be-read-says-so-and-tries-again")
    internal func addressUnread() async throws {
        let gateway: FakeGateway = .init()
        let page: Page = try .init(info: ["started": true], step: .address, gateway: { gateway })
        defer { page.close() }
        page.setup.jump(to: .address)
        await page.show { page.says("Life couldn’t read the address.") }
        #expect(page.says("Life couldn’t read the address.") && !page.says("Ready. Nothing to do."))
        #expect(page.button("Continue") == nil)
        try await page.capture("mac-p2-address-failed")

        gateway.status = #"{"customPick":"garden","name":"garden.hostedbyme.app"}"#
        _ = page.button("Try again")?.accessibilityPerformPress?()
        await page.settle { page.says("Ready. Nothing to do.") }
        #expect(page.says("Ready. Nothing to do.") && !page.says("Life couldn’t read the address."))
        try await page.capture("mac-p2-address-ready")

        // His earlier pick is kept by its name: asked for without one, a random name would replace it.
        await page.setup.address.pick()
        #expect(gateway.picked == ["garden"])

        // Or he lets it go for a random one, asked for without a name.
        page.setup.address.phase = .picking
        await page.settle { page.button("Use random name") != nil }
        _ = page.button("Use random name")?.accessibilityPerformPress?()
        await page.settle { gateway.picked.count == 2 }
        #expect(gateway.picked == ["garden", nil])

        gateway.status =
            #"{"address":"https://abcdef2345.hostedbyme.app","canChange":true,"expires":"2099-03-01T00:00:00Z","pendingName":"garden"}"#
        page.setup.address.phase = .picking
        await page.setup.address.read()
        await page.settle { page.says("Finishing your new address") }
        #expect(page.says("Current address."))
        try await page.capture("mac-p2-address-renaming")
    }

    @Test("rendered-expired-web-address-never-claims-online-or-spins-and-recovers-on-recheck")
    internal func addressExpiredRecoversOnRecheck() async throws {
        let gateway: FakeGateway = .init()
        gateway.status =
            #"{"address":"https://sam-notes.hostedbyme.app","canChange":false,"expires":"2020-01-01T00:00:00Z","renewFailed":"acme timeout"}"#
        let page: Page = try .init(info: ["started": true], step: .address, gateway: { gateway })
        defer { page.close() }
        page.setup.jump(to: .address)
        await page.show { page.says("Your web address certificate expired") }
        #expect(page.says("Certificate expired.") && page.says("Life renews it automatically"))
        #expect(!page.says("acme timeout"))
        #expect(!page.says("Your Life is online") && !page.says("Making it yours"))
        #expect(!page.says("Current address. Nothing to do."))
        #expect(page.button("Done") == nil && page.button("Close") != nil)
        #expect(page.button("Copy") == nil && page.button("Check again") != nil)

        // Failed recheck stays honest and keeps Check again and Close in place.
        gateway.status = nil
        _ = page.button("Check again")?.accessibilityPerformPress?()
        await page.settle { page.says("Life couldn’t read the address.") }
        #expect(page.button("Check again") != nil && page.button("Close") != nil && page.button("Copy") == nil)

        gateway.status =
            #"{"address":"https://sam-notes.hostedbyme.app","canChange":false,"expires":"2099-01-01T00:00:00Z"}"#
        _ = page.button("Check again")?.accessibilityPerformPress?()
        await page.settle { page.says("Your Life is online") }
        #expect(page.says("Secure and reachable.") && page.button("Copy") != nil && page.button("Done") != nil)
        #expect(!page.says("Your web address certificate expired"))

        // Random expired address keeps Pick my own usable without inviting Copy.
        gateway.status =
            #"{"address":"https://k3f9q2m7xa.hostedbyme.app","canChange":true,"expires":"2020-01-01T00:00:00Z"}"#
        await page.setup.address.read()
        await page.settle { page.button("Pick my own") != nil }
        #expect(page.button("Check again") != nil && page.button("Close") != nil && page.button("Copy") == nil)
        _ = page.button("Pick my own")?.accessibilityPerformPress?()
        await page.settle { page.says("3 to 30 letters, numbers or hyphens.") }
        #expect(page.says("3 to 30 letters, numbers or hyphens."))
    }

    @Test("rendered-a-phone-not-paired-after-three-minutes-says-what-to-check")
    internal func pairLate() async throws {
        let (gate, release): (AsyncStream<Void>, AsyncStream<Void>.Continuation) = AsyncStream<Void>.makeStream()
        let page: Page = try .init(
            info: ["started": true], step: .pair,
            sleep: { asked in
                guard asked == .seconds(180) else { return try await Task.sleep(for: .seconds(60)) }
                for await _ in gate { break }
            },
            run: { args in
                args == ["pair", "--link"] ? (0, "https://life.example.com/pair?code=SAMPLE", "") : (0, "{}", "")
            })
        defer { page.close() }
        page.setup.jump(to: .pair)
        await page.show { page.setup.pairing.qr != nil }
        #expect(page.setup.pairing.qr != nil && !page.says("Not paired yet."))
        release.yield()
        await page.settle { page.setup.pairing.isLate }
        #expect(page.says("Not paired yet.") && page.says("The code is less than 5 minutes old"))
        try await page.capture("mac-p2-pair-late")
        _ = page.button("New code")?.accessibilityPerformPress?()
        await page.settle { !page.setup.pairing.isLate }
        #expect(!page.says("Not paired yet."))
    }

    @Test("rendered-an-ai-never-signed-in-says-so-on-its-step")
    internal func aiNeverSignedIn() async throws {
        let page: Page = try .init(
            info: ["started": true], integrations: [Self.ai("waiting_on_user", why: "Claude needs its sign-in.")],
            step: .ai,
            run: { args in args == ["settings"] ? (0, #"{"engine":"claude"}"#, "") : (0, "{}", "") })
        defer { page.close() }
        await page.setup.readSettings()
        page.setup.jump(to: .ai)
        await page.show { page.says("Claude needs its sign-in.") }
        #expect(page.says("Claude needs its sign-in.") && !page.says("Checking Claude"))
        try await page.capture("mac-g4-ai-step")
    }

    @Test("rendered-ai-problem-and-its-buttons-come-before-the-picker")
    internal func aiProblemFirst() async throws {
        let page: Page = try .init(
            info: [
                "started": true,
                "aiOverview": [
                    "at": "2026-12-21T22:30:00Z", "memory": ["provider": "Claude"],
                    "agents": ["configured": "Claude", "effective": "Claude"],
                    "askLife": [
                        "configured": "Claude", "effective": "Off", "source": "unset",
                        "status": "Sign in to Claude in AI accounts so Ask Life can run.",
                    ],
                ],
            ],
            integrations: [Self.ai("working")], step: .ai,
            run: { args in args == ["settings"] ? (0, #"{"engine":"claude"}"#, "") : (0, "{}", "") })
        defer { page.close() }
        await page.setup.readSettings()
        page.setup.jump(to: .ai)
        await page.show { page.button("Open AI accounts") != nil }
        let recovery: NSRect = try #require(page.button("Open AI accounts")?.accessibilityFrame?())
        let picker: NSRect = try #require(page.cardElement("Claude")?.accessibilityFrame?())
        // Screen coordinates grow upwards: the problem sits above the first card, inside the window.
        #expect(recovery.minY > picker.maxY)
        #expect(page.window.frame.contains(recovery))
        try await page.capture("mac-3-problem-first")
    }

    @Test("rendered-refused-google-keeps-its-address-and-says-why-once")
    internal func refusedGoogle() async throws {
        let google: Integration = try RenderedSetupHarness.makeIntegration(
            id: "google", name: "Google", state: "off", overrides: ["requirements": []])
        let page: Page = try .init(
            info: ["started": true], integrations: [google], step: .sources,
            run: { args in args.first == "connect-google" ? (1, "", "admin_policy_enforced") : (0, "{}", "") })
        defer { page.close() }
        page.setup.jump(to: .sources)
        await page.setup.refresh()
        page.setup.toggle(google)
        page.setup.googleEmail = "sample@example.test"
        await page.show { page.button("Connect Google") != nil }
        _ = page.button("Connect Google")?.accessibilityPerformPress?()
        await page.settle { page.setup.sourceProgress == nil && !page.setup.rowWhy.isEmpty }
        #expect(page.count("Your Google Workspace admin blocked Life") == 1)
        #expect(page.says("Google email address") && page.setup.googleEmail == "sample@example.test")
        #expect(page.button("Try again") != nil)
        try await page.capture("mac-4-google-refused")
        _ = page.button("Skip for now")?.accessibilityPerformPress?()
        await page.settle { page.setup.step == .messaging }
        #expect(page.setup.step == .messaging)
    }

    @Test("rendered-a-folder-found-late-moves-no-button-and-is-not-picked")
    internal func lateFolder() async throws {
        let helper: FakeHelper = .init()
        let page: Page = try .init(
            info: ["started": true], step: .backup,
            run: { args in
                if args == ["backup", "folders"] { return (0, helper.folders, "") }
                if args.starts(with: ["backup", "start"]) { helper.backupStarts += 1 }
                return (0, "{}", "")
            })
        defer { page.close() }
        page.setup.jump(to: .backup)
        await page.show { page.setup.checkedFolders }
        #expect(page.says("No cloud folder found yet."))
        #expect(page.says("iCloud Drive") && page.says("Google Drive") && page.says("OneDrive"))
        #expect(page.button("Check again") != nil)
        #expect(page.button("Skip for now") != nil)
        #expect(page.button("Back up here") == nil)
        try await page.capture("mac-5-no-folder")

        helper.folders = #"[{"name":"iCloud Drive","path":"/fake/icloud","free":"120 GB"}]"#
        await page.setup.readFolders()
        await page.settle { page.says("Found on this Mac") }
        #expect(page.count("Skip for now") == 1)
        #expect(page.button("Back up here")?.isAccessibilityEnabled?() == false)
        _ = page.button("Back up here")?.accessibilityPerformPress?()
        await page.settle { false }
        #expect(helper.backupStarts == 0 && page.setup.folder == nil)
        try await page.capture("mac-5-folder-found")

        _ = page.cardElement("iCloud Drive")?.accessibilityPerformPress?()
        await page.settle { page.setup.folder != nil }
        #expect(page.button("Back up here")?.isAccessibilityEnabled?() == true)
        try await page.capture("mac-5-folder-picked")
        _ = page.button("Back up here")?.accessibilityPerformPress?()
        await page.settle { helper.backupStarts == 1 }
        #expect(helper.backupStarts == 1)
    }

    @Test("rendered-google-waiting-offers-cancel-and-a-signed-out-google-offers-reconnect")
    internal func googleCancelAndReconnect() async throws {
        func google(_ state: String) throws -> Integration {
            try RenderedSetupHarness.makeIntegration(
                id: "google", name: "Google", state: state, overrides: ["requirements": []])
        }
        let page: Page = try .init(
            info: ["started": true], integrations: [try google("off")], step: .sources,
            run: { args in
                guard args.first == "connect-google" else { return (0, "{}", "") }
                while !Task.isCancelled { try? await Task.sleep(for: .milliseconds(20)) }
                return (143, "", "")
            })
        defer { page.close() }
        page.setup.jump(to: .sources)
        await page.setup.refresh()
        page.setup.toggle(try google("off"))
        page.setup.googleEmail = "sample@example.test"
        await page.show { page.button("Connect Google") != nil }
        #expect(page.button("Cancel") == nil)
        _ = page.button("Connect Google")?.accessibilityPerformPress?()
        await page.settle { page.button("Cancel") != nil }
        try await page.capture("mac-p1-google-waiting")
        _ = page.button("Cancel")?.accessibilityPerformPress?()
        await page.settle { page.says("Sign-in stopped. You can connect Google later.") }
        #expect(page.says("Sign-in stopped. You can connect Google later.") && page.button("Cancel") == nil)

        let out: Page = try .init(
            info: ["started": true], integrations: [try google("waiting_on_user")], step: .sources)
        defer { out.close() }
        out.setup.jump(to: .sources)
        await out.show { out.says("Reconnect Google") }
        #expect(out.says("Sign-in didn’t finish. Try again with this account or choose another."))
        #expect(out.says("Reconnect Google") && out.button("Try again") != nil)
        #expect(out.says("Waiting") && !out.says("In System Settings"))
        try await out.capture("mac-p1-google-reconnect")
    }

    @Test("rendered-backup-shows-an-unsaved-key-until-saved-and-is-not-offered-twice")
    internal func backupAgain() async throws {
        let page: Page = try .init(
            info: ["started": true, "backupKeyUnsaved": true], step: .backup,
            run: { args in args == ["backup", "unsaved-key"] ? (0, "made-up-recovery-key", "") : (0, "{}", "") })
        defer { page.close() }
        page.setup.jump(to: .backup)
        await page.show { page.says("made-up-recovery-key") }
        #expect(page.says("made-up-recovery-key") && page.says("Life shows it until you confirm."))
        try await page.capture("mac-p1-backup-key")
        _ = page.button("I saved it")?.accessibilityPerformPress?()
        await page.settle { page.setup.closingState != nil }
        #expect(!page.says("made-up-recovery-key"))

        for ready in [true, false] {
            let kept: Page = try .init(
                info: ["started": true], step: .backup,
                run: { args in
                    if args == ["settings"] { return (0, #"{"backup":{"repository":"/fake/Life"}}"#, "") }
                    return (0, args == ["backup", "check"] ? #"{"ready":\#(ready)}"# : "{}", "")
                })
            defer { kept.close() }
            await kept.setup.readSettings()
            kept.setup.jump(to: .backup)
            let expectedTitle = ready ? "Backup is set up and verified" : "Backup is configured"
            await kept.show { kept.says(expectedTitle) }
            #expect(kept.says(expectedTitle) && kept.button("Continue") != nil)
            #expect(kept.button("Back up here") == nil && kept.button("Skip for now") == nil)
            #expect(kept.says("Check that the folder is available.") == !ready)
            try await kept.capture(ready ? "mac-p1-backup-again" : "mac-p1-backup-unreachable")
        }
    }

    @Test("rendered-backup-says-an-unsaved-key-cannot-be-read-and-offers-no-continue")
    internal func backupKeyUnread() async throws {
        let page: Page = try .init(
            info: ["started": true, "backupKeyUnsaved": true], step: .backup,
            run: { args in
                if args == ["settings"] { return (0, #"{"backup":{"repository":"/fake/Life"}}"#, "") }
                return args == ["backup", "unsaved-key"] ? (1, "", "made-up failure") : (0, "{}", "")
            })
        defer { page.close() }
        await page.setup.readSettings()
        page.setup.jump(to: .backup)
        await page.setup.refresh()
        await page.show { page.says("Life couldn’t show your recovery key. Trying again…") }
        #expect(page.says("Life couldn’t show your recovery key. Trying again…"))
        #expect(
            !page.says("Backup is set up and verified") && !page.says("Backup is configured")
                && page.button("Continue") == nil)
        #expect(page.button("Back up here") == nil && page.button("Skip for now") == nil)
        try await page.capture("mac-backup-key-unread")
    }

    private static func ai(_ state: String, why: String? = nil) throws -> Integration {
        var overrides: [String: Any] = ["group": "ai"]
        overrides["why"] = why
        return try RenderedSetupHarness.makeIntegration(id: "ai", name: "Claude", state: state, overrides: overrides)
    }
}

/// What the made-up helper answers, changed while a page is up.
@MainActor
internal final class FakeHelper {
    var refuses: Bool = false
    var folders: String = "[]"
    var backupStarts: Int = 0
    var integrations: [Integration] = []
}

/// The gateway's web address, as `status` says it (nothing while it can't be read), and the names asked for.
@MainActor
private final class FakeGateway: WebAddressGateway {
    var status: String?
    var picked: [String?] = []

    func webAddress() async -> WebAddressStatus? {
        guard let status else { return nil }
        return try? JSONDecoder().decode(WebAddressStatus.self, from: Data(status.utf8))
    }
    func checkWebAddress(_: String) async -> WebAddressCheck? { nil }
    func pickWebAddress(_ name: String?, _ line: @escaping @MainActor (WebAddressPickLine) -> Void) async {
        picked.append(name)
        line(.waiting)
    }
}

/// One setup page in a real window, read through accessibility.
@MainActor
internal final class Page {
    let setup: Setup
    let supervisor: Supervisor
    let window: NSWindow
    let helper: FakeHelper = .init()
    private let hosting: NSHostingView<SetupView>
    private let suite: String = "test.rendered.blockers.\(UUID().uuidString)"

    init(
        info: [String: Any], integrations: [Integration] = [], step: SetupStep?,
        progress: SetupProgress = SetupProgress { _ in (0, "", "") },
        stream: @escaping @MainActor ([String], @escaping @MainActor (String) -> Void) async -> Int32 = { _, _ in 0 },
        sleep: @escaping @MainActor (Duration) async throws -> Void = {
            try await Task.sleep(for: max($0, .seconds(60)))
        },
        gateway: (@MainActor () -> (any WebAddressGateway)?)? = nil,
        unlockDaemon: UnlockDaemonStatus = .notFound,
        unlockAccess: PermissionState = .off,
        run: @escaping @MainActor ([String]) async -> SetupHost.Ran = { _ in (0, "{}", "") }
    ) throws {
        _ = RenderedSetupHarness.launchAppOnce
        let made: Info = try RenderedSetupHarness.makeInfo(
            started: info["started"] as? Bool == true, paired: false, merging: info)
        let helper: FakeHelper = helper
        helper.integrations = integrations
        supervisor = RenderedSetupHarness.makeSupervisor(info: made, integrations: helper.integrations)
        let defaults: UserDefaults = try #require(UserDefaults(suiteName: suite))
        let host: SetupHost = RenderedSetupHarness.makeHost(
            defaults: defaults, progress: progress,
            sleep: sleep, stream: stream, unlockDaemonStatus: { unlockDaemon }, unlockAccess: unlockAccess
        ) { args, _ in await run(args) }
        setup = Setup(supervisor: supervisor, step: step, host: host, gateway: gateway)
        hosting = NSHostingView(rootView: SetupView(setup: setup))
        window = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: Brand.Size.setupWidth, height: Brand.Size.setupHeight),
            styleMask: [.titled, .closable], backing: .buffered, defer: false)
    }

    func show(until ready: () -> Bool) async {
        await setup.refresh()
        window.contentView = hosting
        window.orderBack(nil)
        await settle(until: ready)
    }

    /// Longer than the page's last part takes to rise in (`Part`: 0.35 s, each starting 0.05 s after the one before).
    private static let riseTime: Duration = .milliseconds(900)

    /// Waits for `ready`, then for the page's parts to finish rising in.
    func settle(until ready: () -> Bool) async {
        for _ in 0..<25 {
            await RenderedSetupHarness.pump(hosting)
            if ready() { break }
        }
        // One wait: on GitHub's busy Macs each of a pump's short ones lasts about five times its length.
        try? await Task.sleep(for: Self.riseTime)
        await RenderedSetupHarness.pump(hosting)
    }

    func close() {
        setup.pause()
        supervisor.stop()
        window.orderOut(nil)
        UserDefaults(suiteName: suite)?.removePersistentDomain(forName: suite)
    }

    func button(_ title: String) -> AnyObject? { RenderedSetupHarness.findButton(named: title, in: hosting) }
    var setupSharing: Bool? {
        let control = RenderedSetupHarness.accessibilityTree(of: hosting).first { $0.accessibilityRole?() == .checkBox }
        let value: Any? = control?.accessibilityValue?()
        return (value as? NSNumber)?.boolValue
    }

    func buttonCount(_ title: String) -> Int {
        RenderedSetupHarness.accessibilityTree(of: hosting).filter { element in
            element.accessibilityRole?() == .button
                && (element.accessibilityLabel?() == title || element.accessibilityTitle?() == title)
        }.count
    }
    func count(_ words: String) -> Int {
        RenderedSetupHarness.accessibilityTree(of: hosting).filter { element in
            // Other elements' values can be numbers, which bridging to text crashes on.
            let value: String? = element.accessibilityRole?() == .staticText ? element.accessibilityValue?() : nil
            return [value, element.accessibilityLabel?(), element.accessibilityTitle?()]
                .contains { $0?.contains(words) == true }
        }.count
    }
    func says(_ words: String) -> Bool { count(words) > 0 }

    /// The option card whose words start with `name`.
    func cardElement(_ name: String) -> AnyObject? {
        RenderedSetupHarness.accessibilityTree(of: hosting).first {
            $0.accessibilityRole?() == .button && Self.words($0).hasPrefix(name)
        }
    }
    func card(_ name: String) -> String? { cardElement(name).map(Self.words) }
    private static func words(_ element: AnyObject) -> String {
        [element.accessibilityLabel?(), element.accessibilityTitle?()].compactMap { $0 }.joined()
    }

    // AppKit’s bitmap cache keeps a switch’s initial thumb position after its accessibility value changes.
    func captureSwitch(_ name: String) async throws {
        guard ProcessInfo.processInfo.environment["LIFE_CAPTURE_SETUP_DIR"] != nil else { return }
        let fresh = NSHostingView(rootView: SetupView(setup: setup))
        window.contentView = fresh
        defer { window.contentView = hosting }
        try await capture(name, view: fresh)
    }

    /// Writes the page in light and dark when `LIFE_CAPTURE_SETUP_DIR` names a folder outside the repo.
    func capture(_ name: String, view: NSView? = nil) async throws {
        guard let dir = ProcessInfo.processInfo.environment["LIFE_CAPTURE_SETUP_DIR"] else { return }
        for (look, appearance) in [("light", NSAppearance.Name.aqua), ("dark", .darkAqua)] {
            window.appearance = NSAppearance(named: appearance)
            await settle { true }
            if let view { await RenderedSetupHarness.pump(view) }
            try RenderedSetupHarness.savePNG(
                of: view ?? hosting, to: URL(filePath: dir).appending(path: "\(name)-\(look).png"))
        }
        window.appearance = nil
    }
}
