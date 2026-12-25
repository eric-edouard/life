import LifeNavigation
import LifeReadState
import LifeWire
import LifeUI
import SwiftUI

/// One agent over Agents: who it is, what it does, what it runs on, and its stop.
struct AgentSheet: View {
    let id: String
    let close: () -> Void
    @Environment(ReadStore<RegisteredAgents>.self) private var agents

    var body: some View {
        let agent = agents.value?.agents.first { $0.id == id }
        AgentDetail(id: id)
            .sheetScroll { SheetHeader(title: agent.map { $0.name ?? $0.title } ?? "", close: close) }
            .fittedSheet()
    }
}

/// The same as a page, where a link opens one agent.
struct AgentPage: View {
    let id: String
    @Environment(ReadStore<RegisteredAgents>.self) private var agents

    var body: some View {
        let agent = agents.value?.agents.first { $0.id == id }
        SettingsScroll { AgentDetail(id: id) }
            .navigationTitle(agent.map { $0.name ?? $0.title } ?? "")
            .navigationBarTitleDisplayMode(.inline)
    }
}

/// One registered agent: what it does now, its AI, model and effort (T3's served `choices`), each pick one
/// `change_registered_agent` (`hand_over` to another AI, `change_model`), and its stop or start (`stop` / `resume`), the
/// agent service's answer read again after. Stopping asks for confirmation first; a move to another AI derives progress
/// and failure from the agent service's `switch` read.
struct AgentDetail: View {
    let id: String
    @Environment(LifeStore.self) private var life
    @Environment(ReadStore<RegisteredAgents>.self) private var agents
    @Environment(ReadStore<AgentWorkNow>.self) private var agentWork
    @Environment(ReadStore<SettingsView>.self) private var settings
    @Environment(OutsideThreadDoor.self) private var door: OutsideThreadDoor?
    @State private var failure: String?
    @State private var isStopping = false
    /// Accepted `hand_over` ask receipt id bridging the tick before the agent service records its `move` row; never a local runtime copy.
    @State private var pendingSwitchAsk: String?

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
        VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
            if let current {
                who(current)
                choice(current)
                if let failure { SettingsFailure(text: failure) }
                Button(current.isStopped ? "Start again" : GlanceCopy.stop) { startOrStop(current) }
                    .buttonStyle(.pill(.quiet, isBusy: isStopping))
            } else {
                ReadWait(
                    state: agents[""],
                    missing: agents.value?.isServed == false
                        ? "Life isn’t running your agents." : "Life no longer has this agent.")
            }
        }
        .disabled(life.isOutOfReach)
        .onChange(of: current?.runtimeSwitch) { reconcileSwitch(current) }
        .onChange(of: isAgentServiceAvailable) { reconcileSwitch(current) }
        .task(id: watchAsk) { await watchRuntimeSwitch() }
    }

    private func who(_ agent: RegisteredAgent) -> some View {
        let line = AgentLine(
            agent, choices: agents.value?.choices ?? [], overview: settings.value?.aiOverview, work: agentWork.value,
            now: life.now())
        return VStack(spacing: Metrics.Spacing.m) {
            AgentDisc(line: line)
            Text(line.isActive ? line.doing : "Stopped. It takes no work until you start it.").font(.titleLight)
                .foregroundStyle(Palette.muted).multilineTextAlignment(.center)
                .fixedSize(horizontal: false, vertical: true)
        }
        .frame(maxWidth: .infinity)
        .accessibilityElement(children: .combine)
    }

    private func choice(_ agent: RegisteredAgent) -> some View {
        let isSwitching =
            agent.switchStatus(pendingAsk: pendingSwitchAsk, isAgentServiceAvailable: isAgentServiceAvailable).status
            == .moving
        let choices = agents.value?.choices ?? []
        let models = choices.first { $0.instanceId == agent.runtime }?.models ?? []
        let model = models.first { $0.id == agent.model } ?? models.first { $0.isDefault == true }
        // One T3 no longer lists stays, named as it is.
        let isGone = !choices.contains { $0.instanceId == agent.runtime }
        let gone = isGone ? [(choice: agent.runtime, name: choices.label(of: agent.runtime))] : []
        return VStack(spacing: Metrics.Spacing.s) {
            AIChoiceLine(name: "AI") {
                RowMenu(
                    title: "AI", choices: gone + choices.map { (choice: $0.instanceId, name: $0.label) },
                    selection: agent.runtime
                ) { id in
                    if id != agent.runtime, let choice = choices.first(where: { $0.instanceId == id }) {
                        send(.runtime(choice, agent: agent.id))
                    }
                }
            }
            if isSwitching {
                HStack(spacing: Metrics.Spacing.s) {
                    Spinner(size: .small)
                    Text("Moving to the other AI…").font(.line).foregroundStyle(Palette.muted)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            if !models.isEmpty {
                AIChoiceLine(name: "Model") {
                    let isOpen = !models.contains { $0.id == agent.model }
                    let open: [(choice: String?, name: String)] =
                        isOpen ? [(choice: agent.model, name: agent.model ?? "Default model")] : []
                    RowMenu(
                        title: "Model", choices: open + models.map { (choice: String?.some($0.id), name: $0.name) },
                        selection: agent.model
                    ) { id in
                        if id != agent.model, let picked = models.first(where: { $0.id == id }) {
                            send(.model(picked.id, options: nil, agent: agent.id, said: picked.name))
                        }
                    }
                }
            }
            if let reasoning = model?.reasoning { effort(reasoning, of: agent) }
        }
        .disabled(isSwitching)
    }

    private func effort(_ reasoning: AgentChoice.Option, of agent: RegisteredAgent) -> some View {
        let values = reasoning.values ?? []
        let chosen = agent.options?.first { $0.id == reasoning.id }?.value.id
        let isOpen = !values.contains { $0.id == chosen }
        let open: [(choice: String?, name: String)] = isOpen ? [(choice: chosen, name: "Default")] : []
        return AIChoiceLine(name: "Thinking effort") {
            RowMenu(
                title: "Thinking effort",
                choices: open + values.map { (choice: String?.some($0.id), name: $0.label) }, selection: chosen
            ) { id in
                if id != chosen, let value = values.first(where: { $0.id == id }) {
                    send(
                        .model(
                            agent.model, options: [.init(id: reasoning.id, value: .string(value.id))],
                            agent: agent.id, said: value.label))
                }
            }
        }
    }

    private func startOrStop(_ agent: RegisteredAgent) {
        guard !agent.isStopped else {
            send(.status(true, agent: agent.id, said: "Start again"), isStop: true)
            return
        }
        door?.open(
            .confirm(
                .init(
                    title: "Stop \(agent.name ?? agent.title)?",
                    message: "This agent stops handling work until you start it again.",
                    action: GlanceCopy.stop, isDestructive: true
                ) { send(.status(false, agent: agent.id, said: GlanceCopy.stopped), isStop: true) }), zoom: .system)
    }

    private func send(_ change: AgentSettingChange, isStop: Bool = false) {
        guard !isStopping else { return }
        (failure, isStopping) = (nil, isStop)
        Task {
            let (result, why) = await life.changeRegisteredAgent(change)
            isStopping = false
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
                    failure = "Life hasn’t confirmed the move to the other AI."
                    break
                }
            } else {
                unrecordedPolls = 0
            }
        }

    }

}
