#if DEBUG
    import LifeThreadState
    import LifeTransport
    import LifeUI
    import LifeWire
    import SwiftUI

    /// The session pill over made-up work, one state per launch: `-sessionPillStates open,agents=7,finished,plugin,block` (also
    /// `compacting`, `switching`, `offline`, `bare`: no model, no context). Without `open` it is closed.
    struct SessionPillStates: View {
        static var selected: String? {
            CommandLine.arguments.drop { $0 != "-sessionPillStates" }.dropFirst().first
        }

        @State private var isOpen: Bool
        private let words: Set<String>
        private let count: Int

        init(state: String) {
            words = Set(state.split(separator: ",").map(String.init))
            count = words.compactMap { $0.hasPrefix("agents=") ? Int($0.dropFirst(7)) : nil }.first ?? 0
            _isOpen = State(initialValue: words.contains("open"))
        }

        private static let agents: [(title: String, doing: String?, matter: String?, driver: String, steps: Int?)] = [
            ("Compare broadband quotes", "Reading the third quote", "m1", "claudeAgent", 2),
            ("Book a table for Saturday", "Checking times at Café Lune", "m2", "codex", 1),
            ("Sort the holiday photos", "Grouping by day", nil, "antigravity", nil),
            ("Draft the lease questions", "Reading the lease", "m4", "claudeAgent", 0),
            ("Check the train strike", nil, nil, "codex", nil),
            (
                "Find a birthday present for Nora that arrives before the weekend", "Comparing three shops", "m6",
                "claudeAgent", 1
            ),
            ("Renew the parking permit", "Filling in the form", "m7", "codex", 3),
        ]

        private static var pendingSwitch: AIAccountsOverview.SwitchState? {
            decoded(#"{"status":"pending","target":"Sonnet 5.6","reason":""}"#)
        }

        private static func decoded<Value: Decodable>(_ json: String) -> Value {
            do { return try JSONDecoder().decode(Value.self, from: Data(json.utf8)) } catch {
                preconditionFailure("The made-up state no longer reads: \(error)")
            }
        }

        private var work: AgentWorkNow? {
            if words.contains("offline") { return nil }
            let running = Self.agents.prefix(count).enumerated().map { at, agent in
                AgentWork(
                    turn: at + 1, title: agent.title,
                    runsOn: .init(
                        driver: agent.driver, label: agent.driver == "codex" ? "Codex" : "Claude", model: nil),
                    doing: agent.doing, steps: agent.steps.map { .init(done: $0, total: 5) },
                    since: .now.addingTimeInterval(Double(-90 * (at + 1))), matter: agent.matter)
            }
            let finished = AgentWork(
                turn: 99, title: "Find a plumber for the boiler",
                runsOn: .init(driver: "claudeAgent", label: "Claude", model: nil), since: .now.addingTimeInterval(-900),
                matter: "m99", endedAt: .now.addingTimeInterval(-240), outcome: "finished")
            let blocks: [PluginPillBlock]? =
                words.contains("block")
                ? Self.decoded(
                    #"[{"pluginId":"timer","headline":"18:24","detail":"Focus timer, second round","progress":0.5,"accent":"ok","action":"openChat"}]"#
                ) : nil
            return AgentWorkNow(
                running: running, finished: words.contains("finished") ? [finished] : [], pillBlocks: blocks)
        }

        private var model: MainSessionPillPresentation {
            let isBare = words.contains("bare")
            let status = MainSessionStatus(
                provider: isBare ? nil : "claudeAgent", providerName: isBare ? nil : "Claude",
                model: isBare ? nil : "Opus 5.6", effort: isBare ? nil : "High",
                context: isBare ? nil : .init(usedTokens: 48_000, maxTokens: 200_000),
                cache: isBare
                    ? nil : .init(state: .warm, expiresAt: .now.addingTimeInterval(42 * 60), ttlMs: 3_600_000),
                pendingSwitch: words.contains("switching") ? Self.pendingSwitch : nil)
            return MainSessionPillPresentation(
                status: status, settings: nil, isCompacting: words.contains("compacting"), isWorking: false,
                isOutOfReach: words.contains("offline"), now: .now)
        }

        private var plugin: PluginChatSession? {
            let json = """
                {"pluginId":"timer","name":"Side chat","model":{"id":"m","name":"M"},"models":[],"messages":[],"isReplying":false,
                "switches":{"continueConversation":false,"knowsSituation":false,"accessToLife":false}}
                """
            guard words.contains("plugin"), let origin = URL(string: "https://example.invalid") else { return nil }
            return PluginChatSession(Self.decoded(json), target: PairingTarget(origin: origin, clientID: "preview"))
        }

        var body: some View {
            GeometryReader { room in
                MainSessionPill(
                    isExpanded: $isOpen, roomWidth: room.size.width,
                    openRoom: max(Metrics.tapTarget * 6, room.size.height - Metrics.tapTarget * 3),
                    openModelSettings: {}
                )
                .pillSurface(
                    model, work: work, isExpanded: isOpen, isOutOfReach: words.contains("offline"), plugin: plugin,
                    now: .now
                )
                .frame(minHeight: Metrics.tapTarget)
                .frame(maxWidth: .infinity)
                .overlay(alignment: .top) {
                    if !isOpen {
                        HStack {
                            Circle().frame(width: Metrics.tapTarget)
                            Spacer()
                            Circle().frame(width: Metrics.tapTarget)
                        }
                        .foregroundStyle(Palette.tint)
                        .padding(.horizontal, Metrics.Spacing.l)
                    }
                }
            }
            .background {
                ZStack {
                    Palette.bg
                    OnboardingAmbientGlow()
                }
                .ignoresSafeArea()
            }
            .outsideThreadDoor(OutsideThreadDoor())
        }
    }
#endif
