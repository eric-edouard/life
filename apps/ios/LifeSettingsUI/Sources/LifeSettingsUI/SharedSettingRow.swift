import LifeSettingsCore
import LifeWire
import SwiftUI

/// Cross-platform SwiftUI row for any `Setting.Control`.
public struct SharedSettingRow: View {
    public let setting: Setting
    public let value: SettingValue
    public var failure: String?
    public var isBusy: Bool
    public let onChange: (SettingValue) -> Void
    public var onOpenDetail: () -> Void

    @Environment(\.settingsTheme) private var theme
    @State private var showsInfo = false

    public init(
        setting: Setting,
        value: SettingValue,
        failure: String? = nil,
        isBusy: Bool = false,
        onChange: @escaping (SettingValue) -> Void,
        onOpenDetail: @escaping () -> Void = {}
    ) {
        self.setting = setting
        self.value = value
        self.failure = failure
        self.isBusy = isBusy
        self.onChange = onChange
        self.onOpenDetail = onOpenDetail
    }

    public var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            if setting.isUnavailable {
                HStack(alignment: .firstTextBaseline, spacing: 12) {
                    heading()
                    Text("Unavailable")
                        .font(.footnote)
                        .foregroundStyle(theme.muted)
                }
            } else if let choices = setting.menuChoices {
                heading()
                SharedSettingChoices(
                    setting: setting,
                    choices: choices,
                    value: value,
                    onChange: onChange
                )
            } else {
                control
            }

            if let failure {
                Text(failure)
                    .font(.footnote)
                    .foregroundStyle(theme.flag)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .opacity(isBusy ? 0.65 : 1)
    }

    private var differs: Bool { !setting.isUnavailable && setting.differs(value) }

    @ViewBuilder private var control: some View {
        switch setting.control {
        case .pills:
            let choices = setting.choices ?? []
            VStack(alignment: .leading, spacing: 8) {
                heading(showsCaption: false)
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 6) {
                        ForEach(choices, id: \.value) { choice in
                            let selected = choice.value == value
                            Button(choice.label) {
                                if !selected { onChange(choice.value) }
                            }
                            .buttonStyle(.plain)
                            .font(.subheadline.weight(selected ? .semibold : .regular))
                            .foregroundStyle(selected ? theme.fg : theme.muted)
                            .padding(.horizontal, 12)
                            .padding(.vertical, 6)
                            .background(selected ? theme.tint : theme.tile, in: Capsule())
                        }
                    }
                }
                captionView
            }

        case .switch:
            HStack(alignment: .center, spacing: 12) {
                heading()
                Toggle(
                    setting.label,
                    isOn: Binding(
                        get: { value.isOn },
                        set: { onChange(.bool($0)) }
                    )
                )
                .labelsHidden()
                .toggleStyle(.switch)
                .tint(theme.on)
            }

        case .stepper(let min, let max):
            let range = (min ?? 0)...(max ?? 999)
            let current = value.number ?? range.lowerBound
            HStack(alignment: .center, spacing: 12) {
                heading()
                HStack(spacing: 8) {
                    Text(setting.words(.number(Double(current))) ?? "\(current)")
                        .font(.subheadline.monospacedDigit())
                        .foregroundStyle(theme.fg)
                    Stepper(
                        setting.label,
                        value: Binding(
                            get: { current },
                            set: { onChange(.number(Double($0))) }
                        ),
                        in: range
                    )
                    .labelsHidden()
                }
            }

