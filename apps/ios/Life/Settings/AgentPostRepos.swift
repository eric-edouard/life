import LifeNavigation
import LifeWire
import LifeUI
import SwiftUI

struct AgentPostRepos: View {
    let repos: [String]

    var body: some View {
        Part(
            title: "Repos agents may post to", empty: repos.isEmpty ? "None allowed." : nil,
            caption: "Change this in your computer’s terminal with bun life send-guard repos."
        ) {
            RowGroup {
                ForEach(repos, id: \.self) { Row(title: $0) }
            }
        }
    }
}
