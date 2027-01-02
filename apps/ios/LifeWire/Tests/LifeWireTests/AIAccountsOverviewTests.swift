import Foundation
import Testing
import Wire
@testable import LifeWire

struct AIAccountsOverviewTests {
    @Test func settingsViewDecodesTimestampedAIOverviewAndUnknownFutureEnums() throws {
        let json = """
            {
              "sections": [{"id": "ai", "title": "AI"}, {"id": "agents", "title": "Agents"}],
              "settings": [],
              "aiOverview": {
                "at": "2026-12-21T22:30:00.000Z",
                "choicesAt": "2026-12-21T22:29:00.000Z",
                "memory": {
                  "provider": "Codex",
                  "status": "82% used, paused until tomorrow at 02:15",
                  "isPausedReserve": true
                },
                "askLife": {
                  "effective": "Codex · GPT-6.3-Astra",
                  "configured": "Follows Agents run on",
                  "source": "inherited_agents",
                  "status": "Codex reached its 5-hour limit until tomorrow at 02:15.",
                  "switch": {
                    "status": "failed",
                    "target": "Claude",
                    "reason": "Claude can't run on your Mac right now."
                  }
                },
                "agents": {
                  "effective": "Claude · Claude Opus 5.5",
                  "configured": "Chosen by you"
                },
                "backup": "Claude · Claude Sonnet 5.5"
              }
            }
            """
        let decoded = try JSONDecoder.wire.decode(SettingsView.self, from: Data(json.utf8))
        let overview = try #require(decoded.aiOverview)
        #expect(overview.at == "2026-12-21T22:30:00.000Z")
        #expect(overview.choicesAt == "2026-12-21T22:29:00.000Z")
        #expect(overview.memory.provider == "Codex")
        #expect(overview.memory.isPausedReserve == true)
        #expect(overview.askLife.effective == "Codex · GPT-6.3-Astra")
        #expect(overview.askLife.source == .inheritedAgents)
        #expect(overview.askLife.switch?.status == .failed)
        #expect(overview.askLife.switch?.target == "Claude")
        #expect(overview.agents.effective == "Claude · Claude Opus 5.5")
        #expect(overview.backup == "Claude · Claude Sonnet 5.5")

        // Future enum values stay unknown-tolerant.
        let future = """
            {
              "sections": [],
              "settings": [],
              "aiOverview": {
                "at": "2026-12-21T22:30:00.000Z",
                "memory": {"provider": "OpenRouter"},
                "askLife": {
                  "effective": "No account",
                  "configured": "Future source",
                  "source": "future_source",
                  "hasNoAccount": true,
                  "switch": {"status": "future_status", "target": "Claude", "reason": "Later"}
                },
                "agents": {"effective": "No account", "configured": "Memory only", "hasNoAccount": true}
              }
            }
            """
        let futureDecoded = try JSONDecoder.wire.decode(SettingsView.self, from: Data(future.utf8))
        let futureOverview = try #require(futureDecoded.aiOverview)
        #expect(futureOverview.askLife.source == .unknown)
        #expect(futureOverview.askLife.switch?.status == .unknown)
        #expect(futureOverview.askLife.hasNoAccount == true)
    }

    @Test func threadEntryDecodesClassifiedFailureActionAndFutureValues() throws {
        for (raw, expected) in [
            ("open_agents_settings", MainSessionFailureAction.openAgentsSettings),
            ("open_ai_accounts", .openAIAccounts),
            ("sign_in_on_computer", .signInOnComputer),
            ("future_action", .unknown),
        ] {
            let json = """
                {
                  "id": 7,
                  "at": "2026-12-21T22:30:00Z",
                  "words": "Check my day",
                  "error": "DeepSeek covers memory only. Choose an account for Ask Life.",
                  "failureAction": "\(raw)",
                  "handed": [],
                  "refs": [],
                  "reactions": []
                }
                """
            let entry = try JSONDecoder.wire.decode(ThreadWireEntry.self, from: Data(json.utf8))
            #expect(entry.failureAction == expected)
        }
    }

    @Test func aFailedAskSignsInHereOnlyForAnAccountKnownMissing() {
        for missing in [MacStep.Status.needed, .broken] {
            #expect(FailedAskAccountStep(missing, wasMissing: false) == .signInHere)
            #expect(FailedAskAccountStep(missing, wasMissing: true) == .signInHere)
        }
        for other in [MacStep.Status.unknown, .waiting, nil] {
            #expect(FailedAskAccountStep(other, wasMissing: false) == .atComputer)
            #expect(FailedAskAccountStep(other, wasMissing: true) == .atComputer)
        }
        #expect(FailedAskAccountStep(.done, wasMissing: false) == .atComputer)
        #expect(FailedAskAccountStep(.done, wasMissing: true) == .repaired)
    }

    @Test func memoryConfiguredProviderExcludesDeferredNotSetUp() throws {
        func memory(_ provider: String) throws -> AIAccountsOverview.Memory {
            let json = """
                {"sections":[],"settings":[],"aiOverview":{
                  "at":"2026-12-21T22:30:00Z",
                  "memory":{"provider":"\(provider)"},
                  "askLife":{"effective":"Off","configured":"Off","source":"unset"},
                  "agents":{"effective":"Off","configured":"Off"}
                }}
                """
            return try #require(
                try JSONDecoder.wire.decode(SettingsView.self, from: Data(json.utf8)).aiOverview?.memory)
        }
        #expect(try memory("Claude").configuredProvider == "Claude")
        #expect(try memory("Not set up").configuredProvider == nil)
        #expect(try memory("not set up").configuredProvider == nil)
        #expect(try memory("  ").configuredProvider == nil)
    }
}
