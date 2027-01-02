import Foundation
import LifeWire
import Testing
import Wire

@testable import LifeNavigation
@testable import LifeSettingsMeta

private let noon = Date(timeIntervalSince1970: 1_797_854_400)  // 21 December 2026, 12:00 in London

private var london: Calendar {
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = TimeZone(identifier: "Europe/London")!
    calendar.locale = Locale(identifier: "en_GB")
    return calendar
}

private func overview(claude used: Int, spare: String, backup: String? = nil) throws -> AIAccountsOverview {
    let text = """
        {"at":"2026-12-21T12:00:00Z","memory":{"provider":"OpenRouter"},\(backup.map { #""backup":"\#($0)","# } ?? "")
         "askLife":{"effective":"Claude · Big","configured":"","source":"custom","instanceId":"a"},
         "agents":{"effective":"Claude · Big","configured":"","instanceId":"a"},
         "accounts":[
          {"instanceId":"a","driver":"claudeAgent","label":"Claude","checkedAt":"2026-12-21T12:00:00Z","windows":[
            {"id":"w","kind":"session","label":"Session","resetsAt":"2026-12-21T18:00:00Z","usedPercent":\(used)}]},
          {"instanceId":"b","driver":"codex","label":"ChatGPT","checkedAt":"2026-12-21T12:00:00Z","windows":[
            {"id":"w","kind":"session","label":"Session"\(spare)}]}]}
        """
    return try JSONDecoder.wire.decode(AIAccountsOverview.self, from: Data(text.utf8))
}

private func choices() throws -> [Setting.Choice] {
    let text = """
        [{"label":"None","value":null},
         {"label":"","value":{"instanceId":"a","model":"big-1","options":[{"id":"effort","value":"high"}]},
          "agent":{"account":"Claude","instanceId":"a","model":"Big","modelId":"big-1","effort":"High"}},
         {"label":"","value":{"instanceId":"a","model":"big-1","options":[{"id":"effort","value":"low"}]},
          "agent":{"account":"Claude","instanceId":"a","model":"Big","modelId":"big-1","effort":"Low"}},
         {"label":"","value":{"instanceId":"b","model":"other"},
          "agent":{"account":"ChatGPT","instanceId":"b","model":"Other","modelId":"other"}}]
        """
    return try JSONDecoder.wire.decode([Setting.Choice].self, from: Data(text.utf8))
}

