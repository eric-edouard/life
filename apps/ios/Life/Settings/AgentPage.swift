import LifeWire
import LifeUI
import SwiftUI

/// One registered agent in Settings: its status, runtime, model and effort, each pick one `change_registered_agent`
/// (`stop` / `resume`, `hand_over` to another runtime, `change_model`), the desk's answer read again after. Stopping
/// any agent asks for confirmation first; runtime switches derive progress and failure from the desk's `switch` read.
struct AgentPage: View {
    let id: String
    @Environment(LifeStore.self) private var life
    @Environment(OutsideThreadDoor.self) private var door: OutsideThreadDoor?
    @State private var failure: String?
    /// Accepted `hand_over` ask receipt id bridging the tick before the desk records its `move` row; never a local runtime copy.
    @State private var pendingSwitchAsk: String?

    static let active = "Active"
    static let stopped = GlanceCopy.stopped

    /// Its status as Settings reads it.
    static func status(_ agent: RegisteredAgent) -> String { agent.isStopped ? stopped : active }

    private var agent: RegisteredAgent? { life.agents.value?.agents.first { $0.id == id } }

    /// Whether the desk store is readable and its helper is running (a stopped helper cannot advance a switch).
    private var isDeskRunning: Bool {
        guard let read = life.agents.value else { return true }
        return read.desk == .ok && read.helper != .notRunning
    }

    /// The switch ask id this page should refresh while moving (accepted receipt or an already-starting desk switch).
    private var watchAsk: String? {
        guard isDeskRunning else { return nil }
        return pendingSwitchAsk ?? (agent?.runtimeSwitch?.phase == .starting ? agent?.runtimeSwitch?.ask : nil)
    }

    var body: some View {
        let current = agent
        let isSwitching =
            current?.switchStatus(pendingAsk: pendingSwitchAsk, isDeskRunning: isDeskRunning).status == .moving
        SettingsScroll {
            if let current {
                part(GlanceCopy.status) {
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
                part("Runtime") {
                    let runtimes = RuntimeName.offered
                    pills(runtimes.map(\.name), current.runtimeName.name) { picked in
                        if let runtime = runtimes.first(where: { $0.name == picked }) {
                            send(.runtime(runtime, agent: current.id))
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
                let models = current.runtimeName.models
                if !models.isEmpty {
                    part("Model") {
                        pills(models.map(\.name), models.first { $0.id == current.model }?.name ?? "") { picked in
                            if let model = models.first(where: { $0.name == picked }) {
                                send(.model(model.id, effort: current.effort, agent: current.id, said: picked))
                            }
                        }
                    }
                }
                part("Effort") {
                    pills(RegisteredAgent.efforts, current.effort ?? "") { picked in
                        send(.model(current.model, effort: picked, agent: current.id, said: picked))
                    }
                }
                if let failure { Text(failure).font(.line).foregroundStyle(Palette.flag) }
            } else {
                ReadWait(state: life.agents)
            }
        }
        .disabled(life.isOutOfReach)
        .navigationTitle(current.map { $0.name ?? $0.title } ?? "")
        .navigationBarTitleDisplayMode(.inline)
        .onChange(of: current?.runtimeSwitch) { reconcileSwitch(current) }
        .onChange(of: isDeskRunning) { reconcileSwitch(current) }
        .task(id: watchAsk) {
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
                        failure = "Life’s desk didn’t pick up the runtime switch."
                        break
                    }
                } else {
                    unrecordedPolls = 0
                }
            }
        }
    }

    private func part<Content: View>(_ label: String, @ViewBuilder _ content: () -> Content) -> some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
            Caps(label)
            content()
        }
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
        if isDeskRunning, pendingSwitchAsk == nil, let sw = current.runtimeSwitch, sw.phase == .starting {
            pendingSwitchAsk = sw.ask
        }
        let resolved = current.switchStatus(pendingAsk: pendingSwitchAsk, isDeskRunning: isDeskRunning)
        if resolved.clearPending { pendingSwitchAsk = nil }
        if case .failed(let why) = resolved.status { failure = why }
    }
}
