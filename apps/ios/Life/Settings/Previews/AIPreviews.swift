import LifeSettingsMeta

#if DEBUG
    import LifeNavigation
    import LifeSettingsMeta
    import LifeReadState
    import LifeUI
    import LifeWire
    import SwiftUI
    import Wire

    /// Made-up AI usage for the previews, decoded as Life's own answers are.
    enum AIPreview {
        enum State { case normal, usedUp, bothUsedUp, long, unknown, empty, paused, pausedUnchecked }

        static func page<Page: View>(_ state: State, @ViewBuilder _ page: () -> Page) -> some View {
            let life = life(state)
            return page().inPreviewStack().stores(in: life).environment(life).environment(OutsideThreadDoor())
        }

        static func showing<Sheet: View>(_ state: State, @ViewBuilder _ sheet: () -> Sheet) -> some View {
            let life = life(state)
            return sheet().background(Palette.sheet).stores(in: life).environment(life)
                .environment(OutsideThreadDoor())
        }

        private static func life(_ state: State) -> LifeStore {
            let life = LifeStore(path: NetworkPath())
            if state != .empty {
                life.settings.apply(.succeeded(madeUp { try SettingsView.parsed(settings(state)) }, .now))
            }
            return life
        }

        static var account: AccountPlanUsage? {
            madeUp {
                try JSONDecoder.wire.decode(
                    AccountPlanUsage.self, from: Data(accountRow("claude", "Claude", used: 38).utf8))
            }
        }

        static var spending: ModelSpending? {
            let now = Date.now
            let month = AIMonth.key(now)
            let today = Calendar.current.component(.day, from: now)
            let days = (1...today).map { day in
                #"{"day":"\#(month)-\#(String(format: "%02d", day))","meteredUsageCost":\#(dollars(5.8 / Double(today)))}"#
            }
            return madeUp {
                try ModelSpending.parsed(
                    """
                    {"openRouter":{"agents":{"estimatedListPriceCost":\(dollars(0)),"hasCompleteCostData":true,"tokens":0},
                     "creditLeft":\(dollars(14.2)),
                     "memoryAndVoice":{"meteredUsageCost":\(dollars(5.8)),"monthEnd":\(dollars(8.1)),"hasCompleteCostData":true}},
                     "byKind":[{"kind":"night","tokens":18000000},{"kind":"daytime","tokens":3000000},{"kind":"agents","tokens":8000000}],
                     "days":[\(days.joined(separator: ","))],"month":\(dollars(5.8))}
                    """)
            }
        }

        static var earlier: [AIMonth] {
            let start = Calendar.current.dateInterval(of: .month, for: .now)?.start ?? .now
            return [(17, 4), (11, 6), (12, 3)].enumerated().compactMap { index, tokens in
                guard let month = Calendar.current.date(byAdding: .month, value: -index - 1, to: start) else {
                    return nil
                }
                return AIMonth(
                    start: month,
                    spending: madeUp {
                        try ModelSpending.parsed(
                            #"{"byKind":[{"kind":"night","tokens":\#(tokens.0)000000},{"kind":"agents","tokens":\#(tokens.1)000000}]}"#
                        )
                    })
            }
        }

        private static func dollars(_ amount: Double) -> String { #"{"amount":\#(amount),"currency":"USD"}"# }

        private static func inDays(_ days: Double) -> String {
            Date.now.addingTimeInterval(days * 86_400).ISO8601Format()
        }

        private static func accountRow(_ id: String, _ label: String, used: Double?, needsAccess: Bool = false)
            -> String
        {
            let percent = used.map { #","usedPercent":\#($0)"# } ?? ""
            let windows =
                used == nil
                ? "[]"
                : """
                [{"id":"s","kind":"session","label":"This session","windowDurationMins":300,"resetsAt":"\(inDays(0.1))"\(percent)},
                 {"id":"w","kind":"weekly","label":"This week","windowDurationMins":10080,"resetsAt":"\(inDays(3))","usedPercent":21},
                 {"id":"t","kind":"weekly","label":"This week, Sonnet","windowDurationMins":10080,"modelIds":["sonnet"],"resetsAt":"\(inDays(3))","usedPercent":64}]
                """
            return """
                {"instanceId":"\(id)","driver":"\(id == "claude" ? "claudeAgent" : "codex")","label":"\(label)",
                 "checkedAt":"\(inDays(0))","needsUsageAccess":\(needsAccess),
                 "savedResets":{"count":1,"nextCreditId":"c1","nextExpiresAt":"\(inDays(14))"},"windows":\(windows)}
                """
        }

        private static func settings(_ state: State) -> String {
            let claude = state == .long ? "Claude for the workshop and the garden" : "Claude"
            let isUnknown = state == .unknown
            func option(_ account: String, _ label: String, _ model: String, _ effort: String) -> String {
                """
                {"label":"\(label) · \(model) · \(effort)",
                 "value":{"instanceId":"\(account)","model":"\(model.lowercased())","options":[{"id":"effort","value":"\(effort.lowercased())"}]},
                 "agent":{"account":"\(label)","instanceId":"\(account)","model":"\(model)","modelId":"\(model.lowercased())","effort":"\(effort)"}}
                """
            }
            func askOption(_ account: String, _ label: String, _ model: String, _ effort: String) -> String {
                """
                {"label":"\(label) · \(model) · \(effort)",
                 "value":{"main":{"instanceId":"\(account)","model":"\(model.lowercased())","options":[{"id":"effort","value":"\(effort.lowercased())"}]}},
                 "agent":{"account":"\(label)","instanceId":"\(account)","model":"\(model)","modelId":"\(model.lowercased())","effort":"\(effort)"}}
                """
            }
            let askOptions = [
                askOption("claude", claude, "Opus", "High"), askOption("claude", claude, "Opus", "Medium"),
                askOption("claude", claude, "Sonnet", "Medium"), askOption("chatgpt", "ChatGPT", "Example", "High"),
            ].joined(separator: ",")
            let options = [
                option("claude", claude, "Opus", "High"), option("claude", claude, "Opus", "Medium"),
                option("claude", claude, "Sonnet", "Medium"), option("chatgpt", "ChatGPT", "Example", "High"),
            ].joined(separator: ",")
            func row(_ key: String, _ section: String, _ control: String, _ rest: String, isChanged: Bool = false)
                -> String
            {
                """
                {"key":"\(key)","label":"\(key)","section":"\(section)","control":\(control),"isChanged":\(isChanged),
                 "isUnavailable":\(isUnknown),\(rest)}
                """
            }
            func limit(_ key: String, _ value: Int, _ range: ClosedRange<Int>, _ unit: String) -> String {
                row(
                    key, "ai", #"{"kind":"number","min":\#(range.lowerBound),"max":\#(range.upperBound)}"#,
                    #""default":\#(value),"value":\#(value),"unit":{"isBefore":false,"word":"\#(unit)"}"#)
            }
            let percent = #""unit":{"isBefore":false,"word":"%"}"#
            let rows = [
                row(
                    SettingsMap.memoryAI, "ai", #"{"kind":"pills"}"#,
                    """
                    "default":"claude","value":"openrouter","choices":[{"label":"Claude","value":"claude"},
                    {"label":"Codex","value":"codex"},{"label":"OpenRouter","value":"openrouter"}]
                    """, isChanged: true),
                row(
                    SettingsMap.openRouterModel, "ai", #"{"kind":"text"}"#,
                    #""default":null,"value":\#(state == .paused || state == .pausedUnchecked ? #""anthropic/claude-opus-5.6""# : "null")"#
                ),
                row(
                    SettingsMap.memoryEffort, "ai", #"{"kind":"pills"}"#,
                    #""default":"fast","value":"fast","choices":[{"label":"Economy","value":"fast"},{"label":"High","value":"deep"}]"#
                ),
                row(
                    SettingsMap.agentAI, "agents", #"{"kind":"pills"}"#,
                    """
                    "default":null,"value":{"instanceId":"claude","model":"opus","options":[{"id":"effort","value":"high"}]},
                    "choices":[{"label":"None","value":null},\(options)]
                    """, isChanged: true),
                row(
                    SettingsMap.askLifeAI, "agents", #"{"kind":"page"}"#,
                    #""default":null,"value":null,"choices":[{"label":"Use Agent AI","value":null},\#(askOptions)]"#),
                row(
                    SettingsMap.accountDefaults, "agents", #"{"kind":"page"}"#,
                    """
                    "default":null,"value":{"claude":{"instanceId":"claude","model":"opus",
                     "options":[{"id":"effort","value":"high"}]}}
                    """, isChanged: true),
                row(
                    AgentScopes.key, "agents", #"{"kind":"page"}"#,
                    """
                    "default":null,"value":{"project:kitchen":{"allowed":["chatgpt"],
                     "selection":{"instanceId":"chatgpt","model":"example","options":[{"id":"effort","value":"high"}]}}}
                    """, isChanged: true),
                row(
                    "backfillEngine", "ai", #"{"kind":"pills"}"#,
                    """
                    "default":null,"value":null,"choices":[{"label":"Same as AI","value":null},
                    {"label":"Claude","value":"claude"}]
                    """),
                row("search.semanticModel", "ai", #"{"kind":"switch"}"#, #""default":true,"value":true"#),
                row(
                    SettingsMap.spendingLimit, "ai", #"{"kind":"number","min":0,"max":100000}"#,
                    #""default":null,"value":20,"unit":{"isBefore":true,"word":"$"}"#, isChanged: true),
                row(
                    "subscriptionReservePercent", "ai", #"{"kind":"stepper","min":0,"max":100}"#,
                    #""default":75,"value":60,\#(percent)"#, isChanged: true),
                row(
                    "preferences.workSpendingStopPercent", "ai", #"{"kind":"number","min":0.1,"max":100}"#,
                    """
                    "default":2,"value":2,\(percent),"info":{"title":"","effect":"","default":"",
                    "what":"How much of your monthly limit one piece of agent work may spend before it stops and asks whether to keep going."}
                    """),
                limit("preferences.importantWorkStopTimes", 3, 1...10, "times"),
                limit("preferences.pastMonthWakeDelayMinutes", 60, 0...1440, "minutes"),
                limit("preferences.callsPastSpendingStop", 5, 0...50, "calls"),
            ]
            let ran = #""effective":"\#(claude) · Opus","configured":"Chosen by you","instanceId":"claude""#
            let used: Double? = isUnknown ? nil : state == .usedUp || state == .bothUsedUp ? 100 : 38
            let spare: Double? = isUnknown ? nil : state == .bothUsedUp ? 100 : 12
            // Nobody takes over while nothing is known.
            let backup = isUnknown ? "" : #""backup":"ChatGPT · Example","backupInstanceId":"chatgpt","#
            let trip = state == .long ? "Two weeks by train through the mountains in spring" : "Spring trip"
            let step = #"{"id":"agents","label":"AI accounts","section":"agents","status":"done","canOpen":true}"#
            let words = #"{"button":"Set up on your computer","buttonCaption":"","statuses":{"done":"Done"}}"#
            let models = """
                [{"id":"deepseek/deepseek-v4.1-flash","name":"DeepSeek V4.1 Flash","maker":"DeepSeek","tier":"tested",
                  "priceMultiple":1,"inputPerM":0.1,"outputPerM":0.2,"contextLength":128000,"hostCount":2,"hosts":["Host A","Host B"],
                  "isRecommended":true,"retention":"nothing","isAccepted":false},
                 {"id":"anthropic/claude-sonnet-5.6","name":"Claude Sonnet 5.6","maker":"Anthropic","tier":"strong",
                  "priceMultiple":100,"inputPerM":3,"outputPerM":15,"contextLength":200000,"hostCount":2,"hosts":["Host A","Host B"],
                  "isRecommended":false,"retention":"nothing","isAccepted":false},
                 {"id":"zai/glm-5.4","name":"GLM 5.4","maker":"Z.ai","tier":"strong",
                  "priceMultiple":54,"inputPerM":1.5,"outputPerM":6,"contextLength":128000,"hostCount":1,"hosts":["Host A"],
                  "isRecommended":false,"retention":"nothing","isAccepted":false},
                 {"id":"anthropic/claude-opus-5.6","name":"Claude Opus 5.6","maker":"Anthropic","tier":"strong",
                  "priceMultiple":200,"inputPerM":15,"outputPerM":75,"contextLength":200000,"hostCount":1,"hosts":["Anthropic"],
                  "isRecommended":false,"retention":"noPromise","isAccepted":false},
                 {"id":"google/gemini-4-neon","name":"Gemini 4 Neon","maker":"Google","tier":"strong",
                  "priceMultiple":150,"inputPerM":10,"outputPerM":40,"contextLength":1000000,"hostCount":1,"hosts":["Google"],
                  "isRecommended":false,"retention":"flagged","isAccepted":false},
                 {"id":"qwen/qwen4-max","name":"Qwen4 Max","maker":"Qwen","tier":"strong",
                  "priceMultiple":53,"inputPerM":1.6,"outputPerM":6.4,"contextLength":128000,"hostCount":1,"hosts":["Qwen"],
                  "isRecommended":false,"retention":"noPromise","isAccepted":false},
                 {"id":"acme/mystery-1","name":"Mystery Model","maker":"Acme","tier":"good",
                  "priceMultiple":12,"inputPerM":0.5,"outputPerM":1.5,"contextLength":64000,"hostCount":0,"hosts":[],
                  "isRecommended":false,"retention":"unknown","isAccepted":false}]
                """
            let pauses: String =
                switch state {
                case .paused:
                    #","openRouterPauses":[{"use":"memory","model":"anthropic/claude-opus-5.6","name":"Claude Opus 5.6","reason":"retention"},{"use":"agents","model":"anthropic/claude-opus-5.6","name":"Claude Opus 5.6","reason":"retention"}]"#
                case .pausedUnchecked:
                    #","openRouterPauses":[{"use":"memory","model":"anthropic/claude-opus-5.6","name":"Claude Opus 5.6","reason":"unchecked"}]"#
                default:
                    ""
                }
            return """
                {"macSteps":[\(step)],"macStepWords":\(words),
                 "openRouterModels":\(models)\(pauses),
                 "agentScopes":[{"id":"area:home","name":"Home"},{"id":"project:kitchen","name":"Kitchen renovation","area":"area:home"},
                  {"id":"project:trip","name":"\(trip)"}],
                 "sections":[{"id":"ai","title":"AI"},{"id":"agents","title":"Agents"}],"settings":[\(rows.joined(separator: ","))],
                 "aiOverview":{\(backup)"at":"\(inDays(0))","memory":{"provider":"OpenRouter","engine":"openrouter"},
                  "askLife":{\(ran),"source":"inherited_agents"},"agents":{\(ran)},
                  "accounts":[\(accountRow("claude", claude, used: used, needsAccess: isUnknown)),
                              \(accountRow("chatgpt", "ChatGPT", used: spare))]}}
                """
        }
    }

    /// Launch-arg demo (`-openRouterDemo <scene>`) for simulator verification of every OpenRouter picker state.
    struct OpenRouterPickerDemo: View {
        enum Scene: String {
            case list, unmarked, marked, flagged, unknown, paused, pausedUnchecked = "paused-unchecked"
        }

        static var selected: Scene? {
            guard let at = CommandLine.arguments.firstIndex(of: "-openRouterDemo"),
                at + 1 < CommandLine.arguments.count
            else { return nil }
            return Scene(rawValue: CommandLine.arguments[at + 1])
        }

        private static var isLargestText: Bool { CommandLine.arguments.contains("-demoLargestText") }

        let scene: Scene
        @Environment(\.systemRailEdge) private var sideBar

        var body: some View {
            Group {
                switch scene {
                case .list:
                    AIPreview.showing(.normal) {
                        OpenRouterModelPickerSheet(
                            currentId: "deepseek/deepseek-v4.1-flash", job: .memory,
                            onPick: { _, _ in }, close: {})
                    }
                case .unmarked:
                    detail(id: "anthropic/claude-sonnet-5.6")
                case .marked:
                    detail(id: "anthropic/claude-opus-5.6")
                case .flagged:
                    detail(id: "google/gemini-4-neon")
                case .unknown:
                    detail(id: "acme/mystery-1")
                case .paused:
                    AIPreview.page(.paused) { MemoryAIPage() }
                case .pausedUnchecked:
                    AIPreview.page(.pausedUnchecked) { MemoryAIPage() }
                }
            }
            .environment(\.hasTrailingSideBar, sideBar == .trailing)
            .preferredColorScheme(CatalogView.scheme)
            .dynamicTypeSize(Self.isLargestText ? .accessibility5 : .large)
        }

        private func detail(id: String) -> some View {
            let previewLife = LifeStore(path: NetworkPath())
            let sampleCatalog: [OpenRouterCatalogModel] =
                madeUp {
                    try SettingsView.parsed(
                        """
                        {"sections":[],"settings":[],"openRouterModels":[
                         {"id":"deepseek/deepseek-v4.1-flash","name":"DeepSeek V4.1 Flash","maker":"DeepSeek","tier":"tested",
                          "priceMultiple":1,"inputPerM":0.1,"outputPerM":0.2,"contextLength":128000,"hostCount":2,"hosts":["Host A","Host B"],
                          "isRecommended":true,"retention":"nothing","isAccepted":false},
                         {"id":"anthropic/claude-sonnet-5.6","name":"Claude Sonnet 5.6","maker":"Anthropic","tier":"strong",
                          "priceMultiple":100,"inputPerM":3,"outputPerM":15,"contextLength":200000,"hostCount":2,"hosts":["Host A","Host B"],
                          "isRecommended":false,"retention":"nothing","isAccepted":false},
                         {"id":"zai/glm-5.4","name":"GLM 5.4","maker":"Z.ai","tier":"strong",
                          "priceMultiple":54,"inputPerM":1.5,"outputPerM":6,"contextLength":128000,"hostCount":1,"hosts":["Host A"],
                          "isRecommended":false,"retention":"nothing","isAccepted":false},
                         {"id":"anthropic/claude-opus-5.6","name":"Claude Opus 5.6","maker":"Anthropic","tier":"strong",
                          "priceMultiple":200,"inputPerM":15,"outputPerM":75,"contextLength":200000,"hostCount":1,"hosts":["Anthropic"],
                          "isRecommended":false,"retention":"noPromise","isAccepted":false},
                         {"id":"google/gemini-4-neon","name":"Gemini 4 Neon","maker":"Google","tier":"strong",
                          "priceMultiple":150,"inputPerM":10,"outputPerM":40,"contextLength":1000000,"hostCount":1,"hosts":["Google"],
                          "isRecommended":false,"retention":"flagged","isAccepted":false},
                         {"id":"acme/mystery-1","name":"Mystery Model","maker":"Acme","tier":"good",
                          "priceMultiple":12,"inputPerM":0.5,"outputPerM":1.5,"contextLength":64000,"hostCount":0,"hosts":[],
                          "isRecommended":false,"retention":"unknown","isAccepted":false}
                        ]}
                        """
                    ).openRouterModels ?? []
                }
            let models = OpenRouterPickerCatalog.memoryModels(
                from: sampleCatalog, currentId: "deepseek/deepseek-v4.1-flash")
            let inspected = models.first { $0.savedId == id }
            return OpenRouterModelPickerSheet(
                currentId: "deepseek/deepseek-v4.1-flash",
                job: .memory,
                models: models,
                initialInspected: inspected,
                onPick: { _, _ in },
                close: {}
            )
            .background(Palette.sheet)
            .stores(in: previewLife)
            .environment(previewLife)
            .environment(OutsideThreadDoor())
        }
    }
#endif
