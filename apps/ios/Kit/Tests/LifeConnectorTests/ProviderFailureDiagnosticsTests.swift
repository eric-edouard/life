import Foundation
import LifeWire
import Testing
import Wire

@testable import LifeNavigation
@testable import LifeSettingsMeta

private func settingsViewWithAI(
    memoryProvider: String = "Claude",
    memoryUsedPercent: Double? = nil,
    memoryResetsAt: String? = nil,
    accountUsedPercent: Double? = nil
) throws -> SettingsView {
    let resets = memoryResetsAt.map { #","resetsAt":"\#($0)""# } ?? ""
    let usageJSON: String =
        if let memoryUsedPercent {
            #","usage":{"usedPercent":\#(memoryUsedPercent)\#(resets)}"#
        } else {
            ""
        }
    let accountWindow: String =
        if let accountUsedPercent {
            #"{"id":"w","kind":"weekly","label":"Week","usedPercent":\#(accountUsedPercent)}"#
        } else {
            #"{"id":"w","kind":"weekly","label":"Week","usedPercent":25}"#
        }
    let json = """
        {
          "sections": [],
          "settings": [],
          "aiOverview": {
            "at": "2026-12-26T00:00:00Z",
            "memory": {"provider": "\(memoryProvider)"\(usageJSON)},
            "askLife": {"effective": "\(memoryProvider) · Opus", "configured": "", "source": "custom", "instanceId": "a"},
            "agents": {"effective": "\(memoryProvider) · Opus", "configured": "", "instanceId": "a"},
            "accounts": [{
              "instanceId": "a",
              "driver": "claudeAgent",
              "label": "\(memoryProvider)",
              "checkedAt": "2026-12-26T00:00:00Z",
              "windows": [\(accountWindow)]
            }]
          }
        }
        """
    return try JSONDecoder.wire.decode(SettingsView.self, from: Data(json.utf8))
}

@Test func everyAllowedDiagnosticsDestinationIsAValidSettingsDeepLink() throws {
    #expect(!ProviderFailureDiagnostics.allowedDestinations.isEmpty)
    for destination in ProviderFailureDiagnostics.allowedDestinations {
        #expect(SettingsLinks.pages[destination.slug] != nil, "missing in SettingsLinks: \(destination.slug)")
        let diagnosis = ProviderDiagnosis(
            summary: "Check your settings.",
            settingsSlug: destination.slug,
            actionLabel: destination.defaultLabel,
            source: .appleFoundationModel
        )
        let url = try #require(diagnosis.deepLink)
        #expect(url.absoluteString == "life://open?screen=settings/\(destination.slug)")
        #expect(
            LinkAction(url: url, isPairLink: false, isPairing: false) == .screen(.settings(destination.slug)))
        #expect(diagnosis.settingsPath == SettingsLinks.path(of: destination.slug))
    }
}

@Test func healthyContextProducesNoDiagnosis() async {
    let context = ProviderFailureContext()
    #expect(!context.hasProviderFailure)
    let result = await ProviderFailureDiagnostics.diagnose(context) { _, _ in
        Issue.record("model runner should not run without a failure")
        return nil
    }
    #expect(result == nil)
}

@Test func appleFoundationModelReplyProducesValidatedDiagnosisAndDeepLink() async throws {
    let context = ProviderFailureContext(
        errorMessage: "Claude weekly quota is exhausted.",
        errorCode: .blocked,
        failureAction: .openAgentsSettings,
        providerName: "Claude",
        usedUpAccounts: ["Claude"]
    )
    let result = try #require(
        await ProviderFailureDiagnostics.diagnose(context) { instructions, prompt in
            #expect(instructions.contains("ai-usage"))
            #expect(prompt.contains("Claude weekly quota is exhausted."))
            return ProviderFailureDiagnostics.RawReply(
                summary: "Claude reached its limit — switch to another AI account in Settings.",
                settingsPage: "ai-usage",
                actionLabel: "Open AI usage"
            )
        })
    #expect(result.source == .appleFoundationModel)
    #expect(result.settingsSlug == "ai-usage")
    #expect(result.actionLabel == "Open AI usage")
    #expect(!result.summary.contains("—"))
    #expect(result.deepLink?.absoluteString == "life://open?screen=settings/ai-usage")
}

@Test func unknownModelSettingsSlugFallsBackToSafeAllowlistedSlug() async throws {
    let context = ProviderFailureContext(
        errorMessage: "Monthly spending limit reached.",
        providerName: "OpenRouter"
    )
    let result = try #require(
        await ProviderFailureDiagnostics.diagnose(context) { _, _ in
            ProviderFailureDiagnostics.RawReply(
                summary: "You hit your monthly cap.",
                settingsPage: "nonexistent/page",
                actionLabel: "Open spending limit now please for me"
            )
        })
    #expect(result.source == .appleFoundationModel)
    #expect(result.settingsSlug == "ai-usage/spending-limit")
    #expect(result.actionLabel == "Check spending limit")
    #expect(SettingsLinks.pages[result.settingsSlug] != nil)
}

