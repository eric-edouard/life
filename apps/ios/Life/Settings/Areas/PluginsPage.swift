import LifeNavigation
import LifeReadState
import LifeUI
import LifeWire
import SwiftUI

/// Lists every plugin folder with its icon, status, and inline switch (Screen 6).
struct PluginsPage: View {
    @Environment(LifeSettingsActions.self) private var actions
    @Environment(LifeReachability.self) private var reachability
    @Environment(ReadStore<SettingsView>.self) private var settings
    @Environment(OutsideThreadDoor.self) private var door
    @State private var failure: String?

    private var plugins: [SettingsView.PluginSummary] { settings.value?.plugins ?? [] }

    var body: some View {
        SettingsPageScaffold(title: "Plugins", question: "Extra things Life can do", ask: .security) {
            if let failure {
                Text(failure)
                    .font(.line)
                    .foregroundStyle(Palette.flag)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.bottom, Metrics.Spacing.s)
            }
            if plugins.isEmpty {
                Text("No plugins yet. Ask one of your agents to make one, or put one in Life’s plugins folder.")
                    .font(.line)
                    .foregroundStyle(Palette.muted)
                    .multilineTextAlignment(.center)
                    .frame(maxWidth: .infinity)
                    .padding(.top, Metrics.Spacing.xxl)
                    .padding(.horizontal, Metrics.Spacing.m)
            } else {
                let needsReview = plugins.filter { $0.needsApproval == true && $0.error == nil }
                let approved = plugins.filter { $0.needsApproval != true && $0.error == nil }
                let broken = plugins.filter { $0.error != nil }

                VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                    ForEach(needsReview) { plugin in
                        reviewRow(plugin)
                    }
                    if !needsReview.isEmpty && (!approved.isEmpty || !broken.isEmpty) {
                        Spacer().frame(height: Metrics.Spacing.s)
                    }
                    ForEach(approved) { plugin in
                        approvedRow(plugin)
                    }
                    ForEach(broken) { plugin in
                        SettingsRowButton(
                            title: plugin.name,
                            detail: "Can’t run",
                            isFlagged: true,
                            tile: ProductTile(
                                product: nil, name: plugin.name, size: Metrics.Settings.rowTile,
                                isOn: false, appearance: plugin.appearance),
                            id: AID.settingsPlugin(plugin.id),
                            zooming: { door.openSettings(.plugin(plugin.id), zoom: .from($0)) }
                        )
                    }
                }
            }
        }
    }

    private func reviewRow(_ plugin: SettingsView.PluginSummary) -> some View {
        HStack(spacing: Metrics.Spacing.m) {
            ProductTile(
                product: nil, name: plugin.name, size: Metrics.Settings.rowTile,
                isOn: false, appearance: plugin.appearance)
            SettingsRowWords(title: plugin.name, detail: "New, turned off", isFlagged: false)
                .frame(maxWidth: .infinity, alignment: .leading)
            Button("Review") {
                door.openSettings(.plugin(plugin.id), zoom: .system)
            }
            .buttonStyle(.pill(.filled, size: .compact, isCompactWidth: true))
            .accessibilityIdentifier(AID.settingsPlugin(plugin.id))
        }
        .frame(minHeight: Metrics.Settings.row)
    }

    @ViewBuilder
    private func approvedRow(_ plugin: SettingsView.PluginSummary) -> some View {
        if plugin.isPendingApproval {
            SettingsRowButton(
                title: plugin.name,
                detail: "Waiting for approval",
                tile: ProductTile(
                    product: nil, name: plugin.name, size: Metrics.Settings.rowTile,
                    isOn: false, appearance: plugin.appearance),
                id: AID.settingsPlugin(plugin.id),
                zooming: { door.openSettings(.plugin(plugin.id), zoom: .from($0)) }
            )
        } else {
            let enabledKey = "plugin.\(plugin.id)._enabled"
            let enabledSetting = settings.value?.pluginSettings(for: plugin.id)
                .first { $0.key == enabledKey }
            let isOn = enabledSetting?.value.isOn ?? plugin.isEnabled
            let detail = isOn ? (plugin.description ?? "On") : "Off"
            HStack(spacing: Metrics.Spacing.m) {
                Button {
                    door.openSettings(.plugin(plugin.id), zoom: .system)
                } label: {
                    HStack(spacing: Metrics.Spacing.m) {
                        ProductTile(
                            product: nil, name: plugin.name, size: Metrics.Settings.rowTile,
                            isOn: isOn, appearance: plugin.appearance)
                        SettingsRowWords(title: plugin.name, detail: detail, isFlagged: false)
                            .frame(maxWidth: .infinity, alignment: .leading)
                    }
                    .contentShape(.rect)
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier(AID.settingsPlugin(plugin.id))
                if let enabledSetting {
                    RowSwitch(title: plugin.name, isOn: isOn) { next in
                        toggle(enabledSetting, to: next)
                    }
                    .disabled(reachability.isOutOfReach)
                }
            }
            .frame(minHeight: Metrics.Settings.row)
        }
    }

    private func toggle(_ setting: Setting, to next: Bool) {
        failure = nil
        Task {
            let result = await actions.changeSetting(setting, to: .bool(next), confirmed: next)
            if let refusal = result.refusal {
                failure = refusal
            }
        }
    }
}
