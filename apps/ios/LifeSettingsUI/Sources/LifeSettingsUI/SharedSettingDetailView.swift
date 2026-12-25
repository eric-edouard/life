import Foundation
import LifeSettingsCore
import LifeWire
import SwiftUI

/// Cross-platform detail editor for a single setting (`.text`, `.number`, `.date`, `.list`, `.multi`, `.page`,
/// `menuChoices`), including its `Setting.Info` explanation, Reset to default, and inline failure.
public struct SharedSettingDetailView: View {
    public let settingKey: String
    public let fallbackSetting: Setting
    public let store: SettingsStore

    @Environment(\.settingsTheme) private var theme
    @State private var text = ""
    @State private var day = Date()
    @State private var newItem = ""
    @State private var draft: SettingValue = .null

    public static var dayStyle: Date.ISO8601FormatStyle {
        .init(timeZone: .current).year().month().day()
    }

    public init(setting: Setting, store: SettingsStore) {
        self.settingKey = setting.key
        self.fallbackSetting = setting
        self.store = store
    }

    private var setting: Setting {
        store.view?.setting(settingKey) ?? fallbackSetting
    }

    private var failure: String? {
        store.failures[settingKey]
    }

    public var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            VStack(alignment: .leading, spacing: 6) {
                Text(setting.label)
                    .font(.title3.weight(.semibold))
                    .foregroundStyle(theme.fg)
                if let caption = setting.caption {
                    Text(caption)
                        .font(.subheadline)
                        .foregroundStyle(theme.muted)
                }
                HStack(spacing: 10) {
                    Text("Default: \(setting.words(setting.default) ?? SettingConfirmation.notSet)")
                        .font(.caption)
                        .foregroundStyle(theme.muted)
                    if setting.isChanged && !setting.isUnavailable {
                        Button("Reset to default") {
                            store.requestChange(setting, to: .null)
                        }
                        .buttonStyle(.plain)
                        .font(.caption.weight(.medium))
                        .foregroundStyle(theme.fg)
                    }
                }
            }

            if let info = setting.info {
                VStack(alignment: .leading, spacing: 6) {
                    Text(info.what)
                        .font(.subheadline)
                        .foregroundStyle(theme.fg)
                    Text(info.effect)
                        .font(.footnote)
                        .foregroundStyle(theme.muted)
                    if let note = info.note, !note.isEmpty {
                        Text(note)
                            .font(.caption)
                            .foregroundStyle(theme.muted)
                    }
                }
                .padding(12)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(theme.tile, in: RoundedRectangle(cornerRadius: 10))
            }

            if let choices = setting.menuChoices {
                SharedSettingChoices(setting: setting, choices: choices, value: setting.value) { next in
                    store.requestChange(setting, to: next)
                }
            } else {
                editor
            }

            if let failure {
                Text(failure)
                    .font(.footnote)
                    .foregroundStyle(theme.flag)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .disabled(setting.isUnavailable)
        .onAppear { syncDraft(from: setting) }
        .onChange(of: setting.value) { syncDraft(from: setting) }
    }

