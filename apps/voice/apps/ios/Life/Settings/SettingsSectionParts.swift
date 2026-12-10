import LifeNavigation
import LifeWire
import LifeUI
import SwiftUI

struct SettingsSectionParts: View {
    let id: String
    let isBefore: Bool
    @Binding var path: [SettingsPath]
    @Environment(LifeStore.self) private var life

    var body: some View {
        let view = life.settings.value
        switch (id, isBefore) {
        case ("notifications", false):
            opening(title: GlanceCopy.messaging, detail: "Per-network alert levels") { .section("messaging") }
        case ("appearance", true):
            opening(title: GlanceCopy.textAndSpacing) { .textAndSpacing }
        case ("profile", true):
            if let profile = view?.profile { ProfileRows(profile: profile, path: $path) }
        case ("agents", true):
            YourAgents(path: $path)
        case ("agents", false):
            if let view { AgentPostRepos(repos: view.agentPostRepos) }
        case ("devicesAndPairing", false):
            if let view { PairedApps(apps: view.pairedApps) }
        default:
            EmptyView()
        }
    }

    /// One row pushing its page.
    private func opening(title: String, detail: String? = nil, _ page: () -> SettingsPath) -> some View {
        NavigationLink(value: page()) {
            Row(title: title, detail: detail, isInList: true) { RowValue() }
        }
        .buttonStyle(.groupedRow())
        .padding(.horizontal, -Metrics.gutter)
    }
}
