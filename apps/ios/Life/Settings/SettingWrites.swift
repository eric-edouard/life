import LifeWire
import LifeUI
import SwiftUI

enum InstructionConfirmation { case defaultMode, mode, save }

extension OutsideThreadDoor? {
    /// Every rule write confirms effects that close matching open matters before any optimistic state changes.
    @MainActor func record(
        _ request: InstructionRequest,
        context: InstructionConfirmation = .save, write: @escaping () -> Void
    ) {
        guard request.closesOpenMatters else { write(); return }
        let title = context == .defaultMode ? "Stop acting on open matters?" : "Close matching open matters?"
        let message: String
        switch context {
        case .defaultMode: message = "Life will close matching open matters and stay quiet on new ones."
        case .mode: message = "Life will close open matters that match this rule and stay quiet on new ones."
        case .save: message = "Saving this rule closes open matters that match it and keeps Life quiet on new ones."
        }
        let action = context == .save ? "Save rule" : request.text
        self?.open(.confirm(.init(title: title, message: message, action: action, isDestructive: true, act: write)))
    }

    /// His change of `setting` to `value` (null: its reset), the one confirm-and-write of a row and its value page:
    /// "Are you sure?" first when its rules ask, then `write` with whether he confirmed.
    @MainActor func change(_ setting: Setting, to value: SettingValue, write: @escaping (Bool) -> Void) {
        guard setting.needsConfirm(to: value) else { write(false); return }
        let shown = value == .null ? setting.default : value
        let title: String
        let message: String
        let action: String
        let destructive = setting.destructiveChange(to: value)
        switch destructive {
        case .reset:
            title = "Reset \(setting.label)?"
            message =
                "Clears your current value and puts back the default (\(setting.words(setting.default) ?? SettingRow.notSet))."
            action = GlanceCopy.reset
        case .remove(let itemWords):
            title = "Remove \(itemWords)?"
            message = "Removes this item from \(setting.label)."
            action = GlanceCopy.remove
        case .removeCap:
            title = "Remove spending cap?"
            message = "Life will no longer pause model calls at a monthly limit."
            action = "Remove cap"
        case .turnOff:
            title = "Turn off \(setting.label)?"
            message = setting.info?.effect ?? setting.label
            action = "Turn off"
        case nil:
            title = GlanceCopy.areYouSure
            message = setting.info?.effect ?? setting.label
            action = setting.words(shown) ?? SettingRow.notSet
        }
        self?.open(
            .confirm(
                .init(title: title, message: message, action: action, isDestructive: destructive != nil) {
                    write(true)
                }))
    }
}

/// A `SettingRow` that writes: his change shows at once and goes through `change_setting` (after "Are you sure?" when
/// its rules ask), then Life's read; a refusal shows Life's reason under it and the value goes back.

/// A setting typed, picked from a list or with parts, on its own page: its name and "i", then its editor by control
/// kind; a value with parts reads as its lines (changed through Ask Life).

/// The editor of one value-page setting, writing through the row's confirm-and-write.
struct LiveSettingEditor: View {
    let setting: Setting
    @Binding var text: String
    @Binding var day: Date
    @Environment(LifeStore.self) private var life
    @Environment(OutsideThreadDoor.self) private var door: OutsideThreadDoor?
    @State private var failure: String?
    @State private var added = ""
    @State private var draft: SettingValue = .null

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
            VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                SettingName(title: setting.label, info: setting.info) { door?.open(.settingInfo($0)) }
                if let caption = setting.caption { Text(caption).font(.line).foregroundStyle(Palette.muted) }
                DefaultLine(word: setting.words(setting.default) ?? SettingRow.notSet, differs: setting.isChanged) {
                    change(.null)
                }
            }
            editor
            if let failure { Text(failure).font(.line).foregroundStyle(Palette.flag) }
        }
        .disabled(life.isOutOfReach || setting.isUnavailable)
        .onAppear { draft = setting.value == .null ? setting.editor?.emptyValue ?? .null : setting.value }
        .onChange(of: setting.value) {
            draft = setting.value == .null ? setting.editor?.emptyValue ?? .null : setting.value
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
                        RowButton(title: GlanceCopy.remove) { change(.list(setting.value.items.filter { $0 != item })) }
                    }
                }
            }
            Field(prompt: setting.label, text: $added) {
                let word = added.trimmingCharacters(in: .whitespaces)
                guard !word.isEmpty else { return }
                // The word stays in the field until Life keeps it, so a refused save loses nothing.
                change(.list(setting.value.items + [.string(word)])) { added = "" }
            }
        case .multi(let options):
            RowGroup {
                ForEach(options, id: \.self) { option in
                    let isOn = setting.value.items.contains(.string(option))
                    let label = setting.words(.string(option)) ?? option
                    Row(title: label) {
                        RowSwitch(title: label, isOn: isOn) { on in
                            change(
                                .list(
                                    options.filter { $0 == option ? on : setting.value.items.contains(.string($0)) }
                                        .map(SettingValue.string)))
                        }
                    }
                }
            }
        case .page:
            if let editor = setting.editor {
                StructuredSettingEditor(editor: editor, value: $draft)
                Button(GlanceCopy.save) { change(draft) }.buttonStyle(.pill(.filled))
            } else {
                Row(title: setting.words(setting.value) ?? SettingRow.notSet) { EmptyView() }
            }
        case .pills, .switch, .stepper, .unknown:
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

    /// His change through the row's confirm-and-write; `kept` once Life took it.
    private func change(_ value: SettingValue, kept: @escaping () -> Void = {}) {
        door.change(setting, to: value) { confirmed in
            failure = nil
            Task {
                failure = await life.changeSetting(setting, to: value, confirmed: confirmed)
                if failure == nil { kept() }
            }
        }
    }
}
