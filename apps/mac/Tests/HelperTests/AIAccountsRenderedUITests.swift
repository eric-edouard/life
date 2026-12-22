import AppKit
import LifeAppCore
import LifeAppWire
import SwiftUI
import Testing
@testable import LifeApp

@MainActor
@Suite(.serialized)
internal struct AIAccountsRenderedUITests {
    private static let pumpAttempts: Int = 25
    private static let expectedSignOutCount: Int = 2
    private static let accountsFixtureJSON: String = """
        [
          {"instanceId":"codex","label":"Codex","enabled":true,"ready":true,"signedIn":false,\
        "canAddAccount":true,"canInstall":false,"canRemove":false,"canSignIn":true,"canSignOut":true,"canUpdate":false},
          {"instanceId":"codex_1","label":"Codex work","enabled":true,"ready":true,"signedIn":true,\
        "account":"work@example.test","canAddAccount":false,"canInstall":false,"canRemove":true,\
        "canSignIn":false,"canSignOut":true,"canUpdate":false}
        ]
        """

    private static func replyFor(args: [String], scope: String) -> SetupHost.Ran {
        switch args {
        case ["settings"]: (0, #"{"engine":"codex","sources":[]}"#, "")
        case ["backup", "check"]: (0, #"{"ready":false}"#, "")
        case ["sign-in", "codex", "scope"]: (0, scope, "")
        case ["agent-service", "providers"]: (0, Self.accountsFixtureJSON, "")
        default: (0, "{}", "")
        }
    }

    @Test("rendered-menu-bar-unified-ai-accounts-entry")
    internal func renderedMenuBarReplacesTwoAIEntriesWithOne() async throws {
        _ = RenderedSetupHarness.launchAppOnce
        let info: Info = try RenderedSetupHarness.makeInfo(started: true, paired: true)
        let supervisor: Supervisor = RenderedSetupHarness.makeSupervisor(info: info, integrations: [])
        defer { supervisor.stop() }
        await supervisor.refresh()

        let hosting: NSHostingView<MenuBar> = .init(rootView: MenuBar(supervisor: supervisor, updates: nil))
        let window: NSWindow = .init(
            contentRect: NSRect(x: 0, y: 0, width: Brand.Size.menuWidth, height: Brand.Size.signInCompactWidth),
            styleMask: [.titled, .closable], backing: .buffered, defer: false)
        defer { window.orderOut(nil) }
        window.contentView = hosting
        window.orderBack(nil)
        await RenderedSetupHarness.pump(hosting)

        #expect(RenderedSetupHarness.findButton(named: "AI accounts…", in: hosting) != nil)
        #expect(RenderedSetupHarness.findButton(named: "AI settings…", in: hosting) == nil)
        #expect(RenderedSetupHarness.findButton(named: "Agent accounts…", in: hosting) == nil)
    }

    @Test("rendered-unified-ai-accounts-explicit-link-and-sign-out-scope")
    internal func renderedUnifiedAIAccountsCoversOldLinkExplicitLinkAndSignOutScope() async throws {
        _ = RenderedSetupHarness.launchAppOnce
        let suiteName: String = "test.rendered.ai-accounts.\(UUID().uuidString)"
        let defaults: UserDefaults = try #require(UserDefaults(suiteName: suiteName))
        defer { defaults.removePersistentDomain(forName: suiteName) }

        let info: Info = try RenderedSetupHarness.makeInfo(started: true, paired: true)
        let supervisor: Supervisor = RenderedSetupHarness.makeSupervisor(info: info, integrations: [])
        defer { supervisor.stop() }

        var currentScope: String = "separate\n"
        var ranCommands: [[String]] = []
        var streamedCommands: [[String]] = []
        let host: SetupHost = RenderedSetupHarness.makeHost(
            defaults: defaults,
            sleep: { duration in try await Task.sleep(for: duration >= .seconds(1) ? .seconds(60) : duration) },
            stream: { args, onLine in
                streamedCommands.append(args)
                if args == ["sign-in", "codex", "link"] {
                    onLine("signing-in")
                    onLine("linked")
                    currentScope = "linked\n"
                }
                return 0
            },
            run: { args, _ in
                ranCommands.append(args)
                return Self.replyFor(args: args, scope: currentScope)
            })

        let setup: Setup = .init(supervisor: supervisor, host: host, pageID: "ai")
        defer { setup.pause() }
        await setup.refresh()
        await setup.readSettings(refreshVoice: false)
        #expect(setup.step == .agents)

        let hosting: NSHostingView<SetupView> = .init(rootView: SetupView(setup: setup))
        let window: NSWindow = .init(
            contentRect: NSRect(x: 0, y: 0, width: Brand.Size.setupWidth, height: Brand.Size.setupHeight),
            styleMask: [.titled, .closable], backing: .buffered, defer: false)
        defer { window.orderOut(nil) }
        window.contentView = hosting
        window.orderBack(nil)
        await pumpUntil(hosting) { setup.agents != nil && setup.codexScope == .separate }

        verifyInitialSeparateScreen(hosting: hosting, ranCommands: ranCommands, streamedCommands: streamedCommands)
        try await verifyExplicitLink(hosting: hosting, setup: setup) { streamedCommands }
        try await verifySignOutConfirmations(hosting: hosting)
    }

    @Test("rendered-onboarding-ai-step-stays-focused")
    internal func renderedOnboardingAIStepStaysFocused() async throws {
        _ = RenderedSetupHarness.launchAppOnce
        let suiteName: String = "test.rendered.ai-onboarding.\(UUID().uuidString)"
        let defaults: UserDefaults = try #require(UserDefaults(suiteName: suiteName))
        defer { defaults.removePersistentDomain(forName: suiteName) }

        let info: Info = try RenderedSetupHarness.makeInfo(started: false, paired: false)
        let supervisor: Supervisor = RenderedSetupHarness.makeSupervisor(info: info, integrations: [])
        defer { supervisor.stop() }
        let host: SetupHost = RenderedSetupHarness.makeHost(defaults: defaults) { _, _ in (0, "{}", "") }
        let setup: Setup = .init(supervisor: supervisor, step: .ai, host: host)
        defer { setup.pause() }
        await setup.refresh()
        setup.name = "Sample Person"
        setup.confirmYou()
        #expect(setup.step == .ai)

        let hosting: NSHostingView<SetupView> = .init(rootView: SetupView(setup: setup))
        let window: NSWindow = .init(
            contentRect: NSRect(x: 0, y: 0, width: Brand.Size.setupWidth, height: Brand.Size.setupHeight),
            styleMask: [.titled, .closable], backing: .buffered, defer: false)
        defer { window.orderOut(nil) }
        window.contentView = hosting
        window.orderBack(nil)
        await RenderedSetupHarness.pump(hosting)

        let text: String = RenderedSetupHarness.allVisibleText(in: hosting).joined(separator: "\n")
        #expect(text.contains("Which AI should Life use for memory?"))
        #expect(!text.contains("Agent accounts"))
        #expect(RenderedSetupHarness.findButton(named: "Link ChatGPT login", in: hosting) == nil)
    }

    private func verifyInitialSeparateScreen(
        hosting: NSView, ranCommands: [[String]], streamedCommands: [[String]]
    ) {
        #expect(streamedCommands.isEmpty)
        #expect(!ranCommands.contains { $0.first == "ai" })
        let initialText: String = RenderedSetupHarness.allVisibleText(in: hosting).joined(separator: "\n")
        #expect(initialText.contains("AI accounts"))
        #expect(initialText.contains("Agent accounts"))
        #expect(initialText.contains("Memory and summaries"))
        #expect(initialText.contains("Codex work"))
        #expect(initialText.contains("Not signed in"))
        #expect(RenderedSetupHarness.findButton(named: "Add another account", in: hosting) != nil)
        #expect(RenderedSetupHarness.findButton(named: "Remove", in: hosting) != nil)
        #expect(RenderedSetupHarness.findButton(named: "Done", in: hosting) != nil)
    }

    private func verifyExplicitLink(
        hosting: NSView, setup: Setup, streamedCommands: () -> [[String]]
    ) async throws {
        let linkButton: AnyObject = try #require(
            RenderedSetupHarness.findButton(named: "Link ChatGPT login", in: hosting))
        #expect(linkButton.accessibilityPerformPress?() == true)
        await RenderedSetupHarness.pump(hosting)
        #expect(streamedCommands().isEmpty)
        let confirmText: String = RenderedSetupHarness.allVisibleText(in: hosting).joined(separator: "\n")
        #expect(confirmText.contains("without your personal Codex instructions, skills, or settings"))
        #expect(confirmText.contains("Existing chats will continue in new sessions with context passed along"))
        #expect(confirmText.contains("Signing out of the linked account signs out all three uses"))
        #expect(confirmText.contains("Your personal Codex CLI and added accounts stay unchanged"))

        let confirmButton: AnyObject = try #require(
            RenderedSetupHarness.findButton(named: "Link account", in: hosting))
        #expect(confirmButton.accessibilityPerformPress?() == true)
        await pumpUntil(hosting) { setup.codexScope == .linked && !setup.isCodexBusy }
        #expect(streamedCommands() == [["sign-in", "codex", "link"]])
        let linkedText: String = RenderedSetupHarness.allVisibleText(in: hosting).joined(separator: "\n")
        #expect(linkedText.contains("share one ChatGPT login"))
        #expect(linkedText.contains("Not signed in"))
        #expect(RenderedSetupHarness.findButton(named: "Link ChatGPT login", in: hosting) == nil)
        #expect(RenderedSetupHarness.findButton(named: "Sign in for voice summaries", in: hosting) == nil)
    }