@Test func aUsedUpAccountOffersOnlyOneKnownToHaveRoom() throws {
    let choices = try choices()
    let known = try overview(claude: 100, spare: #","usedPercent":12"#)
    let shares = AccountShare.of(known, spending: nil, choices: choices)
    #expect(shares.map(\.figure.words) == ["Unknown", "Used up"], "one account's usage says nothing of another's")
    #expect(shares[1].jobWords == "Ask Life and agents")
    #expect(shares[1].foot(now: noon, calendar: london)?.hasPrefix("Resets at 18") == true)
    #expect(AccountShare.offer(shares, in: known, choices: choices)?.id == "b")
    #expect(AccountShare.offer(shares, in: known, choices: []) == nil, "never one T3 doesn't list")
    #expect(AccountShare.paused(shares, in: known) == "Ask Life and agents are paused.")

    let unread = try overview(claude: 100, spare: "")
    let dry = AccountShare.of(unread, spending: nil, choices: choices)
    #expect(AccountShare.offer(dry, in: unread, choices: choices) == nil, "unknown is never room")

    let open = try overview(claude: 38, spare: "")
    let fine = AccountShare.of(open, spending: nil, choices: choices)
    #expect(fine[1].figure.words == "62%" && AccountShare.paused(fine, in: open) == nil)
    #expect(AccountShare.offer(fine, in: open, choices: choices) == nil)
}

@Test func aMonthAddsUpWhatWasChargedAndUnknownStaysUnknown() throws {
    let spending = try JSONDecoder.wire.decode(
        ModelSpending.self,
        from: Data(
            """
            {"byKind":[{"kind":"night","tokens":18000000},{"kind":"daytime","tokens":3000000},{"kind":"agents"}],
             "days":[{"day":"2026-12-03","meteredUsageCost":{"amount":2,"currency":"USD"}},
                     {"day":"2026-12-01","meteredUsageCost":{"amount":1,"currency":"USD"}}],
             "month":{"amount":3,"currency":"USD"}}
            """.utf8))
    let month = AIMonth(start: noon, spending: spending)
    #expect(month.memory == 21_000_000 && month.agents == nil)
    #expect(AIMonth.words(month.memory) == "21 million tokens" && AIMonth.words(nil) == "Unknown")
    #expect(AIMonth.key(noon, calendar: london) == "2026-12")
    let unread = AIMonth(start: noon.addingTimeInterval(-40 * 86_400), spending: nil)
    #expect(AIMonth.shown([month, unread]) == [month], "months before the first use are left out")

    let spent = try #require(MonthSpending(spending, now: noon, calendar: london))
    #expect(spent.points.map(\.total) == [1, 3] && spent.points.map(\.day) == [1, 3])
    #expect(spent.today == 21 && spent.days == 31 && spent.end == nil)
    #expect(MonthSpending(nil, now: noon, calendar: london) == nil)
}

@Test func aLimitTakesAnyAmountAndItsStepsStayInRange() {
    #expect(SpendingLimits.amounts(with: nil) == [10, 20, 40])
    #expect(SpendingLimits.amounts(with: 25) == [10, 25, 40])
    #expect(SpendingLimits.typed("$12.5") == 12.5 && SpendingLimits.typed("lots") == nil)
    #expect(SpendingLimits.step(1, up: false, in: 0.1...100) == 0.9)
    #expect(SpendingLimits.step(0.1, up: false, in: 0.1...100) == 0.1)
    #expect(SpendingLimits.step(2, up: true, in: 0.1...100) == 3)
    #expect(SpendingLimits.step(60, up: true, in: 0...1440) == 75)
    #expect(SpendingLimits.step(10, up: true, in: 1...10) == 10)
    #expect(SpendingLimits.isCounting(providers: ["claude", nil], spending: nil) == nil)
    #expect(SpendingLimits.isCounting(providers: ["openrouter"], spending: nil) == true)
    #expect(SpendingLimits.words(spent: 5.8, limit: nil) == "Unknown")
}

@Test func aModelChoiceKeepsWhatHeLeftOpen() throws {
    let choices = try choices()
    let high = choices[1].value
    #expect(AISelection(high)?.words(in: choices) == "Claude, Big, high effort")
    #expect(AISelection(AISelection.account("a"))?.words(in: choices, withAccount: false) == "Default model")

    var menu = AgentMenu(choices: choices, stored: AISelection.account("a"))
    #expect(menu.account == "a" && menu.model == nil && menu.draft == AISelection.account("a"))
    menu.chooseModel("big-1")
    #expect(menu.draft == .record(["instanceId": .string("a"), "model": .string("big-1")]))
    menu.chooseEffort(high)
    #expect(menu.draft == high)
    menu.chooseDefaultModel(of: "b")
    #expect(menu.draft == AISelection.account("b"))
    #expect(AISelection(AISelection.forAskLife(high)) == AISelection(high))
    #expect(AISelection.forAskLife(.null) == .null)

    let defaults = AccountDefaults(.record(["b": .record(["model": .string("other")])]))
    guard case .record(let both) = defaults.setting("a", to: high) else { throw CancellationError() }
    #expect(both.keys.sorted() == ["a", "b"], "another account's start is kept")
    #expect(defaults.selection(of: "b") == choices[3].value)
    #expect(defaults.setting("b", to: AISelection.account("b")) == .null)
}

@Test func everyAIUsageSettingOpensItsOwnPage() throws {
    let keys = [
        SettingsMap.memoryAI, SettingsMap.agentAI, SettingsMap.askLifeAI, SettingsMap.agentAccess,
        SettingsMap.spendingLimit, SettingsMap.limits[1],
    ]
    let rows = keys.map { #"{"key":"\#($0)","label":"","section":"ai","value":1,"isChanged":false}"# }
    let text = #"{"sections":[{"id":"ai","title":"AI"}],"settings":[\#(rows.joined(separator: ","))]}"#
    let view = try JSONDecoder.json().decode(SettingsView.self, from: Data(text.utf8))
    #expect(SettingsMap.place(of: keys[0], in: view)?.path == [.area(.aiUsage), .ai(.memory)])
    #expect(SettingsMap.place(of: keys[1], in: view) == .init(path: [.area(.aiUsage), .ai(.agents)], setting: nil))
    #expect(SettingsMap.place(of: keys[2], in: view) == .init(path: [.area(.aiUsage), .ai(.agents)], setting: nil))
    #expect(
        SettingsMap.place(of: keys[3], in: view)
            == .init(path: [.area(.aiUsage), .ai(.agents)], setting: SettingsMap.agentAccess))
    #expect(SettingsMap.place(of: keys[4], in: view)?.path == [.area(.aiUsage), .ai(.spendingLimit)])
    let limit = SettingsMap.place(of: keys[5], in: view)
    #expect(limit?.path == [.area(.aiUsage), .more(.aiUsage), .ai(.limits)] && limit?.setting == keys[5])
    #expect(SettingsMap.place(of: "ai", in: view)?.path == [.area(.aiUsage)])
}

@Test func runtimeApprovalCardCanContinueOnlyWhenOutdatedAndNotContinued() throws {
    func decode(_ state: String, isOpen: Bool, continuedAt: String? = nil) throws -> RequestThreadItem {
        let continued = continuedAt.map { #","continuedAt":"\#($0)""# } ?? ""
        let json = """
            {
              "ref":"req_rt_1",
              "state":"\(state)",
              "isOpen":\(isOpen),
              "requestForOwner":{
                "ref":"req_rt_1",
                "cardVersion":"v1",
                "group":"agent question",
                "title":"Run this command?",
                "question":"Run ls",
                "asker":"agent",
                "options":[{"id":"allow","label":"Allow"}],
                "clips":[],
                "likelyPeople":[],
                "links":[],
                "runtimeApproval":{"threadId":"t1","requestId":"r1","source":"ask_life"}\(continued)
              }
            }
            """
        return try JSONDecoder.wire.decode(RequestThreadItem.self, from: Data(json.utf8))
    }

    let outdated = try decode("outdated", isOpen: false)
    #expect(outdated.asked?.runtimeApproval?.requestId == "r1")
    #expect(outdated.canContinueRuntimeApproval == true)

    let continued = try decode("outdated", isOpen: false, continuedAt: "2027-01-02T12:00:00Z")
    #expect(continued.canContinueRuntimeApproval == false)

    let open = try decode("needs_you", isOpen: true)
    #expect(open.canContinueRuntimeApproval == false)

    let settled = try decode("settled", isOpen: false)
    #expect(settled.canContinueRuntimeApproval == false)
}

@Test func agentModelSummaryResolvesWhatRunsAndSwitches() throws {
    let inheritedJson = """
        {"sections":[{"id":"agents","title":"Agents"}],
         "settings":[
           {"key":"agentService.defaultSelection","label":"Agent AI","section":"agents",
            "value":{"instanceId":"a","model":"big-1","options":[{"id":"effort","value":"high"}]},"isChanged":true},
           {"key":"agentService.roleSelections","label":"Ask Life AI","section":"agents",
            "value":null,"isChanged":false}
         ],
         "aiOverview":{
           "at":"2026-12-21T12:00:00Z","memory":{"provider":"OpenRouter"},
           "askLife":{"effective":"Claude · Big · High","configured":"Same as agents","source":"inherited_agents","instanceId":"a"},
           "agents":{"effective":"Claude · Big · High","configured":"Chosen by you","instanceId":"a"}
         }}
        """
    let inheritedView = try JSONDecoder.wire.decode(SettingsView.self, from: Data(inheritedJson.utf8))
    let inherited = AgentModelSummary(settings: inheritedView)
    #expect(inherited.askLifeResolved == "Claude, Big, High")
    #expect(inherited.agentsResolved == "Claude, Big, High")
    #expect(inherited.isAskLifeCustom == false)
    #expect(inherited.rowSummary == "Claude, Big, High")

    let liveSession = try JSONDecoder.wire.decode(
        MainSessionStatus.self,
        from: Data(
            """
            {"working":false,"compacting":false,"provider":"claudeAgent","providerName":"Claude",
             "model":"Opus 4.7","effort":"High",
             "pendingSwitch":{"status":"pending","target":"ChatGPT · GPT-5","reason":"waiting for next turn"}}
            """.utf8))
    let live = AgentModelSummary(settings: inheritedView, mainSession: liveSession)
    #expect(live.askLifeResolved == "Claude, Opus 4.7, high effort")
    #expect(
        live.askLifeSwitchNote
            == .init(text: "Switching to ChatGPT · GPT-5 on your next message: waiting for next turn", isFailed: false))

    let customJson = """
        {"sections":[{"id":"agents","title":"Agents"}],
         "settings":[
           {"key":"agentService.defaultSelection","label":"Agent AI","section":"agents",
            "value":{"instanceId":"a","model":"big-1"},"isChanged":true},
           {"key":"agentService.roleSelections","label":"Ask Life AI","section":"agents",
            "value":{"main":{"instanceId":"b","model":"other"}},"isChanged":true}
         ],
         "aiOverview":{
           "at":"2026-12-21T12:00:00Z","memory":{"provider":"OpenRouter"},
           "askLife":{"effective":"ChatGPT · Other","configured":"Chosen by you","source":"custom","instanceId":"b",
             "switch":{"status":"failed","target":"ChatGPT · Other","reason":"account signed out"}},
           "agents":{"effective":"Claude · Big","configured":"Chosen by you","instanceId":"a"}
         }}
        """
    let customView = try JSONDecoder.wire.decode(SettingsView.self, from: Data(customJson.utf8))
    let custom = AgentModelSummary(settings: customView)
    #expect(custom.isAskLifeCustom == true)
    #expect(custom.askLifeResolved == "ChatGPT, Other")
    #expect(custom.agentsResolved == "Claude, Big")
    #expect(
        custom.askLifeSwitchNote
            == .init(text: "Could not switch to ChatGPT · Other: account signed out", isFailed: true))
    #expect(custom.rowSummary == "Claude, Big. Ask Life: ChatGPT, Other")
}

