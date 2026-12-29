import LifeNavigation
import LifeReadState
import LifeUI
import LifeWire
import SwiftUI

/// ONE generic plugin page built on `PicturePage`: symbol & accent hero, name, description,
/// enable switch (or pending approval notice), and every `plugin.<id>.*` setting by control kind.
struct PluginPage: View {
    let pluginID: String

    @Environment(LifeSettingsActions.self) private var actions
    @Environment(LifeReachability.self) private var reachability
    @Environment(LiveVoiceVoices.self) private var voices
    @Environment(ReadStore<SettingsView>.self) private var settings
    @Environment(OutsideThreadDoor.self) private var door
    @State private var failure: String?

    private var plugin: SettingsView.PluginSummary? {
        settings.value?.plugins.first { $0.id == pluginID }
    }

    private var rows: [Setting] {
        settings.value?.pluginSettings(for: pluginID) ?? []
    }

    private var enabledKey: String { "plugin.\(pluginID)._enabled" }

    private var enabledSetting: Setting? {
        rows.first { $0.key == enabledKey }
    }

    private var fieldSettings: [Setting] {
        rows.filter { $0.key != enabledKey }
    }

    private var hasVoiceField: Bool {
        fieldSettings.contains { $0.control == .voice }
    }

    private var accent: Color {
        ProductTile.accentColor(plugin?.appearance?.accent) ?? Palette.ai
    }

    var body: some View {
        let name = plugin?.name ?? pluginID
        let isOn = plugin?.isEnabled == true && plugin?.isPendingApproval != true
        PicturePage(title: name, subtitle: plugin?.description) {
            ZStack {
                RoundedRectangle(cornerRadius: Metrics.Settings.tileRadius)
                    .fill(accent.opacity(Metrics.Opacity.well))
                if hasVoiceField {
                    PluginHeroWave(accent: accent, isAnimating: false)
                } else {
                    ProductMark(
                        product: nil, name: name, size: Metrics.tapTarget, isOn: isOn, appearance: plugin?.appearance)
                }
            }
            .frame(maxWidth: .infinity)
            .frame(height: PluginHeroWave.heroHeight)
            .accessibilityHidden(true)
        } choices: {
            VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
                if let failure {
                    Text(failure)
                        .font(.line)
                        .foregroundStyle(Palette.flag)
                        .fixedSize(horizontal: false, vertical: true)
                }

                if plugin?.isPendingApproval == true {
                    VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                        Text("Pending approval")
                            .font(.rowTitle)
                            .foregroundStyle(Palette.fg)
                        Text("Approve this plugin on your phone before turning it on.")
                            .font(.line)
                            .foregroundStyle(Palette.muted)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    .padding(Metrics.Spacing.m)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(Palette.tile, in: .rect(cornerRadius: Metrics.Settings.tileRadius))
                } else if let enabledSetting {
                    HStack(spacing: Metrics.Spacing.m) {
                        Text("On")
                            .font(.rowTitle)
                            .foregroundStyle(Palette.fg)
                            .frame(maxWidth: .infinity, alignment: .leading)
                        RowSwitch(title: "On", isOn: enabledSetting.value.isOn) { next in
                            save(enabledSetting, to: .bool(next))
                        }
                    }
                    .frame(minHeight: Metrics.Settings.row)
                }

                ForEach(fieldSettings) { setting in
                    pluginFieldRow(setting, pluginName: name)
                }
            }
            .disabled(reachability.isOutOfReach)
        }
        .task(id: "\(pluginID):\(isOn):\(hasVoiceField)") {
            guard hasVoiceField, isOn else { return }
            do {
                try await voices.refresh()
            } catch {
                // Quietly keep the row without a value until voices load.
            }
        }
    }

    @ViewBuilder
    private func fieldCaption(_ caption: String?) -> some View {
        if let caption, !caption.isEmpty {
            Text(caption)
                .font(.line)
                .foregroundStyle(Palette.muted)
                .fixedSize(horizontal: false, vertical: true)
        }
    }

    @ViewBuilder
    private func pluginFieldRow(_ setting: Setting, pluginName: String) -> some View {
        let label = shortLabel(for: setting, pluginName: pluginName)
        switch setting.control {
        case .pills:
            let choices = setting.choices ?? []
            VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
                Text(label)
                    .font(.rowTitle)
                    .foregroundStyle(Palette.fg)
                ChoicePills(
                    choices: choices.map(\.label),
                    selection: Binding(
                        get: { setting.words(setting.value) ?? "" },
                        set: { picked in
                            if let choice = choices.first(where: { $0.label == picked }) {
                                save(setting, to: choice.value)
                            }
                        }
                    )
                )
                fieldCaption(setting.caption)
            }
        case .switch:
            HStack(spacing: Metrics.Spacing.m) {
                VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                    Text(label)
                        .font(.rowTitle)
                        .foregroundStyle(Palette.fg)
                    fieldCaption(setting.caption)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                RowSwitch(title: label, isOn: setting.value.isOn) { next in
                    save(setting, to: .bool(next))
                }
            }
            .frame(minHeight: Metrics.Settings.row)
        case .voice:
            VStack(alignment: .leading, spacing: Metrics.Spacing.zero) {
                SettingsRowButton(
                    title: label,
                    detail: voices.name(for: setting.value.text),
                    id: AID.settingsRow(setting.key)
                ) {
                    door.openSettings(.pluginVoice(pluginID: pluginID, settingKey: setting.key), zoom: .system)
                }
                fieldCaption(setting.caption)
            }
        case .stepper:
            SettingRow(
                setting: setting,
                value: setting.value,
                look: .full,
                change: { save(setting, to: $0) },
                open: { door.openSetting(setting, zoom: .system) }
            )
        default:
            VStack(alignment: .leading, spacing: Metrics.Spacing.zero) {
                SettingsRowButton(
                    title: label,
                    detail: setting.now,
                    id: AID.settingsRow(setting.key)
                ) {
                    door.openSetting(setting, zoom: .system)
                }
                fieldCaption(setting.caption)
            }
        }
    }

    private func shortLabel(for setting: Setting, pluginName: String) -> String {
        let prefix = "\(pluginName): "
        if setting.label.hasPrefix(prefix) {
            return String(setting.label.dropFirst(prefix.count))
        }
        return setting.label
    }

    private func save(_ setting: Setting, to value: SettingValue) {
        failure = nil
        Task {
            let result = await actions.changeSetting(setting, to: value, confirmed: false)
            if let refusal = result.refusal {
                failure = refusal
            }
        }
    }
}
