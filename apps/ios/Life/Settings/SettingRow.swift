import LifeWire
import LifeUI
import SwiftUI

struct SettingRow: View {
    /// `full` names, explains and resets it in a list of a section; `line` is a name and its switch among others;
    /// `alone` is in a sheet its name already heads.
    enum Look { case full, line, alone }

    let setting: Setting
    let value: SettingValue
    var failure: String?
    var look = Look.full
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
            } else if let choices = setting.menuChoices {
                heading()
                SettingChoices(setting: setting, choices: choices, value: value, change: change)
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
            .frame(minHeight: look == .line ? Metrics.Settings.row : nil)
        case .stepper(let min, let max):
            HStack(spacing: Metrics.Spacing.m) {
                heading()
                SettingStepper(
                    value: Binding(get: { value.number ?? 0 }, set: { change(.number(Double($0))) }),
                    range: (min ?? 0)...(max ?? 999), unit: setting.unit)
            }
        case .number, .text, .date, .list, .multi, .page, .voice, .unknown:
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
            if look == .line {
                Text(setting.label).font(.rowTitle).foregroundStyle(Palette.fg)
            } else if look == .full {
                SettingName(title: setting.label, info: setting.info, showInfo: showInfo)
            }
            if showsCaption, look != .line { caption }
            if look != .line, setting.menuChoices == nil || differs {
                DefaultLine(word: setting.words(setting.default) ?? Self.notSet, differs: differs) { change(.null) }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    /// A value that is not set, in words.
    static let notSet = "Not set"
}

/// Match by the whole value. Different accounts can have the same model label.
struct SettingChoices: View {
    let setting: Setting
    let choices: [Setting.Choice]
    let value: SettingValue
    let change: (SettingValue) -> Void

    var body: some View {
        if choices.contains(where: { $0.agent != nil }) {
            AgentPickers(choices: choices, value: value, change: change)
        } else {
            let options = choices.map { ($0.value, $0.label) }
            let current: [(SettingValue, String)] =
                choices.contains { $0.value == value } ? [] : [(value, GlanceCopy.unavailable)]
            RowMenu(title: setting.label, choices: current + options, selection: value, set: change)
        }
    }
}

private struct AgentPickers: View {
    let choices: [Setting.Choice]
    let value: SettingValue
    let change: (SettingValue) -> Void
    @State private var draft: AgentMenu?

    var body: some View {
        let menu = draft ?? AgentMenu(choices: choices, value: value)
        VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
            if menu.account == nil && menu.selected == nil {
                Text("Your previous choice is unavailable. Choose a provider.").font(.line).foregroundStyle(
                    Palette.flag)
            }
            LabeledContent("Provider") {
                RowMenu(
                    title: "Provider",
                    choices: menu.accounts.map { ($0.agent?.instanceId, $0.agent?.account ?? $0.label) },
                    selection: menu.account
                ) { id in
                    var next = menu
                    next.chooseAccount(id)
                    draft = next
                }
            }
            if menu.account != nil {
                LabeledContent("Model") {
                    RowMenu(
                        title: "Model",
                        choices: [(nil, "Choose model")] + menu.models.map { (Optional($0.modelId), $0.model) },
                        selection: menu.model
                    ) { id in
                        var next = menu
                        if let id { next.chooseModel(id) } else { next.chooseAccount(menu.account) }
                        draft = next
                    }
                }
            }
            if menu.efforts.contains(where: { $0.agent?.effort != nil }) {
                LabeledContent("Thinking effort") {
                    RowMenu(
                        title: "Thinking effort",
                        choices: [(nil, "Choose effort")]
                            + menu.efforts.map { (Optional($0.value), $0.agent?.effort ?? "Default") },
                        selection: menu.selected
                    ) { value in
                        var next = menu
                        next.chooseEffort(value ?? .null)
                        draft = next
                    }
                }
            }
            if draft != nil && menu.selected != value {
                HStack {
                    Button(GlanceCopy.save) {
                        if let selected = menu.selected { change(selected) }
                        draft = nil
                    }
                    .buttonStyle(.pill(.filled))
                    .disabled(menu.selected == nil)
                    Button("Cancel") { draft = nil }
                }
            }
        }
        .onChange(of: value) { draft = nil }
        .onChange(of: choices) { draft = nil }
    }
}
