import AppKit
import LifeAppCore
import LifeAppWire
import LifeWire
import os
import SwiftUI
import Testing
import Wire
@testable import LifeApp

@MainActor
@Suite(.serialized)
internal struct SetupRenderedUITests {
    @Test("rendered-sources-skip-and-disabled-connect")
    internal func renderedSourcesStepInvokesRealButtonsAndBlocksDoubleSubmit() async throws {
        _ = RenderedSetupHarness.launchAppOnce
        let suiteName: String = "test.rendered.sources.\(UUID().uuidString)"
        let defaults: UserDefaults = try #require(UserDefaults(suiteName: suiteName))
        defer { defaults.removePersistentDomain(forName: suiteName) }

        let info: Info = try RenderedSetupHarness.makeInfo(started: true, paired: false)
        let notes: Integration = try RenderedSetupHarness.makeIntegration(
            id: "source:notes", name: "Apple Notes", state: "off", overrides: [:])
        let supervisor: Supervisor = RenderedSetupHarness.makeSupervisor(info: info, integrations: [notes])
        defer { supervisor.stop() }
        let (gate, release): (AsyncStream<Void>, AsyncStream<Void>.Continuation) = AsyncStream<Void>.makeStream()
        defer { release.finish() }
        var setCalls: Int = 0
        let host: SetupHost = RenderedSetupHarness.makeHost(defaults: defaults) { args, _ in
            if args == ["settings"] { return (0, #"{"sources":[]}"#, "") }
            if args.starts(with: ["settings", "set"]) {
                setCalls += 1
                for await _ in gate { break }
                return (0, "{}", "")
            }
            return (0, "{}", "")
        }
        let setup: Setup = .init(
            supervisor: supervisor, host: host, gateway: { RenderedAddressGateway { true } }, pageID: "sources")
        defer { setup.pause() }
        await setup.refresh()
        setup.toggle(notes)
        #expect(setup.sourcesAnswer == "Connect 1")

        let hosting: NSHostingView<SetupView> = .init(rootView: SetupView(setup: setup))
        let window: NSWindow = .init(
            contentRect: NSRect(x: 0, y: 0, width: Brand.Size.setupWidth, height: Brand.Size.setupHeight),
            styleMask: [.titled, .closable], backing: .buffered, defer: false)
        defer { window.orderOut(nil) }
        window.contentView = hosting
        window.orderBack(nil)
        await RenderedSetupHarness.pump(hosting)

        let visible: String = RenderedSetupHarness.allVisibleText(in: hosting).joined(separator: "\n")
        #expect(visible.contains("Full Disk Access"))
        let connectButton: AnyObject = try #require(
            RenderedSetupHarness.findButton(named: "Connect 1", in: hosting))
        let skipButton: AnyObject = try #require(
            RenderedSetupHarness.findButton(named: "Skip for now", in: hosting))
        #expect(connectButton.isAccessibilityEnabled?() == true)
        #expect(skipButton.isAccessibilityEnabled?() == true)

        #expect(connectButton.accessibilityPerformPress?() == true)
        await RenderedSetupHarness.pump(hosting)
        let busyVisible: String = RenderedSetupHarness.allVisibleText(in: hosting).joined(separator: "\n")
        #expect(busyVisible.contains("Saving your choices"))
        let busyConnect: AnyObject = try #require(
            RenderedSetupHarness.findButton(named: "Connect 1", in: hosting))
        #expect(busyConnect.isAccessibilityEnabled?() == false)
        #expect(setCalls == 1)

