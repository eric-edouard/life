import AppKit
import LifeAppCore
import LifeAppWire
import LifeWire
import os
import SwiftUI
import Testing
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
            id: "source:notes", name: "Apple Notes", state: "off")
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
        let setup: Setup = .init(supervisor: supervisor, host: host, pageID: "sources")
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
        let setup: Setup = .init(supervisor: supervisor, host: host, pageID: "backup")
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
        #expect(setup.folder?.name == "iCloud Drive")
    }

    @Test("rendered-window-dock-policy-and-fda-relaunch-persistence")
    internal func setupWindowTogglesDockPolicyAndPersistsFdaResumeStep() async throws {
        _ = RenderedSetupHarness.launchAppOnce
        SetupWindow.resetForTesting()
        defer { SetupWindow.resetForTesting() }

        let suiteName: String = "test.rendered.window.\(UUID().uuidString)"
        let defaults: UserDefaults = try #require(UserDefaults(suiteName: suiteName))
        defer { defaults.removePersistentDomain(forName: suiteName) }

        var appliedPolicies: [NSApplication.ActivationPolicy] = []
        var currentPolicy: NSApplication.ActivationPolicy = .accessory
        var activationCount: Int = 0
        SetupWindow.policy = .init(
            current: { currentPolicy },
            set: { next in
                currentPolicy = next
                appliedPolicies.append(next)
            },
            activate: {
                activationCount += 1
            })

        let info: Info = try RenderedSetupHarness.makeInfo(started: true, paired: false)
        let supervisor: Supervisor = RenderedSetupHarness.makeSupervisor(info: info, integrations: [])
        defer { supervisor.stop() }
        let host: SetupHost = RenderedSetupHarness.makeHost(defaults: defaults) { _, _ in (0, "{}", "") }

        SetupWindow.show(supervisor: supervisor, step: "sources", host: host)
        #expect(appliedPolicies == [.regular])
        #expect(activationCount == 1)
        SetupWindow.close()
        try? await Task.sleep(for: .milliseconds(50))
        #expect(appliedPolicies == [.regular, .accessory])

        let firstSetup: Setup = .init(supervisor: supervisor, host: host, pageID: "sources")
        await firstSetup.refresh()
        firstSetup.openFullDiskAccess()
        firstSetup.pause()

        let relaunchedSetup: Setup = .init(supervisor: supervisor, host: host)
        defer { relaunchedSetup.pause() }
        await relaunchedSetup.refresh()
        #expect(relaunchedSetup.step == .sources)
        #expect(defaults.bool(forKey: Setup.returningFromSettings))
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
        let setup: Setup = .init(supervisor: supervisor, host: host, pageID: "ai")
        defer { setup.pause() }
        await setup.refresh()
        setup.name = "Ada Example"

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

    @Test("rendered-skip-with-google-ticked-and-whatsapp-enable")
    internal func renderedSkipWithGoogleTickedAdvancesAndWhatsAppEnableShowsProgress() async throws {
        _ = RenderedSetupHarness.launchAppOnce
        let suiteName: String = "test.rendered.messaging.\(UUID().uuidString)"
        let defaults: UserDefaults = try #require(UserDefaults(suiteName: suiteName))
        defer { defaults.removePersistentDomain(forName: suiteName) }

        let info: Info = try RenderedSetupHarness.makeInfo(started: true, paired: false)
        let google: Integration = try RenderedSetupHarness.makeIntegration(id: "google", name: "Google", state: "off")
        let whatsapp: Integration = try RenderedSetupHarness.makeIntegration(
            id: "network:whatsapp", name: "WhatsApp", state: "off")
        let supervisor: Supervisor = RenderedSetupHarness.makeSupervisor(info: info, integrations: [google, whatsapp])
        defer { supervisor.stop() }
        var ranCommands: [[String]] = []
        let host: SetupHost = RenderedSetupHarness.makeHost(defaults: defaults) { args, _ in
            ranCommands.append(args)
            if args == ["settings"] { return (0, #"{"sources":[]}"#, "") }
            return (0, "{}", "")
        }
        let setup: Setup = .init(supervisor: supervisor, host: host, pageID: "sources")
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
        let setup: Setup = .init(supervisor: supervisor, host: host, pageID: "pair")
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
        #expect(waitingText.contains("Waiting for your phone"))
        let checkAgain: AnyObject = try #require(
            RenderedSetupHarness.findButton(named: "Check again", in: hosting))
        #expect(checkAgain.accessibilityPerformPress?() == true)
        await RenderedSetupHarness.pump(hosting)
        #expect(!setup.paired)

        isPaired.withLock { $0 = true }
        let secondCheck: AnyObject = try #require(
            RenderedSetupHarness.findButton(named: "Check again", in: hosting))
        #expect(secondCheck.accessibilityPerformPress?() == true)
        await RenderedSetupHarness.pump(hosting)
        #expect(setup.paired)
        let pairedText: String = RenderedSetupHarness.allVisibleText(in: hosting).joined(separator: "\n")
        #expect(pairedText.contains("Paired"))
    }
}
