import LifeNavigation
import LifeReadState
import LifeUI
import LifeWire
import SwiftUI

/// Lists every installed plugin with its icon and state; hidden from Settings home when no plugin is installed.
struct PluginsPage: View {
    @Environment(ReadStore<SettingsView>.self) private var settings
    @Environment(OutsideThreadDoor.self) private var door

    private var plugins: [SettingsView.PluginSummary] { settings.value?.plugins ?? [] }

    var body: some View {
        SettingsPageScaffold(title: "Plugins", ask: .home) {
            if plugins.isEmpty {
                Text("No plugins installed.")
                    .font(.line)
                    .foregroundStyle(Palette.muted)
                    .frame(maxWidth: .infinity, alignment: .leading)
            } else {
                VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                    ForEach(plugins) { plugin in
                        SettingsRowButton(
                            title: plugin.name,
                            detail: statusText(for: plugin),
                            tile: ProductTile(
                                product: nil, name: plugin.name, size: Metrics.Settings.rowTile,
                                isOn: plugin.isEnabled && !plugin.isPendingApproval, appearance: plugin.appearance),
                            id: AID.settingsPlugin(plugin.id),
                            zooming: { door.openSettings(.plugin(plugin.id), zoom: .from($0)) }
                        )
                    }
                }
            }
        }
    }

    private func statusText(for plugin: SettingsView.PluginSummary) -> String {
        if plugin.isPendingApproval { return "Pending approval" }
        return plugin.isEnabled ? "On" : "Off"
    }
}