        case .number, .text, .date, .list, .multi, .page, .unknown:
            HStack(alignment: .center, spacing: 12) {
                heading()
                Button(action: onOpenDetail) {
                    HStack(spacing: 6) {
                        Text(setting.words(value) ?? SettingConfirmation.notSet)
                            .font(.subheadline)
                            .foregroundStyle(theme.muted)
                            .lineLimit(1)
                            .truncationMode(.tail)
                        Image(systemName: "chevron.right")
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(theme.muted)
                            .accessibilityHidden(true)
                    }
                    .padding(.horizontal, 10)
                    .padding(.vertical, 6)
                    .background(theme.tint, in: RoundedRectangle(cornerRadius: 8))
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Edit \(setting.label)")
            }
        }
    }

    @ViewBuilder private var captionView: some View {
        if let caption = setting.caption {
            Text(caption)
                .font(.footnote)
                .foregroundStyle(theme.muted)
                .fixedSize(horizontal: false, vertical: true)
        }
    }

    private func heading(showsCaption: Bool = true) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(spacing: 6) {
                Text(setting.label)
                    .font(.body.weight(.medium))
                    .foregroundStyle(theme.fg)
                if let info = setting.info {
                    Button {
                        showsInfo = true
                    } label: {
                        Image(systemName: "info.circle")
                            .font(.subheadline)
                            .foregroundStyle(theme.muted)
                            .accessibilityHidden(true)
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Info about \(setting.label)")
                    .popover(isPresented: $showsInfo) {
                        SharedSettingInfoPopover(info: info)
                    }
                }
            }
            if showsCaption { captionView }
            if setting.menuChoices == nil || differs {
                HStack(spacing: 8) {
                    Text("Default: \(setting.words(setting.default) ?? SettingConfirmation.notSet)")
                        .font(.caption)
                        .foregroundStyle(theme.muted)
                    if differs {
                        Button("Reset") { onChange(.null) }
                            .buttonStyle(.plain)
                            .font(.caption.weight(.medium))
                            .foregroundStyle(theme.fg)
                    }
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

/// Popover showing a setting's `Setting.Info`.
public struct SharedSettingInfoPopover: View {
    public let info: Setting.Info
    @Environment(\.settingsTheme) private var theme

    public init(info: Setting.Info) {
        self.info = info
    }

    public var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(info.title)
                .font(.headline)
                .foregroundStyle(theme.fg)
            Text(info.what)
                .font(.subheadline)
                .foregroundStyle(theme.fg)
            Text(info.effect)
                .font(.footnote)
                .foregroundStyle(theme.muted)
            Text("Default: \(info.default)")
                .font(.caption)
                .foregroundStyle(theme.muted)
            if let note = info.note, !note.isEmpty {
                Text(note)
                    .font(.caption)
                    .foregroundStyle(theme.muted)
            }
        }
        .padding(16)
        .frame(maxWidth: 320, alignment: .leading)
    }
}

/// Cross-platform menu / agent picker for settings with `menuChoices`.
public struct SharedSettingChoices: View {
    public let setting: Setting
    public let choices: [Setting.Choice]
    public let value: SettingValue
    public let onChange: (SettingValue) -> Void

    public init(
        setting: Setting,
        choices: [Setting.Choice],
        value: SettingValue,
        onChange: @escaping (SettingValue) -> Void
    ) {
        self.setting = setting
        self.choices = choices
        self.value = value
        self.onChange = onChange
    }

    public var body: some View {
        if choices.contains(where: { $0.agent != nil }) {
            SharedAgentPickers(choices: choices, value: value, onChange: onChange)
        } else {
            let hasCurrent = choices.contains { $0.value == value }
            Picker(
                setting.label,
                selection: Binding(
                    get: { value },
                    set: { onChange($0) }
                )
            ) {
                if !hasCurrent {
                    Text("Unavailable").tag(value)
                }
                ForEach(choices, id: \.value) { choice in
                    Text(choice.label).tag(choice.value)
                }
            }
            .labelsHidden()
            .pickerStyle(.menu)
        }
    }
}

private struct SharedAgentPickers: View {
    let choices: [Setting.Choice]
    let value: SettingValue
    let onChange: (SettingValue) -> Void
    @Environment(\.settingsTheme) private var theme
    @State private var draft: AgentMenu?

    var body: some View {
        let menu = draft ?? AgentMenu(choices: choices, value: value)
        VStack(alignment: .leading, spacing: 8) {
            if menu.account == nil && menu.selected == nil {
                Text("Your previous choice is unavailable. Choose a provider.")
                    .font(.footnote)
                    .foregroundStyle(theme.flag)
            }
            LabeledContent("Provider") {
                Picker(
                    "Provider",
                    selection: Binding<String?>(
                        get: { menu.account },
                        set: { id in
                            var next = menu
                            next.chooseAccount(id)
                            draft = next
                        }
                    )
                ) {
                    ForEach(menu.accounts, id: \.value) { choice in
                        Text(choice.agent?.account ?? choice.label).tag(choice.agent?.instanceId)
                    }
                }
                .labelsHidden()
                .pickerStyle(.menu)
            }
            if menu.account != nil {
                LabeledContent("Model") {
                    Picker(
                        "Model",
                        selection: Binding<String?>(
                            get: { menu.model },
                            set: { id in
                                var next = menu
                                if let id { next.chooseModel(id) } else { next.chooseAccount(menu.account) }
                                draft = next
                            }
                        )
                    ) {
                        Text("Choose model").tag(Optional<String>.none)
                        ForEach(menu.models, id: \.modelId) { option in
                            Text(option.model).tag(Optional(option.modelId))
                        }
                    }
                    .labelsHidden()
                    .pickerStyle(.menu)
                }
            }
            if menu.efforts.contains(where: { $0.agent?.effort != nil }) {
                LabeledContent("Thinking effort") {
                    Picker(
                        "Thinking effort",
                        selection: Binding<SettingValue?>(
                            get: { menu.selected },
                            set: { selected in
                                var next = menu
                                next.chooseEffort(selected ?? .null)
                                draft = next
                            }
                        )
                    ) {
                        Text("Choose effort").tag(Optional<SettingValue>.none)
                        ForEach(menu.efforts, id: \.value) { choice in
                            Text(choice.agent?.effort ?? "Default").tag(Optional(choice.value))
                        }
                    }
                    .labelsHidden()
                    .pickerStyle(.menu)
                }
            }
            if draft != nil && menu.selected != value {
                HStack(spacing: 8) {
                    Button("Save") {
                        if let selected = menu.selected { onChange(selected) }
                        draft = nil
                    }
                    .buttonStyle(.borderedProminent)
                    .disabled(menu.selected == nil)
                    Button("Cancel") { draft = nil }
                        .buttonStyle(.bordered)
                }
            }
        }
        .onChange(of: value) { draft = nil }
        .onChange(of: choices) { draft = nil }
    }
}