        release.finish()
        await FakeOverview.eventually("the choices are saved") { setup.sourceProgress == nil }
        await RenderedSetupHarness.pump(hosting)
        let continueButton: AnyObject = try #require(
            RenderedSetupHarness.findButton(named: "Continue", in: hosting))
        #expect(continueButton.isAccessibilityEnabled?() == true)
        #expect(continueButton.accessibilityPerformPress?() == true)
        await RenderedSetupHarness.pump(hosting)
        #expect(setup.step == .messaging)
    }

    @Test("rendered-backup-loading-empty-refresh")
    internal func renderedBackupStepShowsLoadingThenEmptyHintAndClickableRefresh() async throws {
        _ = RenderedSetupHarness.launchAppOnce
        let suiteName: String = "test.rendered.backup.\(UUID().uuidString)"
        let defaults: UserDefaults = try #require(UserDefaults(suiteName: suiteName))
        defer { defaults.removePersistentDomain(forName: suiteName) }

        let info: Info = try RenderedSetupHarness.makeInfo(started: true, paired: false)
        let supervisor: Supervisor = RenderedSetupHarness.makeSupervisor(info: info, integrations: [])
        defer { supervisor.stop() }
        var folderCalls: Int = 0
        let host: SetupHost = RenderedSetupHarness.makeHost(defaults: defaults) { args, _ in
            if args == ["backup", "folders"] {
                folderCalls += 1
                if folderCalls == 1 { return (0, "[]", "") }
                return (0, #"[{"name":"iCloud Drive","path":"/fake/icloud"}]"#, "")
            }
            return (0, "{}", "")
        }
        let setup: Setup = .init(
            supervisor: supervisor, host: host, gateway: { RenderedAddressGateway { true } }, pageID: "backup")
        defer { setup.pause() }
        await setup.refresh()

        let hosting: NSHostingView<SetupView> = .init(rootView: SetupView(setup: setup))
        let window: NSWindow = .init(
            contentRect: NSRect(x: 0, y: 0, width: Brand.Size.setupWidth, height: Brand.Size.setupHeight),
            styleMask: [.titled, .closable], backing: .buffered, defer: false)
        defer { window.orderOut(nil) }
        window.contentView = hosting
        window.orderBack(nil)
        await RenderedSetupHarness.pump(hosting)

        let emptyText: String = RenderedSetupHarness.allVisibleText(in: hosting).joined(separator: "\n")
        #expect(emptyText.contains("iCloud Drive"))
        let checkAgain: AnyObject = try #require(
            RenderedSetupHarness.findButton(named: "Check again", in: hosting))
        #expect(checkAgain.accessibilityPerformPress?() == true)
        await RenderedSetupHarness.pump(hosting)
        let afterRefresh: String = RenderedSetupHarness.allVisibleText(in: hosting).joined(separator: "\n")
        #expect(afterRefresh.contains("iCloud Drive"))
        #expect(setup.folders.first?.name == "iCloud Drive" && setup.folder == nil)
    }

    @Test("rendered-window-focus-and-fda-relaunch-persistence")
    internal func setupWindowFocusesWhileOpenAndPersistsFdaResumeStep() async throws {
        _ = RenderedSetupHarness.launchAppOnce
        SetupWindow.resetForTesting()
        defer { SetupWindow.resetForTesting() }

        let suiteName: String = "test.rendered.window.\(UUID().uuidString)"
        let defaults: UserDefaults = try #require(UserDefaults(suiteName: suiteName))
        defer { defaults.removePersistentDomain(forName: suiteName) }

        var activationCount: Int = 0
        SetupWindow.activate = { activationCount += 1 }

        let info: Info = try RenderedSetupHarness.makeInfo(started: true, paired: false)
        let supervisor: Supervisor = RenderedSetupHarness.makeSupervisor(info: info, integrations: [])
        defer { supervisor.stop() }
        let host: SetupHost = RenderedSetupHarness.makeHost(defaults: defaults) { _, _ in (0, "{}", "") }

        SetupWindow.show(
            supervisor: supervisor, step: "sources", host: host, gateway: { RenderedAddressGateway { true } })
        #expect(activationCount == 1)
        #expect(SetupWindow.focus() && activationCount == 2)
        SetupWindow.close()
        // Closed, a Dock click or a browser coming back finds nothing to restore.
        #expect(!SetupWindow.focus() && SetupWindow.open == nil && activationCount == 2)

        let firstSetup: Setup = .init(
            supervisor: supervisor, host: host, gateway: { RenderedAddressGateway { true } }, pageID: "sources")
        await firstSetup.refresh()
        firstSetup.openFullDiskAccess()
        #expect(firstSetup.step == .permissions)
        #expect(firstSetup.expandedPermission == .fullDiskAccess)
        firstSetup.pause()
    }

    @Test("rendered-ai-init-failure-hides-stack-trace-and-codex-controls")
    internal func renderedAIStepShowsConciseErrorAndNoPrematureCodexControls() async throws {
        _ = RenderedSetupHarness.launchAppOnce
        let suiteName: String = "test.rendered.ai.\(UUID().uuidString)"
        let defaults: UserDefaults = try #require(UserDefaults(suiteName: suiteName))
        defer { defaults.removePersistentDomain(forName: suiteName) }

        let info: Info = try RenderedSetupHarness.makeInfo(started: false, paired: false)
        let supervisor: Supervisor = RenderedSetupHarness.makeSupervisor(info: info, integrations: [])
        defer { supervisor.stop() }
        let rawTrace: String =
            "error: gpg failed to sign the data\nfatal: failed to write commit object\nat init.ts:170"
        let host: SetupHost = RenderedSetupHarness.makeHost(defaults: defaults) { args, _ in
            if args.first == "init" { return (1, "", rawTrace) }
            return (0, "{}", "")
        }
        let setup: Setup = .init(
            supervisor: supervisor, step: .ai, host: host, gateway: { RenderedAddressGateway { true } })
        defer { setup.pause() }
        await setup.refresh()
        setup.name = "Ada Example"
        setup.confirmYou()

        let hosting: NSHostingView<SetupView> = .init(rootView: SetupView(setup: setup))
        let window: NSWindow = .init(
            contentRect: NSRect(x: 0, y: 0, width: Brand.Size.setupWidth, height: Brand.Size.setupHeight),
            styleMask: [.titled, .closable], backing: .buffered, defer: false)
        defer { window.orderOut(nil) }
        window.contentView = hosting
        window.orderBack(nil)
        await RenderedSetupHarness.pump(hosting)

        await setup.pick(.codexCLI)
        await RenderedSetupHarness.pump(hosting)

        let visible: String = RenderedSetupHarness.allVisibleText(in: hosting).joined(separator: "\n")
        #expect(visible.contains("local folder"))
        #expect(!visible.contains("gpg failed to sign"))
        #expect(!visible.contains("init.ts:170"))
        #expect(RenderedSetupHarness.findButton(named: "Update Codex", in: hosting) == nil)
        #expect(RenderedSetupHarness.findButton(named: "Remove Codex", in: hosting) == nil)
    }

    @Test("rendered-skip-with-google-ticked-and-whatsapp-link")
    internal func renderedSkipWithGoogleTickedAdvancesAndWhatsAppOffersOneLink() async throws {
        _ = RenderedSetupHarness.launchAppOnce
        let suiteName: String = "test.rendered.messaging.\(UUID().uuidString)"
        let defaults: UserDefaults = try #require(UserDefaults(suiteName: suiteName))
        defer { defaults.removePersistentDomain(forName: suiteName) }

        let info: Info = try RenderedSetupHarness.makeInfo(started: true, paired: false)
        let google: Integration = try RenderedSetupHarness.makeIntegration(
            id: "google", name: "Google", state: "off", overrides: [:])
        let whatsapp: Integration = try RenderedSetupHarness.makeIntegration(
            id: "network:whatsapp", name: "WhatsApp", state: "off",
            overrides: [
                "group": "messaging",
                "sourceName": "whatsapp",
                "requirements": [["with": "network", "kind": "sign_in", "done": false]],
            ])
        let supervisor: Supervisor = RenderedSetupHarness.makeSupervisor(info: info, integrations: [google, whatsapp])
        defer { supervisor.stop() }
        var ranCommands: [[String]] = []
        let host: SetupHost = RenderedSetupHarness.makeHost(defaults: defaults) { args, _ in
            ranCommands.append(args)
            if args == ["settings"] { return (0, #"{"sources":[]}"#, "") }
            return (0, "{}", "")
        }
        let setup: Setup = .init(
            supervisor: supervisor, host: host, gateway: { RenderedAddressGateway { true } }, pageID: "sources")
        defer { setup.pause() }
        await setup.refresh()
        setup.toggle(google)

        let hosting: NSHostingView<SetupView> = .init(rootView: SetupView(setup: setup))
        let window: NSWindow = .init(
            contentRect: NSRect(x: 0, y: 0, width: Brand.Size.setupWidth, height: Brand.Size.setupHeight),
            styleMask: [.titled, .closable], backing: .buffered, defer: false)
        defer { window.orderOut(nil) }
        window.contentView = hosting
        window.orderBack(nil)
        await RenderedSetupHarness.pump(hosting)

        let skipButton: AnyObject = try #require(
            RenderedSetupHarness.findButton(named: "Skip for now", in: hosting))
        #expect(skipButton.accessibilityPerformPress?() == true)
        await RenderedSetupHarness.pump(hosting)
        #expect(setup.step == .messaging)
        #expect(!ranCommands.contains { $0.first == "connect-google" })

        let connectButton: AnyObject = try #require(
            RenderedSetupHarness.findButton(named: "Connect", in: hosting))
        #expect(connectButton.accessibilityPerformPress?() == true)
        await RenderedSetupHarness.pump(hosting)
        let expandedText: String = RenderedSetupHarness.allVisibleText(in: hosting).joined(separator: "\n")
        #expect(expandedText.contains("QR code or phone number"))
        #expect(expandedText.contains("Chats come to this Mac. What Life reads goes to your chosen AI."))
        #expect(RenderedSetupHarness.findButton(named: "Close", in: hosting) != nil)
        #expect(RenderedSetupHarness.findButton(named: "Continue", in: hosting) != nil)
        #expect(!ranCommands.contains { $0.starts(with: ["settings", "set"]) })
    }

    @Test("rendered-whatsapp-history-with-saved-range", arguments: [true, false])
    internal func renderedWhatsAppHistoryOpensWithoutChangingRange(saved: Bool) async throws {
        _ = RenderedSetupHarness.launchAppOnce
        let suiteName = "test.rendered.history.\(UUID().uuidString)"
        let defaults = try #require(UserDefaults(suiteName: suiteName))
        defer { defaults.removePersistentDomain(forName: suiteName) }
        let info = try RenderedSetupHarness.makeInfo(started: true, paired: true)
        let whatsapp = try RenderedSetupHarness.makeIntegration(
            id: "network:whatsapp", name: "WhatsApp", state: saved ? "broken" : "working",
            overrides: ["group": "messaging", "sourceName": "whatsapp", "bridgeLinked": true, "requirements": []])
        var range: [String: Any] = ["choices": []]
        if saved { range["picked"] = "2026-01-01" }
        let ai = try RenderedSetupHarness.makeIntegration(
            id: "ai", name: "AI", state: "working", overrides: ["howFarBack": range])
        let supervisor = RenderedSetupHarness.makeSupervisor(info: info, integrations: [ai, whatsapp])
        defer { supervisor.stop() }
        var commands: [[String]] = []
        let host = RenderedSetupHarness.makeHost(defaults: defaults) { args, _ in
            commands.append(args)
            if args == ["archive", "whatsapp-history", "status"] {
                return (0, #"{"phase":"ready","added":0}"#, "")
            }
            return (0, "{}", "")
        }
        let setup = Setup(supervisor: supervisor, host: host, gateway: { RenderedAddressGateway { true } })
        defer { setup.pause() }
        await setup.refresh()
        #expect(Setup.canImportWhatsApp(supervisor.integrations))
        if saved {
            setup.openPage(SetupStep.messaging.rawValue)
            #expect(setup.step == .messaging)
            #expect(setup.showsWhatsAppHistoryInMessaging)
        } else {
            // Unpicked range reaches Far inline through the deferred source-connection flow.
            setup.openPage(SetupStep.sources.rawValue)
            setup.advance()
            #expect(setup.step == .messaging)
            setup.advance()
            #expect(setup.step == .far)
        }
        let hosting = NSHostingView(rootView: SetupView(setup: setup))
        let window = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: Brand.Size.setupWidth, height: Brand.Size.setupHeight),
            styleMask: [.titled, .closable], backing: .buffered, defer: false)
        defer { window.orderOut(nil) }
        window.contentView = hosting
        window.orderBack(nil)
        await RenderedSetupHarness.pump(hosting)
        #expect(RenderedSetupHarness.findButton(named: "Import older chats", in: hosting) != nil)
        #expect(commands.filter { $0.first == "archive" } == [["archive", "whatsapp-history", "status"]])
        #expect(!commands.contains { $0.starts(with: ["settings", "set"]) })
    }

    @Test("rendered-pair-check-again-confirms-phone")
    internal func renderedPairStepCheckAgainConfirmsPairing() async throws {
        _ = RenderedSetupHarness.launchAppOnce
        let suiteName: String = "test.rendered.pair.\(UUID().uuidString)"
        let defaults: UserDefaults = try #require(UserDefaults(suiteName: suiteName))
        defer { defaults.removePersistentDomain(forName: suiteName) }

        let isPaired: OSAllocatedUnfairLock<Bool> = .init(initialState: false)
        let unpairedInfo: Info = try RenderedSetupHarness.makeInfo(started: true, paired: false)
        let pairedInfo: Info = try RenderedSetupHarness.makeInfo(started: true, paired: true)
        let supervisor: Supervisor = .init(
            readInfo: { .success(isPaired.withLock { $0 } ? pairedInfo : unpairedInfo) },
            process: { _ in Process() },
            refreshVoice: { 0 },
            readIntegrations: { _ in .success([]) },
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
        let host: SetupHost = RenderedSetupHarness.makeHost(defaults: defaults) { args, _ in
            if args == ["pair", "--link"] { return (0, "life://pair?code=ABC123", "") }
            return (0, "{}", "")
        }
        let setup: Setup = .init(
            supervisor: supervisor, host: host, gateway: { RenderedAddressGateway { true } }, pageID: "pair")
        defer { setup.pause() }
        await setup.refresh()

        let hosting: NSHostingView<SetupView> = .init(rootView: SetupView(setup: setup))
        let window: NSWindow = .init(
            contentRect: NSRect(x: 0, y: 0, width: Brand.Size.setupWidth, height: Brand.Size.setupHeight),
            styleMask: [.titled, .closable], backing: .buffered, defer: false)
        defer { window.orderOut(nil) }
        window.contentView = hosting
        window.orderBack(nil)
        await RenderedSetupHarness.pump(hosting)

        let waitingText: String = RenderedSetupHarness.allVisibleText(in: hosting).joined(separator: "\n")
        #expect(waitingText.contains("Scan this code with Life on your phone."))
        #expect(waitingText.contains("Waiting for your phone"))
        #expect(waitingText.contains("Need the phone app?"))
        #expect(!waitingText.contains("Need the iPhone app?"))
        #expect(RenderedSetupHarness.findButton(named: "Pair later", in: hosting) != nil)
        let checkAgain: AnyObject = try #require(
            RenderedSetupHarness.findButton(named: "Check again", in: hosting))
        #expect(checkAgain.accessibilityPerformPress?() == true)
        await RenderedSetupHarness.pump(hosting)
        #expect(!setup.pairing.isPaired)
        #expect(setup.pairing.checkNote?.contains("hasn’t confirmed pairing") == true)

        isPaired.withLock { $0 = true }
        let secondCheck: AnyObject = try #require(
            RenderedSetupHarness.findButton(named: "Check again", in: hosting))
        #expect(secondCheck.accessibilityPerformPress?() == true)
        await RenderedSetupHarness.pump(hosting)
        // Setup asks whether his voice is needed before it ends, which outlasts one pump on a busy machine.
        for _ in 0..<50 where setup.closingState == nil { await RenderedSetupHarness.pump(hosting) }
        #expect(setup.pairing.isPaired)
        // Setup ends here: the last page is the overview's, `overview-setup-end`.
        #expect(setup.closingState == .connected)
        #expect(setup.pairing.checkNote == nil)
    }

    @Test("rendered-address-settings-only-finishes-with-done-across-waiting-later-and-ready")
    internal func renderedAddressStepFinishesWithDoneAcrossPhases() async throws {
        _ = RenderedSetupHarness.launchAppOnce
        for phase in [
            WebAddressPicker.Phase.waiting,
            WebAddressPicker.Phase.later,
            WebAddressPicker.Phase.ready(address: "https://sam.hostedbyme.app"),
        ] {
            let suiteName: String = "test.rendered.address.\(UUID().uuidString)"
            let defaults: UserDefaults = try #require(UserDefaults(suiteName: suiteName))
            defer { defaults.removePersistentDomain(forName: suiteName) }

            let info: Info = try RenderedSetupHarness.makeInfo(
                started: true, paired: true, merging: ["showExportRecordings": true])
            let supervisor: Supervisor = RenderedSetupHarness.makeSupervisor(info: info, integrations: [])
            defer { supervisor.stop() }
            let closed: OSAllocatedUnfairLock<Bool> = .init(initialState: false)
            let host: SetupHost = SetupHost(
                progress: SetupProgress { _ in (0, "", "") },
                run: { _, _ in (0, "{}", "") },
                stream: { _, _ in 0 },
                computer: { .failure(.unreachable) },
                languageMode: { _, _ in .failure(.unreachable) },
                icloudAccounts: { "" },
                open: { _ in },
                activate: {},
                closeWindow: { closed.withLock { $0 = true } },
                signIn: { _, _, _, _ in },
                qrImage: { QR.image($0) },
                defaults: defaults,
                sleep: { try await Task.sleep(for: $0) }
            )
            // Opening the page reads the gateway again. A ready address needs a current certificate.
            let gateway: RenderedAddressGateway
            if case .ready(let address) = phase {
                gateway = .init(status: #"{"address":"\#(address)","expires":"2099-03-01T00:00:00Z"}"#) { true }
            } else {
                gateway = .init { true }
            }
            let setup: Setup = .init(
                supervisor: supervisor, host: host, gateway: { gateway }, pageID: "address")
            defer { setup.pause() }
            await setup.refresh()
            if case .ready = phase {
                await setup.address.read()
            } else {
                setup.address.phase = phase
            }

            let hosting: NSHostingView<SetupView> = .init(rootView: SetupView(setup: setup))
            let window: NSWindow = .init(
                contentRect: NSRect(x: 0, y: 0, width: Brand.Size.setupWidth, height: Brand.Size.setupHeight),
                styleMask: [.titled, .closable], backing: .buffered, defer: false)
            defer { window.orderOut(nil) }
            window.contentView = hosting
            window.orderBack(nil)
            await RenderedSetupHarness.pump(hosting)

            #expect(setup.address.phase == phase)
            let doneButton: AnyObject = try #require(
                RenderedSetupHarness.findButton(named: "Done", in: hosting))
            #expect(RenderedSetupHarness.findButton(named: "Continue", in: hosting) == nil)
            #expect(doneButton.accessibilityPerformPress?() == true)
            await RenderedSetupHarness.pump(hosting)
            #expect(closed.withLock { $0 })
        }
    }

    @Test("rendered-menubar-fda-finder-help-and-embedder-progress")
    internal func renderedMenuBarShowsFDAHelpAndEmbedderDownloadProgress() async throws {
        _ = RenderedSetupHarness.launchAppOnce
        let info: Info = try RenderedSetupHarness.makeInfo(
            started: true, paired: true, merging: ["showExportRecordings": true])
        let notesFDA: Integration = try RenderedSetupHarness.makeIntegration(
            id: "source:notes", name: "Apple Notes", state: "waiting_on_user",
            overrides: [
                "why": "Life needs Full Disk Access in System Settings.",
                "requirements": [["check": "full_disk_access", "kind": "permission", "done": false]],
            ])
        let pausedCalls: OSAllocatedUnfairLock<Int> = .init(initialState: 0)
        let embedderState: OSAllocatedUnfairLock<EmbedderModelStatus> = .init(
            initialState: EmbedderModelStatus(
                state: .downloading, downloadedBytes: 140_000_000, totalBytes: 333_590_944)
        )
        let supervisor: Supervisor = Supervisor(
            readInfo: { .success(info) },
            process: { _ in Process() },
            refreshVoice: { 0 },
            readIntegrations: { _ in .success([notesFDA]) },
            readEmbedderModel: { _ in .success(embedderState.withLock { $0 }) },
            setSemanticModelAction: { _, enabled in
                let next = EmbedderModelStatus(
                    state: enabled ? .pending : .disabled,
                    downloadedBytes: 0,
                    totalBytes: 333_590_944
                )
                if !enabled { pausedCalls.withLock { $0 += 1 } }
                embedderState.withLock { $0 = next }
                return .success(next)
            },
            readHandoffs: { _, _, waitMs in
                if waitMs > 0 { try? await Task.sleep(for: .milliseconds(waitMs)) }
                return .success(ComputerHandoffsReply(handoffs: [], version: "0"))
            },
            handoffDelay: { _ in },
            runProcess: { _ in }
        )
        defer { supervisor.stop() }
        await supervisor.refresh()

        var opened: Int = 0
        let hosting: NSHostingView<MenuBar> = .init(rootView: MenuBar.made(supervisor) { opened += 1 })
        let window: NSWindow = .init(
            contentRect: NSRect(x: 0, y: 0, width: Brand.Size.menuWidth, height: 420),
            styleMask: [.titled, .closable], backing: .buffered, defer: false)
        defer { window.orderOut(nil) }
        window.contentView = hosting
        window.orderBack(nil)
        for _ in 0..<10 {
            await RenderedSetupHarness.pump(hosting)
        }

        let visible: String = RenderedSetupHarness.allVisibleText(in: hosting).joined(separator: "\n")
        #expect(visible.contains("Downloading semantic search"))
        // Pendant and WhatsApp offer their imports on the map; exporting stays here.
        #expect(!visible.contains("Imports"))
        #expect(visible.contains("Voice"))
        let openLife: AnyObject = try #require(RenderedSetupHarness.findButton(named: "Open Life", in: hosting))
        #expect(openLife.accessibilityPerformPress?() == true)
        #expect(opened == 1)
        #expect(RenderedSetupHarness.findButton(named: "Open Full Disk Access", in: hosting) != nil)
        #expect(RenderedSetupHarness.findButton(named: "Show Life in Finder", in: hosting) != nil)

        let pauseButton: AnyObject = try #require(
            RenderedSetupHarness.findButton(named: "Pause", in: hosting))
        #expect(pauseButton.accessibilityPerformPress?() == true)
        for _ in 0..<10 {
            await RenderedSetupHarness.pump(hosting)
            if pausedCalls.withLock({ $0 }) > 0 { break }
        }
        #expect(pausedCalls.withLock { $0 } == 1)
    }

    @Test("rendered-menubar-gates-pendant-and-voice-rows")
    internal func renderedMenuBarGatesPendantAndVoiceRows() async throws {
        _ = RenderedSetupHarness.launchAppOnce

        // Paired phone with unpaired pendant (state: connecting, done: false): Pendant, working Voice, Voice export menu, and Teach Voice stay hidden.
        let hiddenInfo: Info = try RenderedSetupHarness.makeInfo(
            started: true, paired: true,
            merging: ["showTeachVoice": false, "showExportRecordings": false])
        let pendantUnpaired: Integration = try RenderedSetupHarness.makeIntegration(
            id: "pendant", name: "Pendant", state: "connecting",
            overrides: [
                "group": "voice",
                "requirements": [["kind": "device", "what": "pendant", "done": false]],
            ])
        let pendantWorking: Integration = try RenderedSetupHarness.makeIntegration(
            id: "pendant", name: "Pendant", state: "working",
            overrides: [
                "group": "voice",
                "requirements": [["kind": "device", "what": "pendant", "done": true]],
            ])
        let voiceWorking: Integration = try RenderedSetupHarness.makeIntegration(
            id: "voice", name: "Voice", state: "working", overrides: ["group": "voice"])
        let hiddenSupervisor: Supervisor = RenderedSetupHarness.makeSupervisor(
            info: hiddenInfo, integrations: [pendantUnpaired, voiceWorking])
        defer { hiddenSupervisor.stop() }
        await hiddenSupervisor.refresh()

        let hiddenHost: NSHostingView<MenuBar> = .init(rootView: MenuBar.made(hiddenSupervisor))
        let hiddenWindow: NSWindow = .init(
            contentRect: NSRect(x: 0, y: 0, width: Brand.Size.menuWidth, height: 420),
            styleMask: [.titled, .closable], backing: .buffered, defer: false)
        defer { hiddenWindow.orderOut(nil) }
        hiddenWindow.contentView = hiddenHost
        hiddenWindow.orderBack(nil)
        for _ in 0..<10 { await RenderedSetupHarness.pump(hiddenHost) }
        let hiddenText: String = RenderedSetupHarness.allVisibleText(in: hiddenHost).joined(separator: "\n")
        #expect(!hiddenText.contains("Pendant"))
        #expect(!hiddenText.contains("Voice service stopped"))
        #expect(!hiddenText.contains("Teach Life your voice…"))
        #expect(!hiddenText.contains("Voice"))

        // With paired pendant, broken voice service, and flags enabled: all expected rows appear.
        let shownInfo: Info = try RenderedSetupHarness.makeInfo(
            started: true, paired: true,
            merging: ["showTeachVoice": true, "showExportRecordings": true])
        let voiceBroken: Integration = try RenderedSetupHarness.makeIntegration(
            id: "voice", name: "Voice", state: "broken",
            overrides: ["group": "voice", "why": "Speech service isn’t running."])
        let shownSupervisor: Supervisor = RenderedSetupHarness.makeSupervisor(
            info: shownInfo, integrations: [pendantWorking, voiceBroken])
        defer { shownSupervisor.stop() }
        await shownSupervisor.refresh()

        let shownHost: NSHostingView<MenuBar> = .init(rootView: MenuBar.made(shownSupervisor))
        let shownWindow: NSWindow = .init(
            contentRect: NSRect(x: 0, y: 0, width: Brand.Size.menuWidth, height: 420),
            styleMask: [.titled, .closable], backing: .buffered, defer: false)
        defer { shownWindow.orderOut(nil) }
        shownWindow.contentView = shownHost
        shownWindow.orderBack(nil)
        for _ in 0..<10 { await RenderedSetupHarness.pump(shownHost) }
        let shownText: String = RenderedSetupHarness.allVisibleText(in: shownHost).joined(separator: "\n")
        #expect(shownText.contains("Pendant"))
        #expect(shownText.contains("Voice service stopped"))
        #expect(shownText.contains("Speech service isn’t running."))
        #expect(shownText.contains("Teach Life your voice…"))
        #expect(shownText.contains("Voice"))
    }

    @Test("rendered-whatsapp-signin-live-stage-cancel-and-retry")
    internal func renderedNetworkSignInShowsStageCancelsAndRetries() async throws {
        _ = RenderedSetupHarness.launchAppOnce
        let info: Info = try RenderedSetupHarness.makeInfo(started: true, paired: false)
        let supervisor: Supervisor = RenderedSetupHarness.makeSupervisor(info: info, integrations: [])
        defer { supervisor.stop() }

        let cancelled: OSAllocatedUnfairLock<Bool> = .init(initialState: false)
        let attempts: OSAllocatedUnfairLock<Int> = .init(initialState: 0)
        let flow: NetworkSignIn = .init(
            network: "whatsapp",
            words: try #require(info.setup.messaging).signIn,
            isDownloadingServer: true,
            streamingCall: { _, onStage in
                let attempt: Int = attempts.withLock { count in
                    count += 1
                    return count
                }
                if attempt == 1 {
                    onStage("installing_server")
                    do {
                        try await Task.sleep(for: .seconds(30))
                    } catch {
                        cancelled.withLock { $0 = true }
                        throw CancellationError()
                    }
                    return .done
                }
                onStage("starting_login")
                return .done
            }
        )
        defer { flow.stop() }
        flow.start()

        let view: NetworkSignInView = .init(
            title: "WhatsApp",
            flow: flow,
            supervisor: supervisor,
            onWebMode: { _ in
                // layout callback unused in this test
            },
            onClose: {
                // close callback unused in this test
            }
        )
        let hosting: NSHostingView<NetworkSignInView> = .init(rootView: view)
        let window: NSWindow = .init(
            contentRect: NSRect(
                x: 0, y: 0, width: Brand.Size.signInCompactWidth, height: Brand.Size.signInStandard),
            styleMask: [.titled, .closable], backing: .buffered, defer: false)
        defer { window.orderOut(nil) }
        window.contentView = hosting
        window.orderBack(nil)
        for _ in 0..<20 {
            await RenderedSetupHarness.pump(hosting)
            if flow.stageProgress != nil { break }
        }

        let liveText: String = RenderedSetupHarness.allVisibleText(in: hosting).joined(separator: "\n")
        #expect(liveText.contains("Downloading private messaging server"))

        let cancelButton: AnyObject = try #require(
            RenderedSetupHarness.findButton(named: "Cancel", in: hosting))
        #expect(cancelButton.accessibilityPerformPress?() == true)
        for _ in 0..<20 {
            await RenderedSetupHarness.pump(hosting)
            if cancelled.withLock({ $0 }) { break }
        }
        #expect(cancelled.withLock { $0 })
        #expect(flow.phase == .cancelled)
        let cancelledText: String = RenderedSetupHarness.allVisibleText(in: hosting).joined(separator: "\n")
        #expect(cancelledText.contains("Setup cancelled"))

        let tryAgain: AnyObject = try #require(
            RenderedSetupHarness.findButton(named: "Try again", in: hosting))
        #expect(tryAgain.accessibilityPerformPress?() == true)
        for _ in 0..<20 {
            await RenderedSetupHarness.pump(hosting)
            if flow.phase == .done { break }
        }
        #expect(flow.phase == .done)
        let doneText: String = RenderedSetupHarness.allVisibleText(in: hosting).joined(separator: "\n")
        #expect(doneText.contains("WhatsApp connected"))
    }

    @Test("rendered-permissions-step-variant-c-renders-tiles-and-never-auto-advances")
    internal func renderedPermissionsStepVariantCRendersTilesAndNeverAutoAdvances() async throws {
        _ = RenderedSetupHarness.launchAppOnce
        let suiteName: String = "test.rendered.permissions.\(UUID().uuidString)"
        let defaults: UserDefaults = try #require(UserDefaults(suiteName: suiteName))
        defer { defaults.removePersistentDomain(forName: suiteName) }

        let info: Info = try RenderedSetupHarness.makeInfo(started: false, paired: false, fullDiskAccess: false)
        let supervisor: Supervisor = RenderedSetupHarness.makeSupervisor(info: info, integrations: [])
        defer { supervisor.stop() }
        let enabledSettings =
            #"{"sources":["calendar","imessage"],"host":{"screenOnPhone":true}}"#
        let host: SetupHost = RenderedSetupHarness.makeHost(defaults: defaults) { args, _ in
            args == ["settings"] ? (0, enabledSettings, "") : (0, "{}", "")
        }
        let setup: Setup = .init(supervisor: supervisor, host: host, gateway: { RenderedAddressGateway { false } })
        defer { setup.pause() }
        await setup.refresh()
        setup.begin()
        #expect(setup.step == .permissions)

        let hosting: NSHostingView<SetupView> = .init(rootView: SetupView(setup: setup))
        let window: NSWindow = .init(
            contentRect: NSRect(x: 0, y: 0, width: Brand.Size.setupWidth, height: Brand.Size.setupHeight),
            styleMask: [.titled, .closable], backing: .buffered, defer: false)
        defer { window.orderOut(nil) }
        window.contentView = hosting
        window.orderBack(nil)
        await RenderedSetupHarness.pump(hosting)

        let visible: String = RenderedSetupHarness.allVisibleText(in: hosting).joined(separator: "\n")
        #expect(visible.contains("Let’s make you a power user"))
        #expect(visible.contains("Full Disk Access"))
        #expect(visible.contains("Screen Recording"))
        #expect(visible.contains("Login Items"))
        #expect(visible.contains("Quick permissions"))
        #expect(RenderedSetupHarness.findButton(named: "Skip for now", in: hosting) != nil)
    }

    @Test("rendered-identity-after-mac-access")
    internal func renderedIdentityDefersPowerAndLoginItems() async throws {
        _ = RenderedSetupHarness.launchAppOnce
        let suiteName: String = "test.rendered.you.\(UUID().uuidString)"
        let defaults: UserDefaults = try #require(UserDefaults(suiteName: suiteName))
        defer { defaults.removePersistentDomain(forName: suiteName) }

        let info: Info = try RenderedSetupHarness.makeInfo(started: false, paired: false, fullDiskAccess: true)
        let supervisor: Supervisor = RenderedSetupHarness.makeSupervisor(info: info, integrations: [])
        defer { supervisor.stop() }
        var openedLoginItems = 0
        supervisor.onOpenLoginItems = { openedLoginItems += 1 }
        let host: SetupHost = RenderedSetupHarness.makeHost(defaults: defaults) { _, _ in (0, "{}", "") }
        let setup: Setup = .init(supervisor: supervisor, host: host, gateway: { RenderedAddressGateway { false } })
        defer { setup.pause() }
        await setup.refresh()
        setup.begin()
        #expect(setup.step == .permissions)
        setup.completePermissions()
        #expect(setup.step == .ai && setup.needsIdentityConfirmation)
        let hosting: NSHostingView<SetupView> = .init(rootView: SetupView(setup: setup))
        let window: NSWindow = .init(
            contentRect: NSRect(x: 0, y: 0, width: Brand.Size.setupWidth, height: Brand.Size.setupHeight),
            styleMask: [.titled, .closable], backing: .buffered, defer: false)
        defer { window.orderOut(nil) }
        window.contentView = hosting
        window.orderBack(nil)
        await RenderedSetupHarness.pump(hosting)

        let initialText: String = RenderedSetupHarness.allVisibleText(in: hosting).joined(separator: "\n")
        #expect(initialText.contains("Is this you?"))
        #expect(initialText.contains("Email (optional)"))
        #expect(initialText.contains("Add phone number (optional)"))
        #expect(!initialText.contains("Phone (optional)"))
        #expect(initialText.contains("Your email helps Life recognize which messages and mail are yours."))
        #expect(!initialText.contains("Keep this Mac always on"))
        #expect(!initialText.contains("10% battery"))
        #expect(!initialText.contains("Open Login Items"))
        #expect(!initialText.contains("—"))
        if let captureDir = ProcessInfo.processInfo.environment["LIFE_CAPTURE_D3_DIR"] {
            setup.name = "Sam Rivera"
            try? await Task.sleep(for: .milliseconds(700))
            await RenderedSetupHarness.pump(hosting)
            try RenderedSetupHarness.savePNG(
                of: hosting, to: URL(filePath: captureDir).appending(path: "mac-you-default.png"))
        }

        // Login Items stays on Permissions.
        supervisor.loginItemNeedsApproval = true
        await RenderedSetupHarness.pump(hosting)
        let approvalText: String = RenderedSetupHarness.allVisibleText(in: hosting).joined(separator: "\n")
        #expect(!approvalText.contains("Open Life when you log in"))
        // Invalid phone keeps "That’s me" visible and offers "Clear phone".
        setup.phone = "0612345678"
        await RenderedSetupHarness.pump(hosting)
        #expect(RenderedSetupHarness.findButton(named: "That’s me", in: hosting) != nil)
        let clearPhone: AnyObject = try #require(RenderedSetupHarness.findButton(named: "Clear phone", in: hosting))
        #expect(clearPhone.accessibilityPerformPress?() == true)
        await RenderedSetupHarness.pump(hosting)
        #expect(setup.phone.isEmpty)
        #expect(!initialText.contains("Awake while plugged in"))
        #expect(openedLoginItems == 0)
        if let captureDir = ProcessInfo.processInfo.environment["LIFE_CAPTURE_D3_DIR"] {
            try? await Task.sleep(for: .milliseconds(700))
            await RenderedSetupHarness.pump(hosting)
            try RenderedSetupHarness.savePNG(
                of: hosting, to: URL(filePath: captureDir).appending(path: "mac-you-login-item.png"))
        }
    }

    @Test("rendered-power-only-closed-lid-needs-approval")
    internal func renderedOptionalPower() async throws {
        var attempts = 0
        let page = try Page(
            info: ["started": true], step: .power,
            run: { args in
                if args == ["settings", "never-sleep", "status"] {
                    return (0, #"{"isWanted":false,"hasBattery":true,"isPluggedInOnly":true,"isGranted":false}"#, "")
                }
                if args == ["settings", "never-sleep", "closed-lid"] {
                    attempts += 1
                    return (0, #"{"granted":false}"#, "")
                }
                return (0, "{}", "")
            })
        defer { page.close() }
        page.setup.jump(to: .power)
        await page.setup.start()
        let lid = "Awake with the lid closed too"
        await page.show { page.card(lid) != nil }
        #expect(page.card("Awake while plugged in") != nil && !page.says("administrator approval"))
        try await page.capture("mac-power")
        #expect(page.cardElement(lid)?.accessibilityPerformPress?() == true)
        await page.settle { page.says("administrator approval") }
        #expect(page.says("administrator approval") && page.says("10% battery") && attempts == 0)
        try await page.capture("mac-power-closed-lid")
        #expect(page.button("Save")?.accessibilityPerformPress?() == true)
        await page.settle { page.says("No change made") }
        #expect(attempts == 1 && page.setup.powerMode == .off && page.says("No change made"))
    }

    @Test("rendered-d4-ai-deepseek-disclosure-and-independent-readiness")
    internal func renderedD4AIDeepSeekDisclosureAndIndependentReadiness() async throws {
        _ = RenderedSetupHarness.launchAppOnce
        let suiteName: String = "test.rendered.d4.ai.\(UUID().uuidString)"
        let defaults: UserDefaults = try #require(UserDefaults(suiteName: suiteName))
        defer { defaults.removePersistentDomain(forName: suiteName) }

        let info: Info = try RenderedSetupHarness.makeInfo(
            started: true,
            paired: false,
            aiOverview: [
                "at": "2026-12-21T22:30:00Z",
                "memory": ["provider": "Claude"],
                "agents": ["configured": "Claude", "effective": "Claude"],
                "askLife": ["configured": "Claude", "effective": "Claude", "source": "unset"],
            ],
            fullDiskAccess: true)
        let aiWorking: Integration = try RenderedSetupHarness.makeIntegration(
            id: "ai", name: "Claude", state: "working", overrides: [:])
        let supervisor: Supervisor = RenderedSetupHarness.makeSupervisor(info: info, integrations: [aiWorking])
        defer { supervisor.stop() }
        var ranInitOrOpenRouter = false
        let host: SetupHost = RenderedSetupHarness.makeHost(defaults: defaults) { args, _ in
            if args.first == "init" || args == ["ai", "openrouter"] {
                ranInitOrOpenRouter = true
            }
            if args == ["settings"] {
                return (0, #"{"engine":"claude"}"#, "")
            }
            if args == ["agent-service", "providers"] {
                return (
                    0,
                    """
                    [{"instanceId":"claudeAgent","label":"Claude","enabled":true,"ready":false,"signedIn":false,\
                    "canAddAccount":false,"canInstall":false,"canRemove":false,"canSignIn":true,"canSignOut":false,"canUpdate":false}]
                    """,
                    ""
                )
            }
            return (0, "{}", "")
        }
        let setup: Setup = .init(
            supervisor: supervisor, host: host, gateway: { RenderedAddressGateway { false } })
        defer { setup.pause() }
        await setup.refresh()
        await setup.readSettings()
        setup.jump(to: .ai)
        await setup.agentAccounts.read()

        let hosting: NSHostingView<SetupView> = .init(rootView: SetupView(setup: setup))
        let window: NSWindow = .init(
            contentRect: NSRect(x: 0, y: 0, width: Brand.Size.setupWidth, height: Brand.Size.setupHeight),
            styleMask: [.titled, .closable], backing: .buffered, defer: false)
        defer { window.orderOut(nil) }
        window.contentView = hosting
        window.orderBack(nil)
        await RenderedSetupHarness.pump(hosting)

        let readinessText: String = RenderedSetupHarness.allVisibleText(in: hosting).joined(separator: "\n")
        #expect(readinessText.contains("Memory"))
        #expect(readinessText.contains("Agents & Ask Life"))
        #expect(readinessText.contains("Not ready"))
        #expect(readinessText.contains("Sign in to Claude in AI accounts"))
        #expect(RenderedSetupHarness.findButton(named: "Open AI accounts", in: hosting) != nil)
        #expect(!readinessText.contains("—"))
        if let captureDir = ProcessInfo.processInfo.environment["LIFE_CAPTURE_D4_DIR"] {
            try? await Task.sleep(for: .milliseconds(700))
            await RenderedSetupHarness.pump(hosting)
            try RenderedSetupHarness.savePNG(
                of: hosting, to: URL(filePath: captureDir).appending(path: "mac-ai-readiness.png"))
        }

        // OpenRouter is visible immediately. Tapping it must disclose costs before setup starts.
        let openRouterButton: AnyObject = try #require(
            RenderedSetupHarness.accessibilityTree(of: hosting).first {
                $0.accessibilityRole?() == .button
                    && (($0.accessibilityLabel?() ?? "").contains("OpenRouter")
                        || ($0.accessibilityTitle?() ?? "").contains("OpenRouter"))
            })
        #expect(openRouterButton.accessibilityPerformPress?() == true)
        await RenderedSetupHarness.pump(hosting)
        let disclosureText: String = RenderedSetupHarness.allVisibleText(in: hosting).joined(separator: "\n")
        #expect(disclosureText.contains("OpenRouter runs everything, pay as you go"))
        #expect(disclosureText.contains("Continue with OpenRouter"))
        #expect(!ranInitOrOpenRouter)
        // A second tap on the OpenRouter card while disclosure is pending must not bypass confirmation.
        if let pendingCard = RenderedSetupHarness.accessibilityTree(of: hosting).first(where: {
            $0.accessibilityRole?() == .button
                && (($0.accessibilityLabel?() ?? "").contains("OpenRouter")
                    || ($0.accessibilityTitle?() ?? "").contains("OpenRouter"))
                && !($0.accessibilityLabel?() ?? "").contains("Continue with OpenRouter")
                && !($0.accessibilityTitle?() ?? "").contains("Continue with OpenRouter")
        }) {
            _ = pendingCard.accessibilityPerformPress?()
            await RenderedSetupHarness.pump(hosting)
        }
        #expect(!ranInitOrOpenRouter)
        if let captureDir = ProcessInfo.processInfo.environment["LIFE_CAPTURE_D4_DIR"] {
            try? await Task.sleep(for: .milliseconds(700))
            await RenderedSetupHarness.pump(hosting)
            try RenderedSetupHarness.savePNG(
                of: hosting, to: URL(filePath: captureDir).appending(path: "mac-ai-deepseek-disclosure.png"))
        }
    }

    @Test("rendered-d5-pair-connected-almost-ready-and-address")
    internal func renderedD5PairConnectedAndAlmostReady() async throws {
        _ = RenderedSetupHarness.launchAppOnce
        let suiteName: String = "test.rendered.d5.\(UUID().uuidString)"
        let defaults: UserDefaults = try #require(UserDefaults(suiteName: suiteName))
        defer { defaults.removePersistentDomain(forName: suiteName) }

        let isPaired: OSAllocatedUnfairLock<Bool> = .init(initialState: false)
        let aiWorking: Integration = try RenderedSetupHarness.makeIntegration(
            id: "ai", name: "Claude", state: "working", overrides: ["group": "ai"])
        let supervisor: Supervisor = Supervisor(
            readInfo: {
                do {
                    return .success(
                        try RenderedSetupHarness.makeInfo(
                            started: true,
                            paired: isPaired.withLock { $0 },
                            aiOverview: [
                                "at": "2026-12-21T22:30:00Z",
                                "memory": ["provider": "Claude"],
                                "agents": ["configured": "Claude", "effective": "Claude"],
                                "askLife": [
                                    "configured": "Claude",
                                    "effective": "Claude",
                                    "source": "inherited_agents",
                                ],
                            ]))
                } catch {
                    return .failure(.decode)
                }
            },
            process: { _ in Process() },
            refreshVoice: { 0 },
            readIntegrations: { _ in .success([aiWorking]) },
            runProcess: { _ in
                // no real child process spawned in rendered UI tests
            })
        defer { supervisor.stop() }
        let host: SetupHost = RenderedSetupHarness.makeHost(defaults: defaults) { args, _ in
            if args == ["pair", "--link"] { return (0, "life://pair?code=ABC123", "") }
            if args == ["settings"] { return (0, #"{"engine":"claude","sources":["voice"]}"#, "") }
            if args == ["backup", "check"] { return (0, #"{"ready":false}"#, "") }
            if args == ["agent-service", "providers"] {
                return (
                    0,
                    #"[{"instanceId":"claudeAgent","label":"Claude","enabled":true,"ready":true,"signedIn":true,"canAddAccount":false,"canInstall":false,"canRemove":false,"canSignIn":false,"canSignOut":true,"canUpdate":false}]"#,
                    ""
                )
            }
            return (0, "{}", "")
        }
        let setup: Setup = .init(
            supervisor: supervisor, host: host, gateway: { RenderedAddressGateway { true } }, pageID: "pair")
        defer { setup.pause() }
        await setup.refresh()
        await setup.readSettings()
        await setup.agentAccounts.read()

        let hosting: NSHostingView<SetupView> = .init(rootView: SetupView(setup: setup))
        let window: NSWindow = .init(
            contentRect: NSRect(x: 0, y: 0, width: Brand.Size.setupWidth, height: Brand.Size.setupHeight),
            styleMask: [.titled, .closable], backing: .buffered, defer: false)
        defer { window.orderOut(nil) }
        window.contentView = hosting
        window.orderBack(nil)
        await RenderedSetupHarness.pump(hosting)

        // 1. PairStep waiting with Pair later visible.
        let pairText: String = RenderedSetupHarness.allVisibleText(in: hosting).joined(separator: "\n")
        #expect(pairText.contains("Now your phone"))
        #expect(RenderedSetupHarness.findButton(named: "Pair later", in: hosting) != nil)
        if let captureDir = ProcessInfo.processInfo.environment["LIFE_CAPTURE_D5_DIR"] {
            try? await Task.sleep(for: .milliseconds(700))
            await RenderedSetupHarness.pump(hosting)
            try RenderedSetupHarness.savePNG(
                of: hosting, to: URL(filePath: captureDir).appending(path: "mac-pair-waiting.png"))
        }

        // 2. Pair later ends setup (the last page is the overview's, `overview-setup-end`), and coming back pairs.
        let pairLaterButton: AnyObject = try #require(
            RenderedSetupHarness.findButton(named: "Pair later", in: hosting))
        #expect(pairLaterButton.accessibilityPerformPress?() == true)
        #expect(setup.closingState == .pairLater)
        setup.openPage("pair")
        await RenderedSetupHarness.pump(hosting)
        isPaired.withLock { $0 = true }
        await setup.refresh()
        // Voice is set up here: whether to offer its step is asked first.
        await FakeOverview.eventually("setup ends") { setup.closingState == .connected }
    }

    @Test("rendered-d6-progressive-setup-and-whatsapp-routes")
    internal func renderedD6ProgressiveSetupAndWhatsAppRoutes() async throws {
        _ = RenderedSetupHarness.launchAppOnce
        let suiteName: String = "test.rendered.d6.\(UUID().uuidString)"
        let defaults: UserDefaults = try #require(UserDefaults(suiteName: suiteName))
        defer { defaults.removePersistentDomain(forName: suiteName) }

        let decoder: JSONDecoder = .wire
        let aiWorking: Integration = try decoder.decode(
            Integration.self,
            from: Data(
                """
                {"id":"ai","group":"ai","name":"Claude","icon":"ai","state":"working","privacy":"Your own account.",\
                "requirements":[],"howFarBack":{"choices":[\
                {"from":"2026-09-21","label":"The last 3 months","hours":2},\
                {"from":"2025-12-21","label":"The last year","hours":6,"pick":true},\
                {"from":"2022-01-01","label":"Everything","hours":18}]}}
                """.utf8))
        let notes: Integration = try decoder.decode(
            Integration.self,
            from: Data(
                """
                {"id":"source:notes","group":"sources","name":"Apple Notes","icon":"notes","state":"working",\
                "holds":"310 notes","privacy":"Read locally on this Mac.","requirements":[]}
                """.utf8))
        let google: Integration = try decoder.decode(
            Integration.self,
            from: Data(
                """
                {"id":"google","group":"sources","name":"Google","icon":"google","state":"off",\
                "privacy":"Reads Gmail and Calendar on this Mac.","requirements":[{"kind":"sign_in","with":"google","done":false}],\
                "value":{"ask":"What’s on today?","answer":"Mail and calendar"}}
                """.utf8))
        let whatsapp: Integration = try decoder.decode(
            Integration.self,
            from: Data(
                """
                {"id":"network:whatsapp","group":"messaging","name":"WhatsApp","icon":"whatsapp","network":"whatsapp",\
                "state":"working","bridgeLinked":true,"holds":"42 chats","privacy":"Runs locally on this Mac.","requirements":[]}
                """.utf8))
        let telegram: Integration = try decoder.decode(
            Integration.self,
            from: Data(
                """
                {"id":"network:telegram","group":"messaging","name":"Telegram","icon":"telegram","network":"telegram",\
                "state":"off","privacy":"Runs locally on this Mac.","requirements":[]}
                """.utf8))

        let info: Info = try RenderedSetupHarness.makeInfo(
            started: true, paired: true,
            aiOverview: [
                "at": "2026-12-21T22:30:00Z",
                "memory": ["provider": "Claude"],
                "agents": ["configured": "Claude", "effective": "Claude"],
                "askLife": ["configured": "Claude", "effective": "Claude", "source": "configured"],
            ],
            transcriptionStatus: "needed")
        let supervisor: Supervisor = RenderedSetupHarness.makeSupervisor(
            info: info, integrations: [aiWorking, notes, google, whatsapp, telegram])
        defer { supervisor.stop() }
        let computer: Computer = try JSONDecoder().decode(
            Computer.self,
            from: Data(
                #"{"capable":true,"line":"Apple M3 Max · 64 GB · 420 GB free","localLanguages":["English","French","German","Spanish","Italian","Portuguese"]}"#
                    .utf8))
        let host: SetupHost = RenderedSetupHarness.makeHost(
            defaults: defaults,
            computer: { .success(computer) },
            languageMode: { _, _ in .success(.local) }
        ) { args, _ in
            if args == ["settings"] { return (0, #"{"engine":"claude","sources":["notes"]}"#, "") }
            if args == ["backup", "check"] { return (0, #"{"ready":false}"#, "") }
            if args == ["backup", "folders"] {
                return (
                    0,
                    #"[{"name":"iCloud Drive","path":"/Users/demo/Library/Mobile Documents/com~apple~CloudDocs","free":"180 GB"}]"#,
                    ""
                )
            }
            if args == ["voice", "status"] { return (0, #"{"openRouterKey":false}"#, "") }
            if args == ["archive", "whatsapp-history", "status"] {
                return (0, #"{"phase":"ready","added":0}"#, "")
            }
            if args == ["agent-service", "providers"] {
                return (
                    0,
                    #"[{"instanceId":"claudeAgent","label":"Claude","enabled":true,"ready":true,"signedIn":true,"canAddAccount":false,"canInstall":false,"canRemove":false,"canSignIn":false,"canSignOut":true,"canUpdate":false}]"#,
                    ""
                )
            }
            return (0, "{}", "")
        }
        let setup: Setup = .init(
            supervisor: supervisor, host: host, gateway: { RenderedAddressGateway { true } })
        defer { setup.pause() }
        await setup.start()
        await setup.agentAccounts.read()
        setup.jump(to: .pair)
        setup.advance()

        let hosting: NSHostingView<SetupView> = .init(rootView: SetupView(setup: setup))
        let window: NSWindow = .init(
            contentRect: NSRect(x: 0, y: 0, width: Brand.Size.setupWidth, height: Brand.Size.setupHeight),
            styleMask: [.titled, .closable], backing: .buffered, defer: false)
        defer { window.orderOut(nil) }
        window.contentView = hosting
        window.orderBack(nil)
        let captureDir: String? = ProcessInfo.processInfo.environment["LIFE_CAPTURE_D6_DIR"]

        func capture(_ filename: String) async throws {
            try? await Task.sleep(for: .milliseconds(700))
            await RenderedSetupHarness.pump(hosting)
            if let captureDir {
                try RenderedSetupHarness.savePNG(
                    of: hosting, to: URL(filePath: captureDir).appending(path: filename))
            }
        }

        // 1. Deferred SourcesStep with Google ticked -> shows consistent Google unverified & Workspace disclosure.
        setup.jump(to: .sources)
        setup.toggle(google)
        await RenderedSetupHarness.pump(hosting)
        let sourcesText: String = RenderedSetupHarness.allVisibleText(in: hosting).joined(separator: "\n")
        #expect(sourcesText.contains("permission to send mail"))
        #expect(sourcesText.contains("Connecting sends nothing"))
        #expect(sourcesText.contains("Google Workspace"))
        try await capture("mac-sources-google.png")

        // 2. Standalone MessagingStep (the map's "Import older chats"): one-link WhatsApp + WhatsAppHistoryTile, no stale Back/dots.
        setup.openPage("messaging")
        await RenderedSetupHarness.pump(hosting)
        let messagingText: String = RenderedSetupHarness.allVisibleText(in: hosting).joined(separator: "\n")
        #expect(messagingText.contains("Any messaging apps?"))
        #expect(messagingText.contains("WhatsApp"))
        #expect(setup.showsWhatsAppHistoryInMessaging)
        #expect(!setup.canGoBack)
        #expect(setup.progressSteps.isEmpty)
        try await capture("mac-messaging-whatsapp.png")

        // 3. Inline FarStep reached via deferred source flow (`sources -> messaging -> far`) with grouped Apps + History dots.
        setup.jump(to: .sources)
        #expect(setup.progressSteps == [.sources, .far])
        setup.advance()
        #expect(setup.step == .messaging && setup.canGoBack && setup.progressSteps == [.sources, .far])
        setup.advance()
        await RenderedSetupHarness.pump(hosting)
        let farText: String = RenderedSetupHarness.allVisibleText(in: hosting).joined(separator: "\n")
        #expect(farText.contains("How far back should Life read?"))
        #expect(setup.canImportWhatsApp)
        #expect(setup.canGoBack && setup.progressSteps == [.sources, .far])
        try await capture("mac-far-whatsapp.png")

        // 4. Deferred LangsStep.
        setup.jump(to: .langs)
        await setup.readLanguageMode()
        await RenderedSetupHarness.pump(hosting)
        let langsText: String = RenderedSetupHarness.allVisibleText(in: hosting).joined(separator: "\n")
        #expect(langsText.contains("Which languages are spoken around you?"))
        try await capture("mac-langs.png")

        // 5. Deferred BackupStep.
        setup.jump(to: .backup)
        await setup.discoverFolders()
        await RenderedSetupHarness.pump(hosting)
        let backupText: String = RenderedSetupHarness.allVisibleText(in: hosting).joined(separator: "\n")
        #expect(backupText.contains("Where should Life keep a copy?"))
        #expect(backupText.contains("iCloud Drive"))
        try await capture("mac-backup.png")
    }

    @Test("rendered-stuck-state-recovery: all 7 Mac recovery paths stay actionable")
    @MainActor func renderedStuckStateRecoveryPathsStayActionable() async throws {
        RenderedSetupHarness.launchAppOnce
        let suite: String = "test.setup.rendered.stuck.\(UUID().uuidString)"
        let defaults: UserDefaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }

        let decoder: JSONDecoder = .wire
        let brokenBridge: Integration = try decoder.decode(
            Integration.self,
            from: Data(
                """
                {"id":"network:whatsapp","group":"messaging","name":"WhatsApp","icon":"whatsapp","network":"whatsapp",\
                "privacy":"Local","state":"broken","why":"Bridge stopped unexpectedly.","needsSignIn":false,"requirements":[]}
                """.utf8))
        let aiNoFar: Integration = try decoder.decode(
            Integration.self,
            from: Data(
                """
                {"id":"ai","group":"ai","name":"Claude","icon":"claude","privacy":"Local","state":"waiting_on_user","requirements":[]}
                """.utf8))
        let notes: Integration = try RenderedSetupHarness.makeIntegration(
            id: "source:notes", name: "Apple Notes", state: "working",
            overrides: ["sourceName": "notes", "holds": "120 notes"])

        let info: Info = try RenderedSetupHarness.makeInfo(
            started: true, paired: false, fullDiskAccess: false)
        let supervisor: Supervisor = RenderedSetupHarness.makeSupervisor(
            info: info, integrations: [aiNoFar, notes, brokenBridge])
        defer { supervisor.stop() }

        let computer: Computer = try JSONDecoder().decode(
            Computer.self,
            from: Data(#"{"capable":true,"line":"Apple M3 · 32 GB","localLanguages":["English"]}"#.utf8))
        var computerAttempts: Int = 0
        var bridgeRestarts: Int = 0
        var backupStartCalls: Int = 0
        var backupGate: CheckedContinuation<SetupHost.Ran, Never>?
        let host: SetupHost = RenderedSetupHarness.makeHost(
            defaults: defaults,
            stream: { _, _ in 1 },
            computer: {
                computerAttempts += 1
                return computerAttempts == 1 ? .failure(.unreachable) : .success(computer)
            },
            languageMode: { _, _ in .failure(.unreachable) }
        ) { args, _ in
            if args == ["bridge", "restart"] {
                bridgeRestarts += 1
                return (0, "", "")
            }
            if args == ["backup", "folders"] {
                return (0, #"[{"name":"iCloud Drive","path":"/tmp/icloud","free":"120 GB"}]"#, "")
            }
            if args.first == "backup", args.dropFirst().first == "start" {
                backupStartCalls += 1
                return await withCheckedContinuation { cont in backupGate = cont }
            }
            if args == ["settings"] { return (0, #"{"engine":"claude","sources":["notes"]}"#, "") }
            if args == ["backup", "check"] { return (0, #"{"ready":false}"#, "") }
            if args == ["voice", "status"] { return (0, #"{"openRouterKey":false}"#, "") }
            return (0, "{}", "")
        }
        let setup: Setup = .init(supervisor: supervisor, step: .computer, host: host)
        defer { setup.pause() }
        await setup.start()

        let hosting: NSHostingView<SetupView> = .init(rootView: SetupView(setup: setup))
        let window: NSWindow = .init(
            contentRect: NSRect(x: 0, y: 0, width: Brand.Size.setupWidth, height: Brand.Size.setupHeight),
            styleMask: [.titled, .closable], backing: .buffered, defer: false)
        defer { window.orderOut(nil) }
        window.contentView = hosting
        window.orderBack(nil)

        // 1. ComputerStep shows fallback copy + Try again when `life computer` fails, and recovers on retry.
        await RenderedSetupHarness.pump(hosting)
        let computerText: String = RenderedSetupHarness.allVisibleText(in: hosting).joined(separator: "\n")
        #expect(computerText.contains("Life couldn’t read this Mac’s specs. You can still go on."))
        #expect(RenderedSetupHarness.findButton(named: "Try again", in: hosting) != nil)
        await setup.retryComputer()
        #expect(setup.mac != nil && !setup.macReadFailed)

        // 2. PermissionsStep renders cleanly on jump.
        setup.jump(to: .permissions)
        await RenderedSetupHarness.pump(hosting)
        let permText: String = RenderedSetupHarness.allVisibleText(in: hosting).joined(separator: "\n")
        #expect(permText.contains("Full Disk Access"))

        // 3. AIStep exposes "Set up Claude later" and "Change account" after a post-init sign-in failure.
        setup.jump(to: .ai)
        await setup.pick(.claude)
        await RenderedSetupHarness.pump(hosting)
        #expect(setup.canDeferAISetup)
        #expect(RenderedSetupHarness.findButton(named: "Set up Claude later", in: hosting) != nil)
        #expect(RenderedSetupHarness.findButton(named: "Change account", in: hosting) != nil)

        // 4. MessagingStep shows Retry for broken bridges without needsSignIn and invokes `bridge restart`.
        setup.jump(to: .messaging)
        await RenderedSetupHarness.pump(hosting)
        let retryButton: AnyObject = try #require(RenderedSetupHarness.findButton(named: "Retry", in: hosting))
        #expect(retryButton.accessibilityPerformPress?() == true)
        await FakeOverview.eventually("the bridge restarts") { bridgeRestarts > 0 }
        await RenderedSetupHarness.pump(hosting)
        #expect(bridgeRestarts == 1)

        // 5. FarStep offers Skip to start from today + Check again while howFarBack is nil.
        setup.jump(to: .far)
        await RenderedSetupHarness.pump(hosting)
        #expect(RenderedSetupHarness.findButton(named: "Skip to start from today", in: hosting) != nil)
        #expect(RenderedSetupHarness.findButton(named: "Check again", in: hosting) != nil)

        // 6. LangsStep makes Try again primary and keeps Skip for now visible on capability read failure.
        setup.jump(to: .langs)
        await setup.readLanguageMode()
        await RenderedSetupHarness.pump(hosting)
        #expect(setup.languageReadFailure != nil)
        #expect(RenderedSetupHarness.findButton(named: "Try again", in: hosting) != nil)
        #expect(RenderedSetupHarness.findButton(named: "Skip for now", in: hosting) != nil)

        // 7. BackupStep offers Stop waiting while startingBackup is in flight, View progress afterward, blocks overlapping retries, and preserves a late recovery key.
        setup.jump(to: .backup)
        await setup.readFolders()
        setup.select(folder: try #require(setup.folders.first))
        let startTask: Task<Void, Never> = Task { await setup.startBackup() }
        await FakeOverview.eventually("the backup starts") { backupGate != nil }
        await RenderedSetupHarness.pump(hosting)
        #expect(setup.startingBackup)
        #expect(RenderedSetupHarness.findButton(named: "Stop waiting", in: hosting) != nil)
        setup.cancelBackup()
        await RenderedSetupHarness.pump(hosting)
        #expect(!setup.startingBackup)
        #expect(setup.backupWhy?.contains("Stopped waiting") == true)
        #expect(RenderedSetupHarness.findButton(named: "View progress", in: hosting) != nil)
        // Retrying while the first helper run is still active re-attaches instead of launching a second `backup start`.
        let retryTask: Task<Void, Never> = Task { await setup.startBackup() }
        await FakeOverview.eventually("it waits again") { setup.startingBackup }
        await RenderedSetupHarness.pump(hosting)
        #expect(backupStartCalls == 1)
        // Stop waiting -> Skip for now (setup ends) -> late success MUST clear closingState and show recovery key.
        setup.cancelBackup()
        await RenderedSetupHarness.pump(hosting)
        let skipBackup: AnyObject = try #require(RenderedSetupHarness.findButton(named: "Skip for now", in: hosting))
        #expect(skipBackup.accessibilityPerformPress?() == true)
        await RenderedSetupHarness.pump(hosting)
        #expect(setup.closingState != nil)
        backupGate?.resume(returning: (0, "LIFE-RECOVERY-KEY-LATE-1234\n", ""))
        await startTask.value
        await retryTask.value
        await RenderedSetupHarness.pump(hosting)
        #expect(setup.closingState == nil)
        #expect(setup.step == .backup)
        #expect(setup.backupKey == "LIFE-RECOVERY-KEY-LATE-1234")
        #expect(setup.backupWhy == nil)
        let keyText: String = RenderedSetupHarness.allVisibleText(in: hosting).joined(separator: "\n")
        #expect(keyText.contains("LIFE-RECOVERY-KEY-LATE-1234"))
    }

    @Test("rendered-messaging-preconnect-disclosure-and-pair-later")
    internal func renderedMessagingPreConnectDisclosureAndPairLater() async throws {
        _ = RenderedSetupHarness.launchAppOnce
        let suiteName: String = "test.rendered.v2.\(UUID().uuidString)"
        let defaults: UserDefaults = try #require(UserDefaults(suiteName: suiteName))
        defer { defaults.removePersistentDomain(forName: suiteName) }

        let info: Info = try RenderedSetupHarness.makeInfo(started: true, paired: false)
        let whatsapp: Integration = try RenderedSetupHarness.makeIntegration(
            id: "network:whatsapp", name: "WhatsApp", state: "off",
            overrides: [
                "group": "messaging",
                "sourceName": "whatsapp",
                "privacy": "WhatsApp chats stay on this Mac until read by your AI.",
                "requirements": [["with": "network", "kind": "sign_in", "done": false]],
            ])
        let line: Integration = try RenderedSetupHarness.makeIntegration(
            id: "network:line", name: "LINE", state: "off",
            overrides: [
                "group": "messaging",
                "sourceName": "line",
                "privacy": "LINE chats stay on this Mac until read by your AI.",
                "requirements": [["with": "network", "kind": "sign_in", "done": false]],
            ])
        let supervisor: Supervisor = RenderedSetupHarness.makeSupervisor(info: info, integrations: [whatsapp, line])
        defer { supervisor.stop() }

        let signInNetworks: OSAllocatedUnfairLock<[String]> = .init(initialState: [])
        let host: SetupHost = SetupHost(
            progress: SetupProgress { _ in (0, "", "") },
            run: { args, _ in
                if args == ["pair", "--link"] { return (0, "life://pair?code=V2CODE", "") }
                return (0, "{}", "")
            },
            stream: { _, _ in 0 },
            computer: { .failure(.unreachable) },
            languageMode: { _, _ in .failure(.unreachable) },
            icloudAccounts: { "" },
            open: { _ in },
            activate: {},
            closeWindow: {},
            signIn: { network, _, _, _ in
                signInNetworks.withLock { $0.append(network) }
            },
            qrImage: { QR.image($0) },
            defaults: defaults,
            sleep: { try await Task.sleep(for: $0) }
        )
        let setup: Setup = .init(
            supervisor: supervisor, host: host, gateway: { RenderedAddressGateway { true } }, pageID: "messaging")
        defer { setup.pause() }
        await setup.refresh()

        let hosting: NSHostingView<SetupView> = .init(rootView: SetupView(setup: setup))
        let window: NSWindow = .init(
            contentRect: NSRect(x: 0, y: 0, width: Brand.Size.setupWidth, height: Brand.Size.setupHeight),
            styleMask: [.titled, .closable], backing: .buffered, defer: false)
        defer { window.orderOut(nil) }
        window.contentView = hosting
        window.orderBack(nil)
        await RenderedSetupHarness.pump(hosting)

        let initialText: String = RenderedSetupHarness.allVisibleText(in: hosting).joined(separator: "\n")
        #expect(initialText.contains("QR code or phone number"))
        #expect(initialText.contains("Email, password and phone PIN"))
        #expect(initialText.contains("Chats come to this Mac. What Life reads goes to your chosen AI."))
        #expect(!initialText.contains("WhatsApp chats stay on this Mac until read by your AI."))

        // Tapping Connect reveals detailed method + per-app privacy + Continue without launching sign-in yet.
        let connectButton: AnyObject = try #require(
            RenderedSetupHarness.findButton(named: "Connect", in: hosting))
        #expect(connectButton.accessibilityPerformPress?() == true)
        await RenderedSetupHarness.pump(hosting)
        #expect(signInNetworks.withLock { $0 }.isEmpty)
        let expandedText: String = RenderedSetupHarness.allVisibleText(in: hosting).joined(separator: "\n")
        #expect(expandedText.contains("WhatsApp chats stay on this Mac until read by your AI."))
        #expect(RenderedSetupHarness.findButton(named: "Close", in: hosting) != nil)

        // Tapping Continue inside the disclosure launches the real network sign-in window.
        let continueButton: AnyObject = try #require(
            RenderedSetupHarness.findButton(named: "Continue", in: hosting))
        #expect(continueButton.accessibilityPerformPress?() == true)
        await RenderedSetupHarness.pump(hosting)
        #expect(signInNetworks.withLock { $0 } == ["whatsapp"])

        // Pair step shows Pair later in the footer and defers pairing cleanly.
        setup.openPage("pair")
        await RenderedSetupHarness.pump(hosting)
        let pairLater: AnyObject = try #require(
            RenderedSetupHarness.findButton(named: "Pair later", in: hosting))
        #expect(pairLater.accessibilityPerformPress?() == true)
        await RenderedSetupHarness.pump(hosting)
        #expect(setup.closingState == .pairLater)
    }
}

private struct RenderedAddressGateway: WebAddressGateway {
    var status = #"{"address":null,"expires":null,"name":"k3f9q2m7xa.hostedbyme.app"}"#
    let isReachable: @Sendable () -> Bool

    func webAddress() async -> WebAddressStatus? {
        guard isReachable() else { return nil }
        return try? JSONDecoder().decode(WebAddressStatus.self, from: Data(status.utf8))
    }

    func checkWebAddress(_ name: String) async -> WebAddressCheck? { nil }
    func pickWebAddress(_ name: String?, _ line: @escaping @MainActor (WebAddressPickLine) -> Void) async {
        // unused in this test
    }
}
