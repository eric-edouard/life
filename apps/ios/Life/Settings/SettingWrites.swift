import LifeSettingsMeta
import LifeNavigation
import LifeReadState
import LifeSettingsCore
import LifeWire
import LifeUI
import SwiftUI

extension OutsideThreadDoor? {
    /// His change of `setting` to `value` (null: its reset), the one confirm-and-write of a row and its value page:
    /// "Are you sure?" first when its rules ask, then `write` with whether he confirmed.
    @MainActor func change(_ setting: Setting, to value: SettingValue, write: @escaping (Bool) -> Void) {
        // Unlock from iPhone is set up, changed and turned off in its own sheet.
        if setting.key == SettingsMap.unlockFromPhone, let self {
            self.open(.computer(.unlock), zoom: .system)
            return
        }
        guard let confirm = SettingConfirmation.make(for: setting, to: value) else { write(false); return }
        self?.open(
            .confirm(
                .init(
                    title: confirm.title,
                    message: confirm.message,
                    action: confirm.action,
                    isDestructive: confirm.isDestructive
                ) {
                    write(true)
                }),
            zoom: .system)
    }
}

/// The editor of one value-page setting, writing through the row's confirm-and-write.
struct LiveSettingEditor: View {
    let setting: Setting
    @Binding var text: String
    @Binding var day: Date
    @Environment(LifeReachability.self) private var reachability
    @Environment(LifeSettingsActions.self) private var settingsActions
    @Environment(OutsideThreadDoor.self) private var door: OutsideThreadDoor?
    @State private var failure: String?
    @State private var added = ""
    @State private var baseline: SettingValue = .null
    @State private var draft: SettingValue = .null

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
            VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                SettingName(title: setting.label, info: setting.info) {
                    door?.open(.settings(.info($0)), zoom: .system)
                }
                if let lead = DestinationAccessLine.lead(setting) {
                    Text(lead).font(.line).foregroundStyle(Palette.muted)
                }
                DefaultLine(word: setting.words(setting.default) ?? SettingRow.notSet, differs: setting.isChanged) {
                    change(.null)
                }
            }
            if let choices = setting.menuChoices {
                SettingChoices(setting: setting, choices: choices, value: setting.value) { change($0) }
            } else {
                editor
            }
            if let failure { Text(failure).font(.line).foregroundStyle(Palette.flag) }
        }
        .disabled(reachability.isOutOfReach || setting.isUnavailable)
        .onAppear {
            let initial = setting.value == .null ? setting.editor?.emptyValue ?? .null : setting.value
            baseline = initial
            draft = initial
        }
        .onChange(of: setting.value) {
            let incoming = setting.value == .null ? setting.editor?.emptyValue ?? .null : setting.value
            // Preserve any edits typed while a save or background refresh was in flight.
            draft = incoming.applyingEdits(from: baseline, to: draft)
            baseline = incoming
        }
    }

    @ViewBuilder private var editor: some View {
        switch setting.control {
        case .text, .number:
            Field(prompt: setting.label, text: $text) { save() }
            Button(GlanceCopy.save, action: save).buttonStyle(.pill(.filled))
        case .date:
            DatePicker(setting.label, selection: $day, displayedComponents: .date).datePickerStyle(.graphical)
                .tint(Palette.fg)
            Button(GlanceCopy.save) { change(.string(day.formatted(SettingValuePage.dayStyle))) }
                .buttonStyle(.pill(.filled))
        case .list:
            RowGroup {
                ForEach(setting.value.items, id: \.self) { item in
                    Row(title: Setting.words(item) ?? "") {
                        RowButton(title: GlanceCopy.remove) { edit { $0.with(item, isIn: false) } }
                    }
                }
            }
            Field(prompt: setting.label, text: $added) {
                let word = added.trimmingCharacters(in: .whitespaces)
                guard !word.isEmpty else { return }
                // The word stays in the field until Life keeps it, so a refused save loses nothing.
                edit({ $0.with(.string(word), isIn: true) }) { added = "" }
            }
        case .multi(let options):
            RowGroup {
                ForEach(options, id: \.self) { option in
                    let isOn = setting.value.items.contains(.string(option))
                    let label = setting.words(.string(option)) ?? option
                    Row(title: label) {
                        RowSwitch(title: label, isOn: isOn) { on in
                            // In Life's own order, whatever order he picks them in.
                            edit { held in
                                .list(
                                    options.filter { $0 == option ? on : held.items.contains(.string($0)) }
                                        .map(SettingValue.string))
                            }
                        }
                    }
                }
            }
        case .page:
            if let editor = setting.editor {
                StructuredSettingEditor(editor: editor, value: $draft)
                Button(GlanceCopy.save) {
                    let savedBaseline = baseline
                    let savedDraft = draft
                    edit { held in held.applyingEdits(from: savedBaseline, to: savedDraft) }
                }.buttonStyle(.pill(.filled))
            } else {
                Row(title: setting.words(setting.value) ?? SettingRow.notSet) { EmptyView() }
            }
        case .pills, .switch, .stepper, .voice, .unknown:
            RowGroup {
                if case .record(let parts) = setting.value {
                    ForEach(parts.keys.sorted(), id: \.self) { part in
                        Row(title: part) {
                            Text(Setting.words(parts[part] ?? .null) ?? SettingRow.notSet).font(.line)
                                .foregroundStyle(Palette.muted)
                        }
                    }
                } else {
                    Row(title: setting.words(setting.value) ?? SettingRow.notSet) { EmptyView() }
                }
            }
        }
    }

    private func save() {
        let words = text.trimmingCharacters(in: .whitespaces)
        if case .number = setting.control {
            // Words that aren't a number go as typed, for Life to refuse with its reason; only empty is a reset.
            change(words.isEmpty ? .null : Double(words).map(SettingValue.number) ?? .string(words))
        } else {
            change(words.isEmpty ? .null : .string(words))
        }
    }

    /// His change through the row's confirm-and-write.
    private func change(_ value: SettingValue) {
        door.change(setting, to: value) { confirmed in
            failure = nil
            Task { failure = await settingsActions.changeSetting(setting, to: value, confirmed: confirmed).refusal }
        }
    }

    /// The same for one item of a list, made to the list Life holds when it is sent; `kept` once Life took it.
    private func edit(_ change: @escaping (SettingValue) -> SettingValue, kept: @escaping () -> Void = {}) {
        door.change(setting, to: change(setting.value)) { confirmed in
            failure = nil
            Task {
                let save = await settingsActions.changeSetting(setting, confirmed: confirmed, by: change)
                failure = save.refusal
                if save == .saved { kept() }
            }
        }
    }
}