    private func verifySignOutConfirmations(hosting: NSView) async throws {
        let signOutButtons: [AnyObject] = RenderedSetupHarness.accessibilityTree(of: hosting).filter { element in
            let label: String = element.accessibilityLabel?() ?? ""
            let title: String = element.accessibilityTitle?() ?? ""
            return element.accessibilityRole?() == .button && (label == "Sign out" || title == "Sign out")
        }
        #expect(signOutButtons.count == Self.expectedSignOutCount)
        #expect(signOutButtons[0].accessibilityPerformPress?() == true)
        await RenderedSetupHarness.pump(hosting)
        let primarySignOutText: String = RenderedSetupHarness.allVisibleText(in: hosting).joined(separator: "\n")
        #expect(primarySignOutText.contains("also signs out Life’s memory and voice summaries"))
        #expect(primarySignOutText.contains("Added accounts and your personal Codex CLI stay signed in"))

        let cancelButton: AnyObject = try #require(RenderedSetupHarness.findButton(named: "Cancel", in: hosting))
        #expect(cancelButton.accessibilityPerformPress?() == true)
        await RenderedSetupHarness.pump(hosting)

        let buttonsAfterCancel: [AnyObject] = RenderedSetupHarness.accessibilityTree(of: hosting).filter { element in
            let label: String = element.accessibilityLabel?() ?? ""
            let title: String = element.accessibilityTitle?() ?? ""
            return element.accessibilityRole?() == .button && (label == "Sign out" || title == "Sign out")
        }
        #expect(buttonsAfterCancel.count == Self.expectedSignOutCount)
        #expect(buttonsAfterCancel[1].accessibilityPerformPress?() == true)
        await RenderedSetupHarness.pump(hosting)
        let addedSignOutText: String = RenderedSetupHarness.allVisibleText(in: hosting).joined(separator: "\n")
        #expect(addedSignOutText.contains("This signs you out across this computer and stops any running agents."))
        #expect(!addedSignOutText.contains("also signs out Life’s memory and voice summaries"))
    }

