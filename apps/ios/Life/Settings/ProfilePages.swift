import LifeNavigation
import LifeReadState
import LifeWire
import LifeUI
import SwiftUI

// His profile in Settings: what Life calls him, who he is, his goals, what Life may keep and the languages he reads,
// from `read_settings`' `profile`, each change one `change_directory_entry` (his directory's one writer).

/// One of Profile's editors.
extension ProfilePart {
    var title: String {
        switch self {
        case .called: "What Life calls you"
        case .about: "Who you are"
        case .goals: "Goals"
        case .mayKeep: "What Life may keep"
        case .languages: "Languages"
        }
    }

    /// Its value on Profile's row.
    func summary(_ profile: ProfileSummary) -> String? {
        switch self {
        case .called: profile.called
        case .about: profile.about
        case .goals: profile.goals.isEmpty ? nil : "\(profile.goals.count)"
        case .mayKeep: profile.mayKeep
        case .languages: profile.languages.joined(separator: ", ").nilIfEmpty
        }
    }
}

/// One editor of his profile.
struct ProfilePage: View {
    let part: ProfilePart
    @Environment(LifeStore.self) private var life
    @Environment(ReadStore<SettingsView>.self) private var settings
    @Environment(\.dismiss) private var dismiss
    @State private var text = ""
    @State private var failure: String?
    @State private var isSaving = false

    private var profile: ProfileSummary? { settings.value?.profile }

    var body: some View {
        SettingsScroll {
            // An editor starts from what is stored: opened on nothing, its Save would replace it.
            if let profile {
                switch part {
                case .called: field("Your name", initial: profile.called) { .called($0) }
                case .about: field("A short note about you", initial: profile.about) { .about($0) }
                case .mayKeep: field("What Life may and may not keep", initial: profile.mayKeep) { .mayKeep($0) }
                case .goals: GoalsEditor(goals: profile.goals)
                case .languages: LanguagesEditor(initial: profile.languages)
                }
            } else {
                ReadWait(state: settings[""])
            }
            if let failure { Text(failure).font(.line).foregroundStyle(Palette.flag) }
        }
        .disabled(life.isOutOfReach)
        .navigationTitle(part.title)
        .navigationBarTitleDisplayMode(.inline)
    }

    /// One line of his words and Save.
    private func field(
        _ prompt: String, initial: String?, change: @escaping (String) -> DirectoryEntryChange
    ) -> some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
            Field(prompt: prompt, text: $text)
            Button(GlanceCopy.save) {
                let words = text.trimmingCharacters(in: .whitespacesAndNewlines)
                (isSaving, failure) = (true, nil)
                Task {
                    failure = await life.changeDirectoryEntry(change(words))
                    isSaving = false
                    if failure == nil { dismiss() }
                }
            }
            .buttonStyle(.pill(.filled, isBusy: isSaving))
            .disabled(text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
        }
        .onAppear { text = initial ?? "" }
        // Opened by a link, the page draws before its read lands: words he hasn't touched follow the stored ones.
        .onChange(of: initial) { old, new in
            if text == old ?? "" { text = new ?? "" }
        }
    }
}

/// His goals in his order: each moved up or down, or removed after "Remove this goal?"; one added last.
private struct GoalsEditor: View {
    let goals: [ProfileSummary.Goal]
    @Environment(LifeStore.self) private var life
    @Environment(OutsideThreadDoor.self) private var door: OutsideThreadDoor?

    @State private var added = ""
    @State private var editing: Int?
    @State private var edited = ""
    @State private var failure: String?

