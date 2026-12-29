import LifeNavigation
import LifeReadState
import LifeUI
import LifeWire
import SwiftUI

/// One plugin's page built on `PicturePage`: handles Review (`Turn on <name>?`), Can't run (`<name> can’t run`),
/// Pending approval, and Details (`On` switch, declared facts, and `plugin.<id>.*` settings).
struct PluginPage: View {
    let pluginID: String

    @Environment(\.dismiss) private var dismiss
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

    private var isBroken: Bool { plugin?.error != nil }
    private var needsReview: Bool { plugin?.needsApproval == true && !isBroken }

    var body: some View {
        let name = plugin?.name ?? pluginID
        let isOn = plugin?.isEnabled == true && plugin?.isPendingApproval != true && !isBroken
        let title =
            if isBroken {
                "\(name) can’t run"
            } else if needsReview {
                "Turn on \(name)?"
            } else {
                name
            }
        let subtitle = isBroken ? plugin?.error : plugin?.description
        PicturePage(title: title, subtitle: subtitle) {
            ZStack {
                RoundedRectangle(cornerRadius: Metrics.Settings.tileRadius)
                    .fill((isBroken ? Palette.flag : accent).opacity(Metrics.Opacity.well))
                if hasVoiceField && !isBroken {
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

                if isBroken {
                    Button("Close") { dismiss() }
                        .buttonStyle(.pill(.quiet))
                } else if needsReview {
                    pluginFacts(plugin)
                    if let enabledSetting {
                        HStack(spacing: Metrics.Spacing.s) {
                            Button("Not now") { dismiss() }
                                .buttonStyle(.pill(.quiet))
                            Button("Turn on") {
                                save(enabledSetting, to: .bool(true), confirmed: true)
                            }
                            .buttonStyle(.pill(.filled))
                        }
                    }
                } else if plugin?.isPendingApproval == true {
                    VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                        Text("Waiting for approval")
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
                    pluginFacts(plugin)
                } else {
                    if let enabledSetting {
                        HStack(spacing: Metrics.Spacing.m) {
                            Text("On")
                                .font(.rowTitle)
                                .foregroundStyle(Palette.fg)
                                .frame(maxWidth: .infinity, alignment: .leading)
                            RowSwitch(title: "On", isOn: enabledSetting.value.isOn) { next in
                                save(enabledSetting, to: .bool(next), confirmed: next)
                            }
                        }
                        .frame(minHeight: Metrics.Settings.row)
                    }
                    pluginFacts(plugin)
                    ForEach(fieldSettings) { setting in
                        pluginFieldRow(setting, pluginName: name)
                    }
                }
            }
            .disabled(reachability.isOutOfReach && !isBroken)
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
    private func pluginFacts(_ plugin: SettingsView.PluginSummary?) -> some View {
        let facts = Self.factRows(for: plugin)
        if !facts.isEmpty {
            VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                ForEach(facts, id: \.label) { fact in
                    HStack(alignment: .firstTextBaseline, spacing: Metrics.Spacing.m) {
                        Text(fact.label)
                            .font(.line)
                            .foregroundStyle(Palette.muted)
                        Spacer(minLength: Metrics.Spacing.s)
                        Text(fact.value)
                            .font(.lineStrong)
                            .foregroundStyle(fact.isFlagged ? Palette.flag : Palette.fg)
                            .multilineTextAlignment(.trailing)
                    }
                    .padding(.vertical, Metrics.Spacing.optical)
                }
            }
        }
    }

    private struct FactRow {
        let label: String
        let value: String
        let isFlagged: Bool
    }

    private static func factRows(for plugin: SettingsView.PluginSummary?) -> [FactRow] {
        guard let plugin else { return [] }
        var rows: [FactRow] = []
        if let reads = plugin.reads, !reads.isEmpty {
            rows.append(FactRow(label: "Reads", value: Self.joinScopes(reads), isFlagged: false))
        }
        if let talksTo = plugin.talksTo, !talksTo.isEmpty {
            rows.append(FactRow(label: "Talks to", value: talksTo.joined(separator: ", "), isFlagged: false))
        }
        if plugin.capabilities?.contains("actions") == true {
            rows.append(FactRow(label: "Asks you before", value: "Running any action", isFlagged: false))
        }
        if let missing = plugin.missingSecrets, !missing.isEmpty {
            rows.append(FactRow(label: "Still needs", value: missing.joined(separator: ", "), isFlagged: true))
        }
        return rows
    }

    private static func joinScopes(_ scopes: [String]) -> String {
        let named = scopes.map { scope in
            switch scope {
            case "chat": "chats"
            case "day": "your days"
            case "matters": "matters"
            case "messages": "messages"
            case "observations": "facts"
            case "people": "people"
            case "places": "places"
            default: scope
            }
        }
        let joined =
            switch named.count {
            case 0: ""
            case 1: named[0]
            default: "\(named.dropLast().joined(separator: ", ")) and \(named.last ?? "")"
            }
        guard let first = joined.first else { return "" }
        return first.uppercased() + joined.dropFirst()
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
        if setting.key.hasSuffix("._chats") {
            return "Chats it sees"
        }
        let prefix = "\(pluginName): "
        if setting.label.hasPrefix(prefix) {
            return String(setting.label.dropFirst(prefix.count))
        }
        return setting.label
    }

    private func save(_ setting: Setting, to value: SettingValue, confirmed: Bool = false) {
        failure = nil
        Task {
            let result = await actions.changeSetting(setting, to: value, confirmed: confirmed)
            if let refusal = result.refusal {
                failure = refusal
            }
        }
    }
}