    private func pumpUntil(_ hosting: NSView, ready: () -> Bool) async {
        for _ in 0..<Self.pumpAttempts {
            await RenderedSetupHarness.pump(hosting)
            if ready() { break }
        }
    }

    @Test("rendered-ai-accounts-limit-and-confirmed-backup")
    internal func renderedAIAccountsShowsLimitSeparatelyAndConfirmsBackup() async throws {
        _ = RenderedSetupHarness.launchAppOnce
        let suiteName: String = "test.rendered.ai-backup.\(UUID().uuidString)"
        let defaults: UserDefaults = try #require(UserDefaults(suiteName: suiteName))
        defer { defaults.removePersistentDomain(forName: suiteName) }

        let info: Info = try RenderedSetupHarness.makeInfo(started: true, paired: true)
        let supervisor: Supervisor = RenderedSetupHarness.makeSupervisor(info: info, integrations: [])
        defer { supervisor.stop() }

        var backupModel: String?
        var providerInputs: [String] = []
        let rowsJSON: () -> String = {
            let backupField = backupModel.map { #","backupModel":"\#($0)""# } ?? ""
            return """
                [
                  {"instanceId":"codex","label":"Codex","enabled":true,"ready":true,"signedIn":true,\
                "account":"primary@example.test",\
                "limit":{"kind":"session","windowDurationMins":300,"resetsAt":"2026-12-22T01:30:00Z"},\
                "backupModels":[{"id":"gpt-6.3-astra","name":"GPT-6.3-Astra","isDefault":true}],\
                "canAddAccount":false,"canInstall":false,"canRemove":false,"canSignIn":false,"canSignOut":true,"canUpdate":false},
                  {"instanceId":"claudeAgent","label":"Claude","enabled":true,"ready":true,"signedIn":true,\
                "account":"backup@example.test"\(backupField),\
                "backupModels":[{"id":"claude-opus-5-5","name":"Claude Opus 5.5","isDefault":true},\
                {"id":"claude-sonnet-5-5","name":"Claude Sonnet 5.5"}],\
                "canAddAccount":false,"canInstall":false,"canRemove":false,"canSignIn":false,"canSignOut":true,"canUpdate":false}
                ]
                """
        }

        let host: SetupHost = RenderedSetupHarness.makeHost(
            defaults: defaults,
            sleep: { duration in try await Task.sleep(for: duration >= .seconds(1) ? .seconds(60) : duration) },
            run: { args, input in
                if args == ["agent-service", "providers"] {
                    if let input {
                        providerInputs.append(input)
                        if input.contains(#""op":"set-backup""#), input.contains(#""confirmed":true"#) {
                            backupModel = "claude-sonnet-5-5"
                        } else if input.contains(#""op":"clear-backup""#) {
                            backupModel = nil
                        }
                    }
                    return (0, rowsJSON(), "")
                }
                return Self.replyFor(args: args, scope: "separate\n")
            })

        let setup: Setup = .init(supervisor: supervisor, host: host, pageID: "ai")
        defer { setup.pause() }
        await setup.refresh()
        await setup.readSettings(refreshVoice: false)

        let hosting: NSHostingView<SetupView> = .init(rootView: SetupView(setup: setup))
        let window: NSWindow = .init(
            contentRect: NSRect(x: 0, y: 0, width: Brand.Size.setupWidth, height: Brand.Size.setupHeight),
            styleMask: [.titled, .closable], backing: .buffered, defer: false)
        defer { window.orderOut(nil) }
        window.contentView = hosting
        window.orderBack(nil)
        await pumpUntil(hosting) { setup.agents != nil }

        let initialText: String = RenderedSetupHarness.allVisibleText(in: hosting).joined(separator: "\n")
        #expect(initialText.contains("Signed in as primary@example.test"))
        #expect(initialText.contains("Codex reached its 5-hour limit. Resets "))
        #expect(initialText.contains("Backup account"))
        #expect(initialText.contains("None"))

        let chooseButton: AnyObject = try #require(
            RenderedSetupHarness.findButton(named: "Choose backup", in: hosting))
        #expect(chooseButton.accessibilityPerformPress?() == true)
        await RenderedSetupHarness.pump(hosting)

        let claudePill: AnyObject = try #require(RenderedSetupHarness.findButton(named: "Claude", in: hosting))
        #expect(claudePill.accessibilityPerformPress?() == true)
        await RenderedSetupHarness.pump(hosting)

        let sonnetPill: AnyObject = try #require(
            RenderedSetupHarness.findButton(named: "Claude Sonnet 5.5", in: hosting))
        #expect(sonnetPill.accessibilityPerformPress?() == true)
        await RenderedSetupHarness.pump(hosting)