@Test func whatAnAccountKeepsIsSaidOnlyWhereLifeKnows() {
    let policy = OpenRouterPickerCatalog.retentionCopy(for: .nothing)
    #expect(policy.title == "Not normally stored")
    #expect(policy.body.contains("flagged as possible child sexual abuse material"))
    #expect(OpenRouterPickerCatalog.pictureSpoken(for: .nothing)?.contains("aren’t normally stored") == true)
    #expect(AccountTerms("openrouter", openRouterRetention: .nothing).dataKept == "Not normally stored")
    #expect(AccountTerms("openrouter", openRouterRetention: .flagged).dataKept == "May keep a copy")
    #expect(AccountTerms("openrouter", openRouterRetention: .noPromise).dataKept == "May keep a copy")
    #expect(AccountTerms("openrouter", openRouterRetention: .unknown).dataKept == "Unknown")
    #expect(AccountTerms("openrouter").dataKept == "Unknown")
    #expect(AccountTerms("pi", openRouterRetention: .nothing).dataKept == "Not normally stored")
    #expect(AccountTerms("pi", openRouterRetention: .flagged).dataKept == "May keep a copy")
    #expect(["claude", "codex", "claudeAgent"].allSatisfy { AccountTerms($0).dataKept == "Set by your plan" })
    #expect([nil, "pi", "other"].allSatisfy { AccountTerms($0).dataKept == "Unknown" })
}

