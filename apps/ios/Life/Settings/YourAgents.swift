import LifeNavigation
import LifeWire
import LifeUI
import SwiftUI

struct YourAgents: View {
    @Binding var path: [SettingsPath]
    @Environment(LifeStore.self) private var life

    var body: some View {
        let agents = life.agents.value?.agents.filter { !$0.isOver }
        Part(title: "Your agents", empty: agents?.isEmpty == true ? "No agents set up yet." : nil) {
            if let agents {
                VStack(spacing: Metrics.Spacing.zero) {
                    ForEach(Array(agents.enumerated()), id: \.element.id) { index, agent in
                        NavigationLink(value: SettingsPath.agent(agent.id)) {
                            Row(title: agent.name ?? agent.title, detail: AgentPage.status(agent), isInList: true) {
                                RowValue()
                            }
                        }
                        .buttonStyle(.groupedRow())
                    }
                }
            } else {
                ReadWait(state: life.agents)
            }
        }
        .task { await life.refreshRegisteredAgents() }
    }
}
