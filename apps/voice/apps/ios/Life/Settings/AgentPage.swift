import LifeConnector
import LifeUI
import SwiftUI

/// One registered agent in Settings: its status, runtime, model and effort, each pick one `change_registered_agent`
/// (`stop` / `resume`, `hand_over` to another runtime, `change_model`), the desk's answer read again after.
struct AgentPage: View {
    let id: String
    @Environment(LifeStore.self) private var life
    @State private var failure: String?

    static let active = "Active"
    static let stopped = "Stopped"

    /// Its status as Settings reads it.
    static func status(_ agent: RegisteredAgent) -> String { agent.isStopped ? stopped : active }

    var body: some View {
        let agent = life.agents.value?.agents.first { $0.id == id }
        SettingsScroll {
            if let agent {
                part("Status") {
                    pills([Self.active, Self.stopped], Self.status(agent)) { picked in
                        .status(picked == Self.active, agent: agent.id, said: picked)
                    }
                }
                part("Runtime") {
                    let runtimes = RuntimeName.offered
                    pills(runtimes.map(\.name), agent.runtimeName.name) { picked in
                        runtimes.first { $0.name == picked }.map { .runtime($0, agent: agent.id) }
                    }
                }
                let models = agent.runtimeName.models
                if !models.isEmpty {
                    part("Model") {
                        pills(models.map(\.name), models.first { $0.id == agent.model }?.name ?? "") { picked in
                            models.first { $0.name == picked }.map {
                                .model($0.id, effort: agent.effort, agent: agent.id, said: picked)
                            }
                        }
                    }
                }
                part("Effort") {
                    pills(RegisteredAgent.efforts, agent.effort ?? "") { picked in
                        .model(agent.model, effort: picked, agent: agent.id, said: picked)
                    }
                }
                if let failure { Text(failure).font(.line).foregroundStyle(Palette.flag) }
            } else {
                ReadWait(state: life.agents)
            }
        }
        .disabled(life.isOutOfReach)
        .navigationTitle(agent.map { $0.name ?? $0.title } ?? "")
        .navigationBarTitleDisplayMode(.inline)
    }

    private func part<Content: View>(_ label: String, @ViewBuilder _ content: () -> Content) -> some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
            Caps(label)
            content()
        }
    }

    /// Pills whose pick writes `change` (nil: nothing to write).
    private func pills(_ choices: [String], _ chosen: String, change: @escaping (String) -> AgentSettingChange?)
        -> some View
    {
        ChoicePills(
            choices: choices,
            selection: Binding(
                get: { chosen },
                set: { picked in
                    guard picked != chosen, let change = change(picked) else { return }
                    failure = nil
                    Task { failure = await life.changeRegisteredAgent(change) }
                }))
    }
}
