import LifeUI
import LifeWire
import SwiftUI

/// A setting changed in place on its own page: its choices as pills, or a switch, under the page's short name for it.
struct SettingField: View {
    let setting: Setting
    let label: String
    let change: (SettingValue) -> Void

    var body: some View {
        if setting.control == .switch {
            HStack(spacing: Metrics.Spacing.m) {
                VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                    title
                    SettingFieldCaption(text: setting.caption)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                RowSwitch(title: label, isOn: setting.value.isOn) { change(.bool($0)) }
            }
            .frame(minHeight: Metrics.Settings.row)
        } else {
            let choices = setting.choices ?? []
            VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
                title
                ChoicePills(
                    choices: choices.map(\.label),
                    selection: Binding(
                        get: { setting.words(setting.value) ?? "" },
                        set: { picked in
                            if let choice = choices.first(where: { $0.label == picked }) { change(choice.value) }
                        })
                )
                SettingFieldCaption(text: setting.caption)
            }
        }
    }

    private var title: some View { Text(label).font(.rowTitle).foregroundStyle(Palette.fg) }
}

struct SettingFieldCaption: View {
    let text: String?

    var body: some View {
        if let text, !text.isEmpty {
            Text(text).font(.line).foregroundStyle(Palette.muted).fixedSize(horizontal: false, vertical: true)
        }
    }
}
