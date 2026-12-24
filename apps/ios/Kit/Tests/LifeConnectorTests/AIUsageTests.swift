import Foundation
import LifeWire
import Testing
import Wire

@testable import LifeNavigation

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
        SettingsMap.memoryAI, SettingsMap.agentAI, SettingsMap.askLifeAI, SettingsMap.spendingLimit,
        SettingsMap.limits[1],
    ]
    let rows = keys.map { #"{"key":"\#($0)","label":"","section":"ai","value":1,"isChanged":false}"# }
    let text = #"{"sections":[{"id":"ai","title":"AI"}],"settings":[\#(rows.joined(separator: ","))]}"#
    let view = try JSONDecoder.json().decode(SettingsView.self, from: Data(text.utf8))
    #expect(SettingsMap.place(of: keys[0], in: view)?.path == [.area(.aiUsage), .ai(.memory)])
    #expect(SettingsMap.place(of: keys[1], in: view) == .init(path: [.area(.aiUsage), .ai(.agents)], setting: nil))
    #expect(SettingsMap.place(of: keys[2], in: view) == .init(path: [.area(.aiUsage), .ai(.agents)], setting: nil))
    #expect(SettingsMap.place(of: keys[3], in: view)?.path == [.area(.aiUsage), .ai(.spendingLimit)])
    let limit = SettingsMap.place(of: keys[4], in: view)
    #expect(limit?.path == [.area(.aiUsage), .more(.aiUsage), .ai(.limits)] && limit?.setting == keys[4])
    #expect(SettingsMap.place(of: "ai", in: view)?.path == [.area(.aiUsage)])
}

@Test func agentModelSummaryExplainsInheritanceTimingAndResolvedModels() throws {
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
    #expect(!inherited.askLifeInheritance.localizedCaseInsensitiveContains("Same as agents"))
    #expect(inherited.askLifeInheritance.contains("Follows Agents"))
    #expect(inherited.askLifeTiming.contains("next message"))
    #expect(inherited.agentsCaption?.contains("Ask Life") == true)
    #expect(inherited.rowSummary == "Claude, Big, High")

    let offJSON = inheritedJson.replacing(
        #""agents":{"effective":"Claude · Big · High""#, with: #""agents":{"effective":"Off""#)
    let off = AgentModelSummary(settings: try JSONDecoder.wire.decode(SettingsView.self, from: Data(offJSON.utf8)))
    #expect(off.agentsCaption == nil)
    #expect(off.askLifeInheritance.isEmpty)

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

@Test func thinkingDepthUnwrapsAskLifeMainSelection() throws {
    let choices = try choices()
    let high = choices[1].value
    let low = choices[2].value
    let askHigh = ThinkingDepth(AISelection.forAskLife(high), in: choices)
    let askLow = ThinkingDepth(AISelection.forAskLife(low), in: choices)
    #expect(askHigh.isSet && askLow.isSet)
    #expect(askHigh.full > askLow.full)
}

@Test func whatAnAccountKeepsIsSaidOnlyWhereLifeKnows() {
    #expect(["openrouter", "allmodels"].map { AccountTerms($0).dataKept } == ["None", "None"])
    #expect(["claude", "codex", "claudeAgent"].allSatisfy { AccountTerms($0).dataKept == "Set by your plan" })
    #expect([nil, "pi", "other"].allSatisfy { AccountTerms($0).dataKept == "Unknown" })
}
