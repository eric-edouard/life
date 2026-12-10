import LifeWire
import LifeUI
import SwiftUI

struct SettingRow: View {
    let setting: Setting
    let value: SettingValue
    var failure: String?
    let change: (SettingValue) -> Void
    var showInfo: (Setting.Info) -> Void = { _ in }
    var open: () -> Void = {}

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
            if setting.isUnavailable {
                HStack {
                    heading()
                    Text(GlanceCopy.unavailable).font(.line).foregroundStyle(Palette.muted)
                }
            } else {
                control
            }
            if let failure {
                Text(failure).font(.line).foregroundStyle(Palette.flag).fixedSize(horizontal: false, vertical: true)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .contain)  // the row's id stays on the row, its controls keep theirs
        .accessibilityIdentifier(AID.settingsRow(setting.key))
    }

    private var differs: Bool { !setting.isUnavailable && setting.differs(value) }

    @ViewBuilder private var control: some View {
        switch setting.control {
        case .pills:
            let choices = setting.choices ?? []
            VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
                heading(showsCaption: false)
                ChoicePills(
                    choices: choices.map(\.label),
                    selection: Binding(
                        get: { setting.words(value) ?? "" },
                        set: { label in
                            if let choice = choices.first(where: { $0.label == label }) { change(choice.value) }
                        })
                )
                caption
            }
        case .switch:
            HStack(spacing: Metrics.Spacing.m) {
                heading()
                RowSwitch(title: setting.label, isOn: value.isOn) { change(.bool($0)) }
            }
        case .stepper(let min, let max):
            HStack(spacing: Metrics.Spacing.m) {
                heading()
                SettingStepper(
                    value: Binding(get: { value.number ?? 0 }, set: { change(.number(Double($0))) }),
                    range: (min ?? 0)...(max ?? 999), unit: setting.unit)
            }
        case .number, .text, .date, .list, .multi, .page, .unknown:
            Button(action: open) {
                HStack(spacing: Metrics.Spacing.m) {
                    heading()
                    RowValue(text: setting.words(value) ?? SettingRow.notSet)
                }
                .contentShape(.rect)
            }
            .buttonStyle(SpringPressStyle(pressedScale: 0.96))
        }
    }

    @ViewBuilder private var caption: some View {
        if let caption = setting.caption {
            Text(caption).font(.line).foregroundStyle(Palette.muted).fixedSize(horizontal: false, vertical: true)
        }
    }

    /// The name, its caption when it sits under the name, then the default and Reset.
    private func heading(showsCaption: Bool = true) -> some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
            SettingName(title: setting.label, info: setting.info, showInfo: showInfo)
            if showsCaption { caption }
            DefaultLine(word: setting.words(setting.default) ?? Self.notSet, differs: differs) { change(.null) }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    /// A value that is not set, in words.
    static let notSet = "Not set"
}
