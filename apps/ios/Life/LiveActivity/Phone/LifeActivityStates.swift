#if DEBUG
    import ActivityKit
    import Foundation
    import Glance
    import LifeUI
    import SwiftUI

    /// Debug only (`-lifeActivityStates`): every state of the Live Activity over made-up content, in its Lock Screen
    /// layout (on a stand-in platter), for screenshots and his yes on each element. `-lifeActivity <name,name…>` also
    /// starts a real one and moves it through those states, to see the system's Lock Screen and Dynamic Island draw it.
    struct LifeActivityStates: View {
        static var isSelected: Bool { CommandLine.arguments.contains("-lifeActivityStates") }

        struct Sample {
            let name: String
            let state: LifeActivityState
            var isStale = false
        }

        private static let id = UUID()
        private static let start = Date.now
        private static let agents: [LifeActivityState.Agent] = [
            .init(provider: "claudeAgent", doing: "Comparing three quotes", title: "Bike repair", done: 2, total: 5),
            .init(provider: "codex", title: "Trip to Lisbon", done: 1, total: 4),
            .init(provider: "claudeAgent", title: "Passport renewal", isSilent: true),
        ]
        /// Made-up live words, as the computer previews them.
        private static let liveWords = "remind me to call the test garage about the tyres tomorrow morning"

        private static func asked(
            _ phase: AskedState.Phase, words: String = "What’s on tomorrow?", needs: LifeActivityState.Need? = nil,
            agents: [LifeActivityState.Agent] = [], agentsLead: Bool = false
        ) -> LifeActivityState {
            LifeActivityState(
                id: id, at: start.addingTimeInterval(-60), needs: needs,
                lead: .asked(state: .init(asked: words, phase: phase)),
                agents: agents, agentsLead: agentsLead)
        }

        private static func heard(
            _ phase: SpokenAskState.Phase, level: Double? = nil, words: String? = nil, isSent: Bool = false
        ) -> LifeActivityState {
            var ask = SpokenAskState(
                id: id, wakes: [.init(start: start, end: start.addingTimeInterval(1))], phase: phase,
                joinsUntil: start.addingTimeInterval(600), level: level, words: words)
            if isSent { ask.sent = words }
            return LifeActivityState(id: id, lead: .heyLife(state: ask))
        }

        private static func send(_ state: SendState) -> LifeActivityState {
            LifeActivityState(id: id, lead: .send(state: state))
        }

        private static func dictating(_ state: DictatingState) -> LifeActivityState {
            LifeActivityState(id: id, lead: .dictating(state: state))
        }

        private static let step = AskedState.Phase.answering(entry: 7, step: "Checking your calendar")

        static let samples: [Sample] =
            [
                .init(name: "thinking", state: asked(step)),
                .init(
                    name: "thinkingAgents",
                    state: asked(
                        .answering(entry: 7, step: "Reading the garage’s mail"), words: "Did the garage answer?",
                        agents: agents)),
                .init(
                    name: "oneAgent",
                    state: asked(.answered(entry: 7, firstLine: "On it."), agents: [agents[0]], agentsLead: true)),
                .init(
                    name: "agents",
                    state: asked(.answered(entry: 7, firstLine: "On it."), agents: agents, agentsLead: true)),
                .init(name: "waiting", state: asked(.waiting(count: 1, reach: .computerNotAnswering))),
                .init(name: "waitingOffline", state: asked(.waiting(count: 2, reach: .offline))),
                .init(name: "waitingUnknownPhone", state: asked(.waiting(count: 1, reach: .unknownPhone))),
                .init(name: "quiet", state: asked(step), isStale: true),
                .init(
                    name: "error",
                    state: asked(
                        .entryEnded(
                            entry: 7, line: "Claude’s limit is reached. Resets today at 17:00.", canContinue: false))),
                .init(name: "faceID", state: asked(step, needs: .face)),
                .init(name: "sending", state: asked(.sending)),
                .init(name: "sendingAsleep", state: asked(.sending), isStale: true),
                .init(name: "answering", state: asked(.answering(entry: 7, step: nil))),
                .init(
                    name: "answered",
                    state: asked(.answered(entry: 7, firstLine: "Your dentist moved to Thursday at 10."))),
                .init(
                    name: "answeredAgents",
                    state: asked(
                        .answered(entry: 7, firstLine: "I’ve asked three garages. I’ll tell you what they say."),
                        agents: [agents[0]])),
                .init(name: "send", state: send(.sending)),
                .init(name: "sendAsleep", state: send(.sending), isStale: true),
                .init(name: "sent", state: send(.sent)),
                .init(name: "notSent", state: send(.failed(line: "WhatsApp didn’t take it. Try again."))),
                .init(name: "dictating", state: dictating(.recording(since: start.addingTimeInterval(-42)))),
                .init(
                    name: "dictatingAsleep", state: dictating(.recording(since: start.addingTimeInterval(-42))),
                    isStale: true),
                .init(name: "dictatingStopped", state: dictating(.stopped)),
                .init(name: "listening", state: heard(.listening, level: 0.7)),
                .init(name: "listeningWords", state: heard(.listening, level: 0.7, words: liveWords)),
                .init(name: "transcribing", state: heard(.transcribing)),
                .init(name: "voiceSent", state: heard(.listening, words: liveWords, isSent: true)),
            ] + HeyLifeEnd.allCases.map { .init(name: "\($0)", state: heard(.ended($0))) }

        var body: some View {
            ScrollView {
                VStack(alignment: .leading, spacing: Metrics.Spacing.xl) {
                    ForEach(Self.samples, id: \.name) { sample in
                        VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
                            Text(sample.name).font(.caption.monospaced()).foregroundStyle(Palette.faint)
                            LifeActivityLockScreen(shown: .init(sample.state, isStale: sample.isStale))
                                .background(Palette.tile, in: .rect(cornerRadius: Metrics.Radius.sheet))
                        }
                    }
                }
                .padding(Metrics.gutter)
            }
            .background(Palette.bg)
            .task {
                do { try await play() } catch { print("Live Activity states: \(error)") }
            }
        }

        private func play() async throws {
            guard let at = CommandLine.arguments.firstIndex(of: "-lifeActivity"), at + 1 < CommandLine.arguments.count
            else { return }
            let names = CommandLine.arguments[at + 1].split(separator: ",").map(String.init)
            let picked = names.compactMap { name in Self.samples.first { $0.name == name } }
            for running in Activity<LifeActivityAttributes>.activities {
                await running.end(nil, dismissalPolicy: .immediate)
            }
            guard let first = picked.first else { return }
            let activity = try Activity.request(attributes: LifeActivityAttributes(), content: Self.content(first))
            for sample in picked.dropFirst() {
                try await Task.sleep(for: .seconds(4))
                await activity.update(Self.content(sample))
            }
        }

        /// Stale a moment from now: iOS marks an activity stale when its date passes, not when it starts past it.
        private static func content(_ sample: Sample) -> ActivityContent<LifeActivityAttributes.ContentState> {
            ActivityContent(
                state: .init(local: sample.state), staleDate: sample.isStale ? .now.addingTimeInterval(3) : nil)
        }
    }
#endif