    var body: some View {
        if goals.isEmpty {
            Text("No goals yet.").font(.line).foregroundStyle(Palette.muted)
        } else {
            RowGroup {
                ForEach(Array(goals.enumerated()), id: \.element.id) { index, goal in
                    VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
                        Row(title: goal.text) {
                            move(index, by: -1, label: "Move up")
                            move(index, by: 1, label: "Move down")
                            RowButton(title: GlanceCopy.edit) {
                                editing = goal.number; edited = goal.text
                            }
                            RowButton(title: GlanceCopy.remove) { remove(goal) }
                        }
                        if editing == goal.number {
                            Field(prompt: "Goal", text: $edited)
                            RowButton(title: GlanceCopy.save) {
                                let text = edited.trimmingCharacters(in: .whitespacesAndNewlines)
                                guard !text.isEmpty else { return }
                                write(.editGoal(number: goal.number, text: text)) { editing = nil }
                            }
                            RowButton(title: PhoneCopy.cancel) { editing = nil }
                        }
                    }
                }
            }
            .padding(.horizontal, -Metrics.gutter)
        }
        Field(prompt: "Add a goal", text: $added)
        Button("Add goal") {
            let words = added.trimmingCharacters(in: .whitespacesAndNewlines)
            write(.addGoal(words)) { added = "" }
        }
        .buttonStyle(.pill(.filled))
        .disabled(added.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
        if let failure { Text(failure).font(.line).foregroundStyle(Palette.flag) }
    }

    private func move(_ index: Int, by step: Int, label: String) -> some View {
        let to = index + step
        return Button {
            editing = nil
            var order = goals.map(\.number)
            order.swapAt(index, to)
            write(.reorderGoals(order, said: "\(label): \(goals[index].text)"))
        } label: {
            // The fold mark points up; down is the same mark turned.
            Glyph(.fold, size: 14).foregroundStyle(Palette.fg).rotationEffect(.degrees(step > 0 ? 180 : 0))
                .frame(width: Metrics.tapTarget, height: Metrics.tapTarget).contentShape(.rect)
        }
        .buttonStyle(SpringPressStyle(pressedScale: 0.96))
        .disabled(!goals.indices.contains(to))
        .opacity(goals.indices.contains(to) ? 1 : Metrics.Opacity.faded)
        .accessibilityLabel(label)
    }

    private func remove(_ goal: ProfileSummary.Goal) {
        door?.open(
            .confirm(
                .init(
                    title: "Remove this goal?", message: "Life stops steering toward this goal.",
                    action: GlanceCopy.remove,
                    isDestructive: true
                ) {
                    editing = nil; write(.removeGoal(goal))
                }))
    }

    private func write(_ change: DirectoryEntryChange, kept: @escaping () -> Void = {}) {
        failure = nil
        Task {
            failure = await life.changeDirectoryEntry(change)
            if failure == nil { kept() }
        }
    }

}

/// The languages he reads, in order, written together on Save.
private struct LanguagesEditor: View {
    let initial: [String]
    @Environment(LifeStore.self) private var life
    @Environment(\.dismiss) private var dismiss
    @State private var codes: [String] = []
    @State private var added = ""
    @State private var failure: String?
    @State private var isSaving = false

    var body: some View {
        RowGroup {
            ForEach(codes, id: \.self) { code in
                Row(title: code) {
                    RowButton(title: GlanceCopy.remove) { codes.removeAll { $0 == code } }
                }
            }
        }
        .padding(.horizontal, -Metrics.gutter)
        Field(prompt: "Language code, like en or fr", text: $added) {
            let code = added.trimmingCharacters(in: .whitespaces)
            guard !code.isEmpty, !codes.contains(code) else { return }
            codes.append(code)
            added = ""
        }
        Button(GlanceCopy.save) {
            save()
        }
        .buttonStyle(.pill(.filled, isBusy: isSaving))
        .disabled(codes.isEmpty || codes == initial)
        .onAppear { codes = initial }
        .onChange(of: initial) { old, new in
            if codes == old { codes = new }
        }
        if let failure { Text(failure).font(.line).foregroundStyle(Palette.flag) }
    }
    private func save() {
        (isSaving, failure) = (true, nil)
        Task {
            failure = await life.changeDirectoryEntry(.languages(codes))
            isSaving = false
            if failure == nil { dismiss() }
        }
    }

}