@Test func openRouterCatalogDecodesMissingFieldsAsUnknownAndFalse() throws {
    let json = """
        {"sections":[],"settings":[],
         "openRouterModels":[
           {"id":"deepseek/flash","name":"DeepSeek V4.1 Flash","maker":"DeepSeek","tier":"tested",
            "priceMultiple":1,"inputPerM":0.1,"outputPerM":0.2,"contextLength":128000,
            "hostCount":2,"hosts":["A","B"],"isRecommended":true,"retention":"nothing","isAccepted":false},
           {"id":"anthropic/opus","name":"Claude Opus 5.6","maker":"Anthropic","tier":"strong",
            "priceMultiple":200,"inputPerM":15,"outputPerM":75,"contextLength":200000,
            "hostCount":1,"hosts":["Anthropic"],"isRecommended":false,"retention":"noPromise","isAccepted":true},
           {"id":"legacy/model","name":"Legacy Model","maker":"Legacy","tier":"good",
            "priceMultiple":5,"inputPerM":1,"outputPerM":2,"contextLength":64000,
            "hostCount":1,"hosts":["X"],"isRecommended":false},
           {"id":"future/model","name":"Future Model","maker":"Future","tier":"good",
            "priceMultiple":5,"inputPerM":1,"outputPerM":2,"contextLength":64000,
            "hostCount":1,"hosts":["X"],"isRecommended":false,"retention":"some_new_value"}
         ],
         "openRouterPauses":[
           {"use":"memory","model":"anthropic/opus","name":"Claude Opus 5.6","reason":"retention"},
           {"use":"agents","model":"google/neon","name":"Gemini 4 Neon","reason":"unchecked"}
         ]}
        """
    let view = try JSONDecoder.wire.decode(SettingsView.self, from: Data(json.utf8))
    let models = try #require(view.openRouterModels)
    #expect(models[0].retention == .nothing && models[0].isAccepted == false)
    #expect(models[1].retention == .noPromise && models[1].isAccepted == true)
    #expect(models[2].retention == .unknown && models[2].isAccepted == false)
    #expect(models[3].retention == .unknown && models[3].isAccepted == false)

    let pauses = try #require(view.openRouterPauses)
    #expect(pauses.count == 2)
    #expect(view.openRouterPause(for: .memory)?.reason == .retention)
    #expect(view.openRouterPause(for: .agents)?.reason == .unchecked)
}