        // Picking an account and model never writes before explicit confirmation.
        #expect(!providerInputs.contains { $0.contains("set-backup") })

        let continueButton: AnyObject = try #require(RenderedSetupHarness.findButton(named: "Continue", in: hosting))
        #expect(continueButton.accessibilityPerformPress?() == true)
        await RenderedSetupHarness.pump(hosting)

        let confirmText: String = RenderedSetupHarness.allVisibleText(in: hosting).joined(separator: "\n")
        #expect(confirmText.contains("Use Claude · Claude Sonnet 5.5 as your backup agent account?"))
        #expect(confirmText.contains("conversation context"))
        #expect(confirmText.contains("plan allowance or paid usage"))
        #expect(confirmText.contains("Memory stays separate"))
        #expect(!providerInputs.contains { $0.contains("set-backup") })

        let saveButton: AnyObject = try #require(RenderedSetupHarness.findButton(named: "Save backup", in: hosting))
        #expect(saveButton.accessibilityPerformPress?() == true)
        await pumpUntil(hosting) { setup.agents?.first(where: { $0.instanceId == "claudeAgent" })?.backupModel != nil }
        #expect(providerInputs.contains { $0.contains(#""op":"set-backup""#) && $0.contains(#""confirmed":true"#) })
        let savedText: String = RenderedSetupHarness.allVisibleText(in: hosting).joined(separator: "\n")
        #expect(savedText.contains("Claude · Claude Sonnet 5.5"))

