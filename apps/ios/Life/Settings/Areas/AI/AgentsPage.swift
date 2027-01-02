import LifeSettingsMeta
import LifeNavigation
import LifeReadState
import LifeUI
import LifeWire
import SwiftUI

/// Who works for him, and what each is on now: those at work first.
struct AgentsPage: View {
    @Environment(LifeStore.self) private var life
    @Environment(ReadStore<RegisteredAgents>.self) private var agentsRead
    @Environment(ReadStore<AgentWorkNow>.self) private var agentWork
    @Environment(ReadStore<SettingsView>.self) private var settings
    @Environment(OutsideThreadDoor.self) private var door

    var body: some View {
        let read = agentsRead.value
        let isServed = read?.isServed ?? true
        let lines = read.map(inOrder)
        SettingsPageScaffold(
            title: "Agents", question: isServed ? lines.flatMap(AgentLine.atWork) : nil, ask: .automation
        ) {
            if let lines {
                AgentRows(lines: lines, isServed: isServed) {
                    door.open(.settings(.aiSheet(.agent($0))), zoom: .system)
                } ask: {
                    door.open(.settings(.ask(.automation)), zoom: .system)
                }
            } else {
                ReadWait(state: agentsRead[""])
            }
        }
        .task {
            async let agents: Void = life.refreshRegisteredAgents()
            async let work: Void = life.refreshAgentWork()
            async let accounts: Void = life.refreshSettings()
            _ = await (agents, work, accounts)
        }
    }

    private func inOrder(_ read: RegisteredAgents) -> [AgentLine] {
        let now = life.now()
        let lines = read.agents.filter { !$0.isOver }.map {
            AgentLine(
                $0, choices: read.choices, overview: settings.value?.aiOverview, work: agentWork.value, now: now)
        }
        return lines.filter(\.isWorking) + lines.filter { !$0.isWorking && $0.isActive } + lines.filter { !$0.isActive }
    }
}

/// One agent as Agents and its own sheet draw it.
struct AgentLine: Identifiable {
    let id: String
    let name: String
    /// The AI account it runs on, and what that is when the app knows it.
    let runsOn: String
    let product: KnownProduct?
    /// Not stopped.
    let isActive: Bool
    /// A turn of its own runs now.
    let isWorking: Bool
    let doing: String

    init(
        id: String, name: String, runsOn: String, product: KnownProduct?, isActive: Bool, isWorking: Bool,
        doing: String
    ) {
        (self.id, self.name, self.runsOn, self.product) = (id, name, runsOn, product)
        (self.isActive, self.isWorking, self.doing) = (isActive, isWorking, doing)
    }

    init(
        _ agent: RegisteredAgent, choices: [AgentChoice], overview: AIAccountsOverview?, work: AgentWorkNow?, now: Date
    ) {
        self.init(
            id: agent.id, name: agent.name ?? agent.title, runsOn: choices.label(of: agent.runtime),
            product: KnownProduct(runtime: agent.runtime, choices: choices, overview: overview),
            isActive: !agent.isStopped, isWorking: Self.isWorking(agent),
            doing: Self.doing(agent, work: work, now: now))
    }

    static func isWorking(_ agent: RegisteredAgent) -> Bool { !agent.isStopped && agent.status == .running }

    /// Stopped, what it waits for, or the step it said it is on. Its work names only its matter, so a step shows when
    /// one turn alone runs for that matter.
    private static func doing(_ agent: RegisteredAgent, work: AgentWorkNow?, now: Date) -> String {
        if agent.isStopped { return GlanceCopy.stopped }
        let running = agent.matter.map { matter in work?.running.filter { $0.matter == matter.id } ?? [] } ?? []
        if running.count == 1, let doing = running[0].doing?.nilIfEmpty { return doing }
        if let wait = agent.wait, !wait.isDefault, wait.until > now, let reason = wait.reason.nilIfEmpty {
            return reason
        }
        return agent.status == .running ? "Working" : "Ready"
    }

    /// "2 are at work." Nil with none: the empty page says it.
    static func atWork(_ lines: [AgentLine]) -> String? {
        guard !lines.isEmpty else { return nil }
        let count = lines.count(where: \.isWorking)
        return count == 0 ? "Nobody is at work." : count == 1 ? "One is at work." : "\(count) are at work."
    }
}

/// What an agent runs on, ringed in Life's AI colour while it is at work.
struct AgentDisc: View {
    let line: AgentLine

