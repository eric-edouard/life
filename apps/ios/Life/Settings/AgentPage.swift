import LifeReadState
import LifeWire
import LifeUI
import SwiftUI

/// One registered agent in Settings: its status, runtime, model and reasoning option (T3's served `choices`), each pick one `change_registered_agent`
/// (`stop` / `resume`, `hand_over` to another runtime, `change_model`), the agent service's answer read again after. Stopping
/// any agent asks for confirmation first; runtime switches derive progress and failure from the agent service's `switch` read.
struct AgentPage: View {
    let id: String
    @Environment(LifeStore.self) private var life
    @Environment(ReadStore<RegisteredAgents>.self) private var agents
    @Environment(OutsideThreadDoor.self) private var door: OutsideThreadDoor?
    @State private var failure: String?
    /// Accepted `hand_over` ask receipt id bridging the tick before the agent service records its `move` row; never a local runtime copy.
    @State private var pendingSwitchAsk: String?

    static let active = "Active"
    static let stopped = GlanceCopy.stopped

    /// Its status as Settings reads it.
    static func status(_ agent: RegisteredAgent) -> String { agent.isStopped ? stopped : active }

    private var agent: RegisteredAgent? { agents.value?.agents.first { $0.id == id } }

    /// Whether the agent service store is readable and its helper is running (a stopped helper cannot advance a switch).
    private var isAgentServiceAvailable: Bool {
        guard let read = agents.value else { return true }
        return read.agentServiceState == .ok && read.helper != .notRunning
    }

    /// The switch ask id this page should refresh while moving (accepted receipt or an runtime switch already in progress).
    private var watchAsk: String? {
        guard isAgentServiceAvailable else { return nil }
        return pendingSwitchAsk ?? (agent?.runtimeSwitch?.phase == .starting ? agent?.runtimeSwitch?.ask : nil)
    }

    var body: some View {
        let current = agent
        let isSwitching =
            current?.switchStatus(pendingAsk: pendingSwitchAsk, isAgentServiceAvailable: isAgentServiceAvailable).status
            == .moving
        SettingsScroll {
            if let current {
                SettingPart(GlanceCopy.status) {
                    pills([Self.active, Self.stopped], Self.status(current)) { picked in
                        guard picked == Self.stopped else {
                            send(.status(true, agent: current.id, said: picked))
                            return
                        }
                        door?.open(
                            .confirm(
                                .init(
                                    title: "Stop \(current.name ?? current.title)?",
                                    message: "This agent stops handling work until you start it again.",
                                    action: GlanceCopy.stop, isDestructive: true
                                ) { send(.status(false, agent: current.id, said: picked)) }))
                    }
                }
                let choices = agents.value?.choices ?? []
                SettingPart("Runtime") {
                    pills(choices.map(\.label), choices.label(of: current.runtime)) { picked in
                        if let choice = choices.first(where: { $0.label == picked }) {
                            send(.runtime(choice, agent: current.id))
                        }
                    }
                    .disabled(isSwitching)
                    if isSwitching {
                        HStack(spacing: Metrics.Spacing.s) {
                            Spinner(size: .small)
                            Text("Moving runtime…").font(.line).foregroundStyle(Palette.muted)
                        }
                    }
                }
                let models = choices.first { $0.instanceId == current.runtime }?.models ?? []
                if !models.isEmpty {
                    SettingPart("Model") {
                        pills(models.map(\.name), models.first { $0.id == current.model }?.name ?? "") { picked in
                            if let model = models.first(where: { $0.name == picked }) {
                                send(.model(model.id, options: nil, agent: current.id, said: picked))
                            }
                        }
                    }
                }
                let model = models.first { $0.id == current.model } ?? models.first { $0.isDefault == true }
                if let reasoning = model?.reasoning, let values = reasoning.values {
                    let chosen = current.options?.first { $0.id == reasoning.id }?.value.id
                    SettingPart(reasoning.label) {
                        pills(values.map(\.label), values.first { $0.id == chosen }?.label ?? "") { picked in
                            if let value = values.first(where: { $0.label == picked }) {
                                send(
                                    .model(
                                        current.model, options: [.init(id: reasoning.id, value: .string(value.id))],
                                        agent: current.id, said: picked))
                            }
                        }
                    }
                }
                if let failure { Text(failure).font(.line).foregroundStyle(Palette.flag) }
            } else {
                ReadWait(state: agents[""], missing: "Life no longer has this agent.")
            }
        }
        .disabled(life.isOutOfReach)
        .navigationTitle(current.map { $0.name ?? $0.title } ?? "")
        .navigationBarTitleDisplayMode(.inline)
        .onChange(of: current?.runtimeSwitch) { reconcileSwitch(current) }
        .onChange(of: isAgentServiceAvailable) { reconcileSwitch(current) }
        .task(id: watchAsk) { await watchRuntimeSwitch() }
    }

    /// Pills whose pick runs `pick` when it differs from `chosen`.
    private func pills(_ choices: [String], _ chosen: String, pick: @escaping (String) -> Void) -> some View {
        ChoicePills(
            choices: choices,
            selection: Binding(
                get: { chosen },
                set: { picked in
                    guard picked != chosen else { return }
                    pick(picked)
                }))
    }

    private func send(_ change: AgentSettingChange) {
        failure = nil
        Task {
            let (result, why) = await life.changeRegisteredAgent(change)
            if let why {
                failure = why
                return
            }
            if result?.state == .asked, let move = result?.move {
                pendingSwitchAsk = move
                reconcileSwitch(agent)
            }
        }
    }

    private func reconcileSwitch(_ current: RegisteredAgent?) {
        guard let current else { return }
        if isAgentServiceAvailable, pendingSwitchAsk == nil, let sw = current.runtimeSwitch, sw.phase == .starting {
            pendingSwitchAsk = sw.ask
        }
        let resolved = current.switchStatus(
            pendingAsk: pendingSwitchAsk, isAgentServiceAvailable: isAgentServiceAvailable)
        if resolved.clearPending { pendingSwitchAsk = nil }
        if case .failed(let why) = resolved.status { failure = why }
    }
    private func watchRuntimeSwitch() async {
        guard let ask = watchAsk else { return }
        if pendingSwitchAsk == nil { pendingSwitchAsk = ask }
        reconcileSwitch(agent)
        var unrecordedPolls = 0
        while pendingSwitchAsk == ask, !Task.isCancelled {
            try? await Task.sleep(for: .seconds(1.5))
            guard !Task.isCancelled, pendingSwitchAsk == ask else { break }
            await life.refreshRegisteredAgents()
            let latest = agent
            reconcileSwitch(latest)
            guard pendingSwitchAsk == ask else { break }
            if latest?.runtimeSwitch?.ask != ask {
                unrecordedPolls += 1
                if unrecordedPolls >= 20 {
                    pendingSwitchAsk = nil
                    failure = "Life hasn’t confirmed the runtime switch."
                    break
                }
            } else {
                unrecordedPolls = 0
            }
        }

    }

}