        let removeBackup: AnyObject = try #require(
            RenderedSetupHarness.findButton(named: "Remove backup", in: hosting))
        #expect(removeBackup.accessibilityPerformPress?() == true)
        await pumpUntil(hosting) { setup.agents?.first(where: { $0.instanceId == "claudeAgent" })?.backupModel == nil }
        #expect(providerInputs.contains { $0.contains(#""op":"clear-backup""#) })
    }

    @Test("rendered-ai-accounts-overview-effective-configured-and-switch")
    internal func renderedAIAccountsShowsOverviewWithEffectiveConfiguredAndSwitchState() async throws {
        _ = RenderedSetupHarness.launchAppOnce
        let suiteName: String = "test.rendered.ai-overview.\(UUID().uuidString)"
        let defaults: UserDefaults = try #require(UserDefaults(suiteName: suiteName))
        defer { defaults.removePersistentDomain(forName: suiteName) }

        let overview: [String: Any] = [
            "at": "2026-12-21T22:30:00Z",
            "memory": [
                "provider": "OpenRouter"
            ],
            "askLife": [
                "effective": "Codex · GPT-6.3-Astra",
                "configured": "Follows Agents run on",
                "source": "inherited_agents",
                "switch": [
                    "status": "pending",
                    "target": "Claude",
                    "reason": "Starts on Claude on your next ask.",
                ],
            ],
            "agents": [
                "effective": "Claude · Claude Opus 5.5",
                "configured": "Chosen by you",
            ],
            "backup": "Claude · Claude Sonnet 5.5",
        ]
        let info: Info = try RenderedSetupHarness.makeInfo(started: true, paired: true, aiOverview: overview)
        let supervisor: Supervisor = RenderedSetupHarness.makeSupervisor(info: info, integrations: [])
        defer { supervisor.stop() }
        let host: SetupHost = RenderedSetupHarness.makeHost(
            defaults: defaults,
            sleep: { duration in try await Task.sleep(for: duration >= .seconds(1) ? .seconds(60) : duration) },
            run: { args, _ in Self.replyFor(args: args, scope: "separate\n") })
        let setup: Setup = .init(supervisor: supervisor, host: host, pageID: "ai")
        defer { setup.pause() }
        await setup.refresh()
        await setup.readSettings(refreshVoice: false)

        let hosting: NSHostingView<SetupView> = .init(rootView: SetupView(setup: setup))
        let window: NSWindow = .init(
            contentRect: NSRect(x: 0, y: 0, width: Brand.Size.setupWidth, height: Brand.Size.setupHeight),
            styleMask: [.titled, .closable], backing: .buffered, defer: false)
        defer { window.orderOut(nil) }
        window.contentView = hosting
        window.orderBack(nil)
        await pumpUntil(hosting) { setup.agents != nil }

        let text: String = RenderedSetupHarness.allVisibleText(in: hosting).joined(separator: "\n")
        #expect(text.contains("Memory"))
        #expect(text.contains("OpenRouter"))
        #expect(text.contains("Ask Life now runs on"))
        #expect(text.contains("Codex · GPT-6.3-Astra"))
        #expect(text.contains("Configured"))
        #expect(text.contains("Follows Agents run on"))
        #expect(text.contains("Pending switch to Claude: Starts on Claude on your next ask."))
        #expect(text.contains("Agents"))
        #expect(text.contains("Claude · Claude Opus 5.5"))
        #expect(text.contains("Backup"))
        #expect(text.contains("Claude · Claude Sonnet 5.5"))
    }
}