    @ViewBuilder private var editor: some View {
        switch setting.control {
        case .text, .number:
            VStack(alignment: .leading, spacing: 10) {
                TextField(setting.label, text: $text)
                    .textFieldStyle(.roundedBorder)
                    .onSubmit { saveTextOrNumber() }
                Button("Save", action: saveTextOrNumber)
                    .buttonStyle(.borderedProminent)
            }

        case .date:
            VStack(alignment: .leading, spacing: 10) {
                DatePicker(setting.label, selection: $day, displayedComponents: .date)
                    .datePickerStyle(.graphical)
                    .labelsHidden()
                Button("Save") {
                    store.requestChange(setting, to: .string(day.formatted(Self.dayStyle)))
                }
                .buttonStyle(.borderedProminent)
            }

        case .list:
            VStack(alignment: .leading, spacing: 10) {
                if setting.value.items.isEmpty {
                    Text(setting.unsetWords)
                        .font(.subheadline)
                        .foregroundStyle(theme.muted)
                } else {
                    VStack(spacing: 6) {
                        ForEach(setting.value.items, id: \.self) { item in
                            HStack {
                                Text(Setting.words(item) ?? "")
                                    .font(.body)
                                    .foregroundStyle(theme.fg)
                                Spacer()
                                Button("Remove", role: .destructive) {
                                    store.requestPartialChange(setting) { held in
                                        held.with(item, isIn: false)
                                    }
                                }
                                .buttonStyle(.borderless)
                                .font(.footnote)
                                .foregroundStyle(theme.flag)
                            }
                            .padding(.horizontal, 12)
                            .padding(.vertical, 8)
                            .background(theme.tile, in: RoundedRectangle(cornerRadius: 8))
                        }
                    }
                }
                HStack(spacing: 8) {
                    TextField("Add item", text: $newItem)
                        .textFieldStyle(.roundedBorder)
                        .onSubmit { addListItem() }
                    Button("Add", action: addListItem)
                        .buttonStyle(.borderedProminent)
                        .disabled(newItem.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                }
            }

        case .multi(let options):
            VStack(spacing: 6) {
                ForEach(options, id: \.self) { option in
                    let isOn = setting.value.items.contains(.string(option))
                    let label = setting.words(.string(option)) ?? option
                    HStack {
                        Text(label)
                            .font(.body)
                            .foregroundStyle(theme.fg)
                        Spacer()
                        Toggle(
                            label,
                            isOn: Binding(
                                get: { isOn },
                                set: { on in
                                    store.requestPartialChange(setting) { held in
                                        .list(
                                            options.filter { $0 == option ? on : held.items.contains(.string($0)) }
                                                .map(SettingValue.string)
                                        )
                                    }
                                }
                            )
                        )
                        .labelsHidden()
                        .toggleStyle(.switch)
                        .tint(theme.on)
                    }
                    .padding(.horizontal, 12)
                    .padding(.vertical, 8)
                    .background(theme.tile, in: RoundedRectangle(cornerRadius: 8))
                }
            }

        case .page:
            if let schema = setting.editor {
                VStack(alignment: .leading, spacing: 12) {
                    SharedStructuredSettingEditor(editor: schema, value: $draft)
                    Button("Save") {
                        store.requestChange(setting, to: draft)
                    }
                    .buttonStyle(.borderedProminent)
                }
            } else {
                readOnlyValue
            }

        case .pills, .switch, .stepper, .unknown:
            readOnlyValue
        }
    }

    @ViewBuilder private var readOnlyValue: some View {
        if case .record(let parts) = setting.value, !parts.isEmpty {
            VStack(spacing: 6) {
                ForEach(parts.keys.sorted(), id: \.self) { part in
                    HStack {
                        Text(part)
                            .font(.body)
                            .foregroundStyle(theme.fg)
                        Spacer()
                        Text(Setting.words(parts[part] ?? .null) ?? SettingConfirmation.notSet)
                            .font(.subheadline)
                            .foregroundStyle(theme.muted)
                    }
                    .padding(.horizontal, 12)
                    .padding(.vertical, 8)
                    .background(theme.tile, in: RoundedRectangle(cornerRadius: 8))
                }
            }
        } else {
            Text(setting.words(setting.value) ?? SettingConfirmation.notSet)
                .font(.body)
                .foregroundStyle(theme.muted)
        }
    }

    private func syncDraft(from setting: Setting) {
        text = Setting.words(setting.value) ?? ""
        day = setting.value.text.flatMap { try? Date($0, strategy: Self.dayStyle) } ?? Date()
        draft = setting.value == .null ? (setting.editor?.emptyValue ?? .null) : setting.value
    }

    private func saveTextOrNumber() {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        if case .number = setting.control {
            store.requestChange(
                setting, to: trimmed.isEmpty ? .null : Double(trimmed).map(SettingValue.number) ?? .string(trimmed))
        } else {
            store.requestChange(setting, to: trimmed.isEmpty ? .null : .string(trimmed))
        }
    }

    private func addListItem() {
        let word = newItem.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !word.isEmpty else { return }
        store.requestPartialChange(
            setting,
            by: { held in held.with(.string(word), isIn: true) },
            onSaved: { newItem = "" }
        )
    }
}