    var body: some View {
        let size = Metrics.Settings.flowMark
        let inner = size - (Metrics.Spacing.xs + Metrics.Spacing.tight) * 2
        ProductTile(product: line.product, name: line.runsOn, size: inner, isRound: true)
            .frame(width: size, height: size)
            .overlay {
                Circle().strokeBorder(line.isWorking ? Palette.ai : Palette.line, lineWidth: Metrics.Spacing.xs)
            }
            .motion(Motion.standard, value: line.isWorking)
            .accessibilityHidden(true)
    }
}

private struct AgentRows: View {
    let lines: [AgentLine]
    var isServed = true
    let open: (String) -> Void
    let ask: () -> Void

    var body: some View {
        if !isServed {
            SettingsFailure(text: "Life isn’t running your agents.")
        } else if lines.isEmpty {
            empty
        }
        VStack(spacing: Metrics.Spacing.compact) {
            ForEach(lines) { line in
                Button {
                    open(line.id)
                } label: {
                    row(line)
                }
                .buttonStyle(SpringPressStyle(pressedScale: 0.98))
            }
        }
    }

    private func row(_ line: AgentLine) -> some View {
        HStack(spacing: Metrics.Spacing.l) {
            AgentDisc(line: line)
            VStack(alignment: .leading, spacing: Metrics.Spacing.optical) {
                Text(line.name).font(.line).foregroundStyle(Palette.muted)
                Text(line.doing).font(.header).foregroundStyle(Palette.fg)
            }
            .multilineTextAlignment(.leading)
            .fixedSize(horizontal: false, vertical: true)
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .opacity(line.isActive ? 1 : Metrics.Opacity.pending)
        .frame(minHeight: Metrics.Settings.agentRow)
        .contentShape(.rect)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(line.name)
        .accessibilityValue("\(line.doing). Runs on \(line.runsOn)")
    }

    private var empty: some View {
        VStack(spacing: Metrics.Spacing.l) {
            HStack(spacing: Metrics.Spacing.m) {
                ForEach([KnownProduct.claude, .chatgpt, .cursor], id: \.self) {
                    ProductTile(product: $0, name: $0.rawValue, size: Metrics.Settings.flowMark, isRound: true)
                }
            }
            VStack(spacing: Metrics.Spacing.s) {
                Text("No agents yet").font(.settingsFigure).foregroundStyle(Palette.fg)
                    .accessibilityAddTraits(.isHeader)
                Text(
                    "An agent keeps working on one thing for you, like a trip or a renovation. Tell Life what it should take care of."
                )
                .font(.titleLight).foregroundStyle(Palette.muted)
            }
            .multilineTextAlignment(.center).fixedSize(horizontal: false, vertical: true)
            Button("Ask Life for one", action: ask).buttonStyle(.pill(.filled))
        }
        .frame(maxWidth: .infinity)
        .padding(.top, Metrics.Spacing.xl)
    }
}

#if DEBUG
    private struct AgentRowsSample: View {
        var lines: [AgentLine] = [
            .init(
                id: "a", name: "Travel", runsOn: "Claude", product: .claude, isActive: true,
                isWorking: true, doing: "Comparing trains for Friday"),
            .init(
                id: "c", name: "Kitchen renovation quotes and appointments", runsOn: "Other", product: nil,
                isActive: true, isWorking: false,
                doing: "Waiting for two quotes, then comparing what each one includes and leaves out"),
            .init(
                id: "b", name: "Paperwork", runsOn: "ChatGPT", product: .chatgpt, isActive: false, isWorking: false,
                doing: "Stopped"),
        ]

        var body: some View {
            SettingsPageScaffold(title: "Agents", question: AgentLine.atWork(lines), ask: .automation) {
                AgentRows(lines: lines) { _ in /* made up */
                } ask: { /* made up */
                }
            }
            .inPreviewStack()
            .environment(OutsideThreadDoor())
        }
    }

    #Preview("Agents") { AgentRowsSample() }
    #Preview("Agents, dark") { AgentRowsSample().preferredColorScheme(.dark) }
    #Preview("Agents, largest text") { AgentRowsSample().dynamicTypeSize(.accessibility5) }
    #Preview("Agents, none") { AgentRowsSample(lines: []) }
    #Preview("Agents, not read yet") { AIPreview.page(.empty) { AgentsPage() } }
#endif
