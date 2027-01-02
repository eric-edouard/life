import Foundation
import LifeThreadState
import LifeWire
import Testing

@Suite("Main session pill")
struct MainSessionPillTests {
    @Test func forecastAgesWithoutAnotherThreadRead() throws {
        let read = try ThreadRead.parsed(
            """
            {"items":[],"version":"test","mainSession":{"working":false,"compacting":false,
            "cache":{"state":"likely_warm","completedAt":"2026-12-24T11:58:00.000Z",
            "forecast":[{"minute":0,"state":"likely_warm"},{"minute":10,"state":"likely_cold"}]}}}
            """)
        let cache = try #require(read.mainSession?.cache)
        let now = try #require(cache.completedAt).addingTimeInterval(600)
        #expect(
            MainSessionPillPresentation.formatCache(
                cache, isWorking: false, isOutOfReach: false, now: now) == "Likely cold, 10m idle")
    }

    @Test func decodesMainSessionStatusAndUnknownCacheState() throws {
        let json = """
            {
              "items": [],
              "version": "v1",
              "mainSession": {
                "provider": "claudeAgent",
                "providerName": "Claude",
                "model": "Opus 4.7",
                "effort": "High",
                "compacting": false,
                "working": false,
                "context": { "usedTokens": 48000, "maxTokens": 200000, "autoCompactThreshold": 160000 },
                "cache": {
                  "state": "warm",
                  "expiresAt": "2026-12-24T12:10:00.000Z",
                  "ttlMs": 600000,
                  "completedAt": "2026-12-24T11:58:00.000Z",
                  "cachedPercent": 90
                }
              }
            }
            """
        let read = try ThreadRead.parsed(json)
        let session = try #require(read.mainSession)
        #expect(session.provider == "claudeAgent")
        #expect(session.providerName == "Claude")
        #expect(session.model == "Opus 4.7")
        #expect(session.effort == "High")
        #expect(session.compacting == false)
        #expect(session.context?.usedTokens == 48_000)
        #expect(session.context?.maxTokens == 200_000)
        #expect(session.cache?.state == .warm)
        #expect(session.cache?.cachedPercent == 90)

        let unknownJson = """
            {
              "items": [],
              "version": "v2",
              "mainSession": {
                "compacting": false,
                "working": false,
                "cache": { "state": "future_state" }
              }
            }
            """
        let unknownRead = try ThreadRead.parsed(unknownJson)
        #expect(unknownRead.mainSession?.cache?.state == .unknown)
    }

    @Test func presentationFormatsContextLiveExpiryOfflineAndCompacting() throws {
        let base = Date(timeIntervalSince1970: 1_798_113_600)  // 2026-12-24T12:00:00Z
        let expires = base.addingTimeInterval(10 * 60)
        let completed = base.addingTimeInterval(-2 * 60)
        let status = MainSessionStatus(
            provider: "claudeAgent",
            providerName: "Claude",
            model: "Opus 4.7",
            effort: "High",
            compacting: false,
            working: false,
            context: .init(usedTokens: 48_000, maxTokens: 200_000),
            cache: .init(state: .warm, expiresAt: expires, ttlMs: 600_000, completedAt: completed, cachedPercent: 90)
        )

        let idle = MainSessionPillPresentation(
            status: status, settings: nil, isCompacting: false, isWorking: false, isOutOfReach: false, now: base
        )
        #expect(idle.modelTitle == "Opus 4.7")
        #expect(idle.effort == "High")
        #expect(idle.voiceOverLabel == "Claude, Opus 4.7, High effort")
        #expect(idle.contextText == "48k / 200k")
        #expect(idle.context?.fraction == 0.24)
        #expect(idle.cacheText == "Warm, 10m left")
        #expect(idle.standing == "Warm, 10m left · 24% full")
        let unlimited = MainSessionPillPresentation(
            status: MainSessionStatus(context: .init(usedTokens: 48_000)), settings: nil, isCompacting: false,
            isWorking: false, isOutOfReach: false, now: base)
        #expect(unlimited.context?.share == "48k used")

        // Expiring threshold (<= 5m left for 10m TTL)
        let expiring = MainSessionPillPresentation(
            status: status, settings: nil, isCompacting: false, isWorking: false, isOutOfReach: false,
            now: base.addingTimeInterval(6 * 60)
        )
        #expect(expiring.cacheText == "Expiring, 4m left")

        // Expired at expiresAt
        let expired = MainSessionPillPresentation(
            status: status, settings: nil, isCompacting: false, isWorking: false, isOutOfReach: false,
            now: expires
        )
        #expect(expired.cacheText == "Expired, 12m idle")

        // Offline suppresses stale warm cache
        let offline = MainSessionPillPresentation(
            status: status, settings: nil, isCompacting: false, isWorking: false, isOutOfReach: true, now: base
        )
        #expect(offline.cacheText == "Offline")

        // Working suppresses stale warm cache
        let working = MainSessionPillPresentation(
            status: status, settings: nil, isCompacting: false, isWorking: true, isOutOfReach: false, now: base
        )
        #expect(working.cacheText == "Working")

        // Compacting overrides VoiceOver label
        let compacting = MainSessionPillPresentation(
            status: status, settings: nil, isCompacting: true, isWorking: true, isOutOfReach: false, now: base
        )
        #expect(compacting.isCompacting == true)
        #expect(compacting.voiceOverLabel == "Compacting conversation")

        // Missing usage keeps the label but has no invented reading.
        let unavailable = MainSessionPillPresentation(
            status: MainSessionStatus(provider: "codex", providerName: "Codex", model: "Synthetic"),
            settings: nil, isCompacting: false, isWorking: false, isOutOfReach: false, now: base
        )
        #expect(unavailable.contextText == "Unknown")
        #expect(unavailable.context == nil)
        #expect(unavailable.cacheText == "Unknown")

        // Auto-compaction threshold takes precedence over model maxTokens when T3 reports it.
        let compacted = MainSessionPillPresentation(
            status: MainSessionStatus(
                provider: "claudeAgent",
                providerName: "Claude",
                model: "Opus 5.6",
                context: .init(usedTokens: 154_000, maxTokens: 1_000_000, autoCompactThreshold: 400_000)
            ),
            settings: nil, isCompacting: false, isWorking: false, isOutOfReach: false, now: base
        )
        #expect(compacted.contextText == "154k / 400k")
        #expect(compacted.context?.fraction == 0.385)
    }

    @Test func pickerHidesSingleProviderTreatsPiFirstClassAndScalesGaugeByModelEfforts() throws {
        func choice(_ inst: String, _ acc: String, _ modelId: String, _ model: String, _ effort: String?) -> String {
            let effJson = effort.map { #","effort":"\#($0)""# } ?? ""
            let optJson = effort.map { #","options":[{"id":"effort","value":"\#($0.lowercased())"}]"# } ?? ""
            return """
                {"label":"\(acc) · \(model)",
                 "value":{"main":{"instanceId":"\(inst)","model":"\(modelId)"\(optJson)}},
                 "agent":{"account":"\(acc)","instanceId":"\(inst)","model":"\(model)","modelId":"\(modelId)"\(effJson)}}
                """
        }

        func settingsJson(value: String, choices: String) -> String {
            """
            {"sections":[],"plugins":[],"macSteps":[],"pairedApps":[],"settings":[{
              "key":"agentService.roleSelections","label":"Ask Life","section":"agents",
              "control":{"kind":"page"},"isChanged":false,"value":\(value),
              "choices":[\(choices)]
            }]}
            """
        }

        // Single linked provider -> no provider selector, 3 thinking levels -> High is 3/3 = 1.0.
        let singleJson = settingsJson(
            value: #"{"main":{"instanceId":"claudeAgent","model":"opus","options":[{"id":"effort","value":"high"}]}}"#,
            choices: """
                {"label":"Same as agents","value":null},
                \(choice("claudeAgent", "Claude", "opus", "Claude Opus 5.6", "Low")),
                \(choice("claudeAgent", "Claude", "opus", "Claude Opus 5.6", "Medium")),
                \(choice("claudeAgent", "Claude", "opus", "Claude Opus 5.6", "High")),
                \(choice("claudeAgent", "Claude", "sonnet", "Claude Sonnet 5.6", "High"))
                """
        )
        let singleView = try SettingsView.parsed(singleJson)
        let singlePicker = MainSessionPickerModel(status: nil, settings: singleView)
        #expect(singlePicker.providers.map(\.id) == ["claudeAgent"])
        #expect(singlePicker.showsProviderSelector == false)
        #expect(singlePicker.canSwitchModel == true)
        #expect(singlePicker.efforts.count == 3)
        #expect(singlePicker.efforts.map(\.fraction) == [1.0 / 3.0, 2.0 / 3.0, 1.0])
        #expect(singlePicker.currentEffortFraction == 1.0)
        // Switching to Sonnet preserves "High" effort.
        let toSonnet = try #require(singlePicker.settingValue(forModel: "sonnet", onAccount: "claudeAgent"))
        #expect(toSonnet == singleView.setting("agentService.roleSelections")?.choices?.last?.value)

        // Two linked providers including Pi -> shows provider selector and Pi is first-class.
        let multiJson = settingsJson(
            value: "null",
            choices: """
                {"label":"Same as agents","value":null},
                \(choice("claudeAgent", "Claude", "opus", "Claude Opus 5.6", "Medium")),
                \(choice("pi", "Pi", "openrouter/flash", "Gemini Flash", nil))
                """
        )
        let multiView = try SettingsView.parsed(multiJson)
        let multiPicker = MainSessionPickerModel(
            status: MainSessionStatus(provider: "pi", providerName: "Pi", model: "Gemini Flash"),
            settings: multiView
        )
        #expect(multiPicker.showsProviderSelector == true)
        #expect(multiPicker.providers.map(\.id) == ["claudeAgent", "pi"])
        #expect(multiPicker.providers.last?.driver == "pi")
        #expect(multiPicker.currentAccountId == "pi")
        #expect(multiPicker.efforts.isEmpty)
        #expect(multiPicker.currentEffortFraction == nil)

        // OpenRouter retention consent: unaccepted non-"nothing" model blocks direct save from the pill.
        let retentionJson = settingsJson(
            value: "null",
            choices: """
                {"label":"Pi · Retains","value":{"main":{"instanceId":"pi","model":"openrouter/retains"}},
                 "agent":{"account":"Pi","instanceId":"pi","model":"Retains","modelId":"openrouter/retains","openRouterModel":"retains","retention":"noPromise","isAccepted":false}},
                {"label":"Pi · Clean","value":{"main":{"instanceId":"pi","model":"openrouter/clean"}},
                 "agent":{"account":"Pi","instanceId":"pi","model":"Clean","modelId":"openrouter/clean","openRouterModel":"clean","retention":"nothing","isAccepted":false}},
                {"label":"Pi · Accepted","value":{"main":{"instanceId":"pi","model":"openrouter/accepted"}},
                 "agent":{"account":"Pi","instanceId":"pi","model":"Accepted","modelId":"openrouter/accepted","openRouterModel":"accepted","retention":"noPromise","isAccepted":true}}
                """
        )
        let retentionPicker = MainSessionPickerModel(status: nil, settings: try SettingsView.parsed(retentionJson))
        let piModels = retentionPicker.models(for: "pi")
        #expect(piModels.map(\.requiresRetentionConsent) == [true, false, false])
        #expect(retentionPicker.settingValue(forModel: "openrouter/retains", onAccount: "pi") == nil)
        #expect(retentionPicker.settingValue(forModel: "openrouter/clean", onAccount: "pi") != nil)
        #expect(retentionPicker.settingValue(forModel: "openrouter/accepted", onAccount: "pi") != nil)

        // Price-suffixed catalog names ("Claude Sonnet 5.6 · Mid list price") still match live status ("Claude Sonnet 5.6").
        let suffixedJson = settingsJson(
            value: "null",
            choices: """
                {"label":"Same as agents","value":null},
                \(choice("claudeAgent", "Claude", "opus", "Claude Opus 5.6 · High list price", "High")),
                \(choice("claudeAgent", "Claude", "sonnet", "Claude Sonnet 5.6 · Mid list price", "Low")),
                \(choice("claudeAgent", "Claude", "sonnet", "Claude Sonnet 5.6 · Mid list price", "High"))
                """
        )
        let suffixedPicker = MainSessionPickerModel(
            status: MainSessionStatus(
                provider: "claudeAgent", providerName: "Claude", model: "Claude Sonnet 5.6", effort: "Low"),
            settings: try SettingsView.parsed(suffixedJson)
        )
        #expect(suffixedPicker.currentModelId == "sonnet")
        #expect(suffixedPicker.efforts.count == 2)
        #expect(suffixedPicker.currentEffortFraction == 0.5)
    }

    @Test func firstConversationRequiresAvailableModelAndConfiguredMemoryAI() throws {
        let base = Date(timeIntervalSince1970: 1_760_000_000)

        // Deferred AI ("Set up later"): agentService off (no "agents" step), askLife Off, memory "Not set up".
        let deferred = try SettingsView.parsed(
            """
            {"sections":[],"settings":[],"setupSteps":[
              {"id":"ai","label":"AI","gain":"Life remembers","state":"needed","isSkippable":true}
            ],"aiOverview":{
              "at":"2026-12-21T22:30:00Z",
              "memory":{"provider":"Not set up","status":"Choose an AI account"},
              "askLife":{"effective":"Off","configured":"Not set up yet","setup":"needed","source":"unset"},
              "agents":{"effective":"Off","configured":"Not set up yet"}
            }}
            """)
        let cached = try ThreadRead.parsed(
            """
            {"items":[],"version":"test","mainSession":{"working":false,"compacting":false,"model":"Example Main","providerName":"Example","effort":"high"}}
            """)
        let session = try #require(cached.mainSession)
        #expect(!MainSessionPillPresentation.canStartFirstConversation(status: session, settings: nil))
        #expect(!MainSessionPillPresentation.canStartFirstConversation(status: session, settings: deferred))
        let deferredPill = MainSessionPillPresentation(
            status: nil, settings: deferred, isCompacting: false, isWorking: false, isOutOfReach: false, now: base)
        #expect(!deferredPill.hasKnownModel)
        #expect(deferredPill.modelTitle == "AI not set up")
        #expect(MainSessionPillPresentation.offTitle(nil) == nil)
        let stale = MainSessionPillPresentation(
            status: session, settings: deferred, isCompacting: false, isWorking: false, isOutOfReach: false, now: base)
        #expect(!stale.hasKnownModel)
        #expect(stale.voiceOverLabel == "AI not set up")
        #expect(stale.effortFraction == nil)
        #expect(!MainSessionPillPresentation.canStartFirstConversation(status: nil, settings: deferred))

        // No account fallback must not masquerade as a model name.
        let noAccount = try SettingsView.parsed(
            """
            {"sections":[],"settings":[],"aiOverview":{
              "at":"2026-12-21T22:30:00Z",
              "memory":{"provider":"Claude"},
              "askLife":{"effective":"No account","configured":"None","source":"unset","hasNoAccount":true},
              "agents":{"effective":"No account","configured":"None","hasNoAccount":true}
            }}
            """)
        let noAccountPill = MainSessionPillPresentation(
            status: nil, settings: noAccount, isCompacting: false, isWorking: false, isOutOfReach: false, now: base)
        #expect(!noAccountPill.hasKnownModel)
        #expect(!MainSessionPillPresentation.canStartFirstConversation(status: nil, settings: noAccount))

        // Ready model + done agents + configured Memory AI allows the setup interview.
        let ready = try SettingsView.parsed(
            """
            {"sections":[],"settings":[],"setupSteps":[
              {"id":"ai","label":"AI","gain":"Life remembers","state":"done","isSkippable":true},
              {"id":"agents","label":"Agents","gain":"Agents work","state":"done","isSkippable":true}
            ],"aiOverview":{
              "at":"2026-12-21T22:30:00Z",
              "memory":{"provider":"Claude"},
              "askLife":{"effective":"Claude · Claude Sonnet 5.6","configured":"Chosen","source":"custom"},
              "agents":{"effective":"Claude · Claude Opus 5.6","configured":"Chosen"}
            }}
            """)
        #expect(MainSessionPillPresentation.canStartFirstConversation(status: nil, settings: ready))
        #expect(
            !MainSessionPillPresentation.canStartFirstConversation(status: nil, settings: ready, isOutOfReach: true))
    }
}