@Test func unavailableOrThrowingModelFallsBackDeterministically() async throws {
    struct SimulatedFailure: Error {}

    let cases: [(ProviderFailureContext, String)] = [
        (ProviderFailureContext(isOffline: true), "connection"),
        (ProviderFailureContext(isOutOfReach: true), "connection"),
        (ProviderFailureContext(errorMessage: "Monthly budget exceeded"), "ai-usage/spending-limit"),
        (ProviderFailureContext(errorMessage: "Rate limit hit", usedUpAccounts: ["Claude"]), "ai-usage"),
        (ProviderFailureContext(failureAction: .signInOnComputer), "computer/setup"),
        (ProviderFailureContext(errorMessage: "API key rejected"), "ai-usage"),
    ]

    for (context, expectedSlug) in cases {
        let nilResult = try #require(await ProviderFailureDiagnostics.diagnose(context) { _, _ in nil })
        #expect(nilResult.source == .fallback)
        #expect(nilResult.settingsSlug == expectedSlug)
        #expect(nilResult.deepLink?.absoluteString == "life://open?screen=settings/\(expectedSlug)")

        let throwResult = try #require(
            await ProviderFailureDiagnostics.diagnose(context) { _, _ in throw SimulatedFailure() })
        #expect(throwResult.source == .fallback)
        #expect(throwResult.settingsSlug == expectedSlug)
    }
}

/// Only Life's own sign-in action proves a sign-out: an error's words, or an account to check, never do.
@Test func onlyAProvenSignOutAdvisesSigningIn() {
    let proven = ProviderFailureDiagnostics.fallback(for: ProviderFailureContext(failureAction: .signInOnComputer))
    // The refusal proves the past only: the words stay true once he has signed in again.
    #expect(proven.summary.contains("was signed out when you asked"))
    #expect(!proven.summary.contains("is signed out"))
    #expect(proven.summary.contains("Once you’re signed in on your computer, ask again."))
    #expect(proven.settingsSlug == "computer/setup")
    for context in [
        ProviderFailureContext(failureAction: .openAIAccounts),
        ProviderFailureContext(errorMessage: "The AI provider denied access. Check this account under AI accounts."),
        ProviderFailureContext(errorMessage: "Author service: sign in check timed out"),
    ] {
        let unproven = ProviderFailureDiagnostics.fallback(for: context)
        #expect(!unproven.summary.lowercased().contains("sign"))
    }
}

@Test func contextFactoryDetectsUsedUpAccountsAndMemoryAIAlerts() throws {
    let futureReset = "2026-12-27T00:00:00Z"
    let now = try #require(ISO8601DateFormatter().date(from: "2026-12-26T00:00:00Z"))
    let view = try settingsViewWithAI(
        memoryProvider: "Claude",
        memoryUsedPercent: 100,
        memoryResetsAt: futureReset,
        accountUsedPercent: 100
    )
    let context = ProviderFailureContext.from(
        settings: view,
        integrations: nil,
        isOutOfReach: false,
        now: now
    )
    #expect(context.hasProviderFailure)
    #expect(context.usedUpAccounts == ["Claude"])
    #expect(
        context.alerts.contains {
            if case .memoryAIStopped(.usedUp(let name, _)) = $0 { return name == "Claude" }
            return false
        })
    let fallback = ProviderFailureDiagnostics.fallback(for: context)
    #expect(fallback.settingsSlug == "ai-usage/memory")
    #expect(fallback.deepLink?.absoluteString == "life://open?screen=settings/ai-usage/memory")
}

/// The ask's own sign-in comes before a quota that did not stop it, Memory AI's included, and after a lost connection.
@Test func aSignInTheAskNeedsComesBeforeAnUnrelatedQuota() throws {
    let now = try #require(ISO8601DateFormatter().date(from: "2026-12-26T00:00:00Z"))
    let accountOnly = try settingsViewWithAI(accountUsedPercent: 100)
    let withMemory = try settingsViewWithAI(
        memoryUsedPercent: 100, memoryResetsAt: "2026-12-27T00:00:00Z", accountUsedPercent: 100)
    func slug(
        _ action: MainSessionFailureAction?, _ view: SettingsView, outOfReach: Bool = false, offline: Bool = false
    ) -> String {
        let context = ProviderFailureContext.from(
            errorMessage: action == nil ? nil : "Sign in to Codex, then ask again.", failureAction: action,
            settings: view, integrations: nil, isOutOfReach: outOfReach, isOffline: offline, now: now)
        #expect(context.usedUpAccounts == ["Claude"])
        return ProviderFailureDiagnostics.fallback(for: context).settingsSlug
    }
    for (view, quota) in [(accountOnly, "ai-usage"), (withMemory, "ai-usage/memory")] {
        #expect(slug(.signInOnComputer, view) == "computer/setup")
        #expect(slug(nil, view) == quota)
        #expect(slug(.openAgentsSettings, view) == quota)
        #expect(slug(.signInOnComputer, view, outOfReach: true) == "connection")
        #expect(slug(.signInOnComputer, view, outOfReach: true, offline: true) == "connection")
    }
}
