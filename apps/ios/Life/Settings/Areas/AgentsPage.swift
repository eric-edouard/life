import LifeNavigation
import LifeReadState
import LifeUI
import LifeWire
import SwiftUI

/// Who works for him, and what each is on now.
struct AgentsPage: View {
    @Environment(LifeStore.self) private var life
    @Environment(ReadStore<RegisteredAgents>.self) private var agentsRead
    @Environment(ReadStore<AgentWorkNow>.self) private var agentWork
    @Environment(ReadStore<SettingsView>.self) private var settings
    @Environment(OutsideThreadDoor.self) private var door

    var body: some View {
        SettingsPageScaffold(title: "Agents", question: "Who is working for you?", ask: .automation) {
            if let read = agentsRead.value {
                let agents = read.agents.filter { !$0.isOver }
                let now = life.now()
                AgentRows(
                    agents: agents.map {
                        .init(
                            id: $0.id, name: $0.name ?? $0.title, runsOn: read.choices.label(of: $0.runtime),
                            product: KnownProduct(
                                runtime: $0.runtime, choices: read.choices, overview: settings.value?.aiOverview),
                            doing: Self.doing($0, work: agentWork.value, now: now))
                    }
                ) { door.openSettings(.agent($0)) }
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

    /// Stopped, what it waits for, or the step it said it is on. Its work names only its matter, so a step shows when
    /// one turn alone runs for that matter.
    static func doing(_ agent: RegisteredAgent, work: AgentWorkNow?, now: Date) -> String {
        if agent.isStopped { return AgentPage.status(agent) }
        let running = agent.matter.map { matter in work?.running.filter { $0.matter == matter.id } ?? [] } ?? []
        if running.count == 1, let doing = running[0].doing?.nilIfEmpty { return doing }
        if let wait = agent.wait, !wait.isDefault, wait.until > now, let reason = wait.reason.nilIfEmpty {
            return reason
        }
        return AgentPage.status(agent)
    }
}

private struct AgentRows: View {
    struct Line: Identifiable {
        let id: String
        let name: String
        /// The AI account it runs on, and what that is when the app knows it.
        let runsOn: String
        let product: KnownProduct?
        let doing: String
    }

    let agents: [Line]
    let open: (String) -> Void

    var body: some View {
        if agents.isEmpty {
            Text("None yet. Ask Life for one.").font(.titleLight).foregroundStyle(Palette.muted)
        }
        ForEach(agents) { agent in
            SettingsRowButton(
                title: agent.name, detail: agent.doing, tile: ProductTile(product: agent.product, name: agent.runsOn)
            ) { open(agent.id) }
        }
    }
}

#if DEBUG
    #Preview("Agents: some, long, none") {
        ScrollView {
            VStack(alignment: .leading, spacing: Metrics.Spacing.zero) {
                AgentRows(
                    agents: [
                        .init(
                            id: "a", name: "Travel", runsOn: "Claude", product: .claude,
                            doing: "Comparing trains for Friday"),
                        .init(id: "b", name: "Paperwork", runsOn: "ChatGPT", product: .chatgpt, doing: "Stopped"),
                        .init(
                            id: "c", name: "Kitchen renovation quotes and appointments", runsOn: "Other", product: nil,
                            doing: "Waiting for two quotes, then comparing what each one includes and leaves out"),
                    ]
                ) { _ in /* made up */ }
                AgentRows(agents: []) { _ in /* made up */ }
            }
            .padding(.horizontal, Metrics.gutter)
        }
        .background(Palette.bg)
    }
#endif