@Test func settingChangeRequestEncodesAcceptsRetentionOnlyWhenProvided() throws {
    let without =
        try JSONSerialization.jsonObject(
            with: JSONEncoder().encode(
                SettingChangeRequest(key: "openrouter.model", value: .string("deepseek/flash"), confirmed: false))
        ) as? [String: Any]
    #expect(without?["acceptsRetention"] == nil)

    let with =
        try JSONSerialization.jsonObject(
            with: JSONEncoder().encode(
                SettingChangeRequest(
                    key: "openrouter.model", value: .string("anthropic/opus"), confirmed: true,
                    acceptsRetention: "anthropic/opus"))
        ) as? [String: Any]
    #expect(with?["acceptsRetention"] as? String == "anthropic/opus")
    #expect(with?["confirmed"] as? Bool == true)
}

@Test func openRouterDefaultRecommendationRequiresVerifiedRetention() {
    #expect(OpenRouterPickerCatalog.defaultHeading(.nothing) == "Recommended")
    for state in [OpenRouterRetention.flagged, .noPromise, .unknown] {
        #expect(OpenRouterPickerCatalog.defaultHeading(state) == "Default")
    }
    for (ratio, words) in [
        (0.9, "Cheaper than default"), (0.95, "Same price as default"), (1.05, "Same price as default"),
    ] {
        let other = OpenRouterPickerModel(
            savedId: "a/b", catalogId: "a/b", name: "A", maker: "M", tier: "strong", priceMultiple: ratio)
        #expect(OpenRouterPickerCatalog.priceLine(other) == words)
        #expect(OpenRouterPickerCatalog.detailPriceLine(other) == words)
    }
}

