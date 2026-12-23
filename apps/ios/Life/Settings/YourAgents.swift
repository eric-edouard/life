import LifeNavigation
import LifeReadState
import LifeWire
import LifeUI
import SwiftUI

/// His registered agents, each opening its page; read when the page opens.
struct YourAgents: View {
    @Binding var path: [SettingsPath]
    @Environment(LifeStore.self) private var life
    @Environment(ReadStore<RegisteredAgents>.self) private var agentReads

    var body: some View {
        let agents = agentReads.value?.agents.filter { !$0.isOver }
        Part(title: "Your agents", empty: agents?.isEmpty == true ? "No agents set up yet." : nil) {
            if let agents {
                VStack(spacing: Metrics.Spacing.zero) {
                    ForEach(Array(agents.enumerated()), id: \.element.id) { index, agent in
                        SettingsLink(value: SettingsPath.agent(agent.id)) {
                            Row(title: agent.name ?? agent.title, detail: AgentPage.status(agent), isInList: true) {
                                RowValue()
                            }
                        }
                        .buttonStyle(.groupedRow())
                    }
                }
            } else {
                ReadWait(state: agentReads[""])
            }
        }
        .task { await life.refreshRegisteredAgents() }
    }
}