@Test func openRouterPickerOrdersNothingFirstAndPicksBestAlternative() {
    let opus = OpenRouterPickerModel(
        savedId: "anthropic/opus", catalogId: "anthropic/opus", name: "Claude Opus 5.6", maker: "Anthropic",
        tier: "strong", priceMultiple: 200, retention: .noPromise)
    let sonnet = OpenRouterPickerModel(
        savedId: "anthropic/sonnet", catalogId: "anthropic/sonnet", name: "Claude Sonnet 5.6", maker: "Anthropic",
        tier: "strong", priceMultiple: 100, retention: .nothing)
    let glm = OpenRouterPickerModel(
        savedId: "zai/glm", catalogId: "zai/glm", name: "GLM 5.4", maker: "Z.ai",
        tier: "strong", priceMultiple: 54, retention: .nothing)
    let qwen = OpenRouterPickerModel(
        savedId: "qwen/max", catalogId: "qwen/max", name: "Qwen4 Max", maker: "Qwen",
        tier: "strong", priceMultiple: 53, retention: .noPromise)
    let neon = OpenRouterPickerModel(
        savedId: "google/neon", catalogId: "google/neon", name: "Gemini 4 Neon", maker: "Google",
        tier: "strong", priceMultiple: 150, retention: .flagged)
    let lightFlagged = OpenRouterPickerModel(
        savedId: "other/light", catalogId: "other/light", name: "Light X", maker: "Other",
        tier: "light", priceMultiple: 2, retention: .flagged)

    let ordered = OpenRouterPickerCatalog.orderedForGroup([opus, glm, neon, sonnet])
    #expect(ordered.map(\.id) == ["zai/glm", "anthropic/sonnet", "google/neon", "anthropic/opus"])

    let all = [opus, sonnet, glm, qwen, neon, lightFlagged]
    // Same maker first for Opus -> Sonnet.
    #expect(OpenRouterPickerCatalog.alternative(for: opus, in: all)?.id == "anthropic/sonnet")
    // Different maker -> nearest price in same tier: Neon (150) -> Sonnet (100), Qwen (53) -> GLM (54).
    #expect(OpenRouterPickerCatalog.alternative(for: neon, in: all)?.id == "anthropic/sonnet")
    #expect(OpenRouterPickerCatalog.alternative(for: qwen, in: all)?.id == "zai/glm")
    // No same-tier zero-retention model -> nil.
    #expect(OpenRouterPickerCatalog.alternative(for: lightFlagged, in: all) == nil)
    // Already reports no routine storage -> nil.
    #expect(OpenRouterPickerCatalog.alternative(for: sonnet, in: all) == nil)
}

@Test func openRouterAgentModelsNeverInventSlugsAndKeepMissingModelWithUnknown() {
    let catalog = [
        OpenRouterCatalogModel(
            id: "deepseek/flash", name: "DeepSeek V4.1 Flash", maker: "DeepSeek", tier: "tested",
            priceMultiple: 1, isRecommended: true, retention: .nothing),
        OpenRouterCatalogModel(
            id: "anthropic/opus", name: "Claude Opus 5.6", maker: "Anthropic", tier: "strong",
            priceMultiple: 200, retention: .noPromise),
    ]
    let options = [
        Setting.AgentOption(
            account: "OpenRouter", instanceId: "pi", model: "Claude Opus 5.6", modelId: "t3/opus-slug",
            openRouterModel: "anthropic/opus", retention: .noPromise, isAccepted: false)
    ]
    let listed = OpenRouterPickerCatalog.agentModels(from: options, catalog: catalog, currentId: "t3/missing-model")
    #expect(listed.map(\.savedId) == ["t3/opus-slug", "t3/missing-model"])
    #expect(listed[0].catalogId == "anthropic/opus")
    #expect(listed[0].acceptsRetentionId == "anthropic/opus")
    #expect(listed[1].name == "t3/missing-model")
    #expect(listed[1].retention == .unknown)
    #expect(listed[1].acceptsRetentionId == nil)
}

@Test func openRouterRetentionResolvesPrefixedAgentModelId() throws {
    let json = """
        {"sections":[],"settings":[
          {"key":"agentService.defaultSelection","section":"agents","label":"Agent AI","isChanged":false,
           "value":{"instanceId":"pi","model":"openrouter/deepseek/flash"},
           "choices":[
             {"value":{"instanceId":"pi","model":"openrouter/deepseek/flash"},"label":"Flash",
              "agent":{"account":"OpenRouter","instanceId":"pi","model":"DeepSeek V4.1 Flash",
                       "modelId":"openrouter/deepseek/flash"}}
           ]}
        ],
        "openRouterModels":[
          {"id":"deepseek/flash","name":"DeepSeek V4.1 Flash","maker":"DeepSeek","tier":"tested",
           "priceMultiple":1,"inputPerM":0.1,"outputPerM":0.2,"contextLength":128000,
           "hostCount":2,"hosts":["A","B"],"isRecommended":true,"retention":"nothing","isAccepted":false}
        ]}
        """
    let view = try JSONDecoder.wire.decode(SettingsView.self, from: Data(json.utf8))
    #expect(view.openRouterRetention(for: .agents) == .nothing)
}
