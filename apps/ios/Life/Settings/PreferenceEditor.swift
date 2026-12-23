import LifeNavigation
import LifeReadState
import LifeWire
import LifeUI
import SwiftUI

/// One editable paragraph. The request keeps the version that was opened, even if Life refreshes.
struct PreferenceEditor: View {
    let line: Instruction?
    var fixed: InstructionScope?
    let done: () -> Void
    @Environment(LifeStore.self) private var life
    @Environment(ReadStore<InstructionsView>.self) private var instructions
    @Environment(OutsideThreadDoor.self) private var door
    @State private var effect: String?
    @State private var text = ""
    @State private var scope = ""
    @State private var until: Until?
    @State private var failure: String?
    @State private var isSaving = false
    @State private var more = false

    init(line: Instruction?, fixed: InstructionScope? = nil, done: @escaping () -> Void) {
        self.line = line
        self.fixed = fixed
        self.done = done
        _effect = State(initialValue: line?.effect == nil ? Instruction.noEffect : line?.label)
        _text = State(initialValue: line?.text ?? "")
        _scope = State(initialValue: line?.scope ?? "")
    }

    @FocusState private var focused: Bool

    enum Until: String, CaseIterable, Hashable {
        case none = "No end", tomorrow = "Tomorrow", week = "In a week"

        func end(from now: Date) -> InstructionRequest.End? {
            switch self {
            case .none: .never
            case .tomorrow, .week:
                Calendar.current.date(byAdding: .day, value: self == .week ? 7 : 1, to: now).map(
                    InstructionRequest.End.at)
            }
        }
    }

    private var untilChoices: [(choice: Until?, name: String)] {
        (line?.until.map { [(nil, $0.formatted(.dateTime.day().month()))] } ?? [])
            + Until.allCases.map { ($0, $0.rawValue) }
    }

    private var effects: [InstructionsView.Effect] { instructions.value?.effects ?? [] }
    private var words: String { text.trimmingCharacters(in: .whitespacesAndNewlines) }

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
            if let context = fixed?.name ?? line?.context {
                SettingsNote(text: context)
            }
            DictationField(prompt: "What should Life do?", text: $text, axis: .vertical, focused: $focused)
                .font(.body15).foregroundStyle(Palette.fg)
            if let failure { Text(failure).font(.line).foregroundStyle(Palette.flag) }
            HStack {
                QuietChip(GlanceCopy.save, isBusy: isSaving, isPrimary: true) { save() }
                    .disabled(words.isEmpty || life.isOutOfReach)
                QuietChip("Cancel") { done() }
                Spacer()
                QuietChip(title: more ? PhoneCopy.less : PhoneCopy.more) {
                    focused = false
                    more.toggle()
                }
            }
            if let end = until?.rawValue ?? line?.until?.formatted() {
                SettingsNote(text: end)
            }
            if more { options }
        }
        .disabled(isSaving)
        .onAppear { focused = true }
    }

    private var options: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
            HStack {
                Text("Until")
                Spacer()
                RowMenu(
                    title: "Until", choices: untilChoices, selection: until ?? (line?.until == nil ? Until.none : nil)
                ) {
                    until = $0
                }
            }
            if fixed == nil, line?.effect == nil, effect == Instruction.noEffect {
                DictationField(prompt: "Applies to everyone unless specified", text: $scope, axis: .vertical)
            }
            if let view = instructions.value,
                fixed != nil || line?.effect != nil || Instruction.isGlobalScope(scope)
            {
                let choices = view.effectChoices(selected: effect, shown: .max).labels
                RowMenu(
                    title: "Control",
                    choices: choices.filter { label in
                        line?.effect == "alert" || !effects.contains { $0.label == label && $0.effect == "alert" }
                    }.map { ($0, $0) }, selection: effect ?? Instruction.noEffect
                ) { effect = $0 }
            }
            if effects.contains(where: { $0.label == effect && $0.effect == "direct" }) {
                SettingsNote(text: "You still approve each message before Life sends it.")
            }
            if effects.contains(where: { $0.label == effect && $0.effect == "quiet" }) {
                SettingsNote(text: "This covers Life’s notifications only, not other apps’.")
            }
            if let line, line.said != line.text { SaidMessage(text: line.said, line: PhoneCopy.youSaid) }
            if let line {
                HStack {
                    QuietChip("End now") { confirm(line, deleting: false) }
                    QuietChip("Delete") { confirm(line, deleting: true) }
                }
            }
        }.font(.line).foregroundStyle(Palette.muted)
    }

    private func confirm(_ line: Instruction, deleting: Bool) {
        door.open(
            .confirm(
                .init(
                    title: deleting ? "Delete this preference?" : "End this preference?",
                    message: deleting ? line.text : "Life will stop following it. You can restore it from History.",
                    action: deleting ? "Delete" : "End", isDestructive: true
                ) {
                    if deleting {
                        perform { await life.deleteInstruction(line.id, said: line.text) }
                    } else {
                        let request = InstructionRequest(
                            scope: line.scope, about: line.about, text: line.text,
                            said: line.text, effect: line.effect, until: .now, replaces: line.id)
                        perform { await life.applyOwnerInstruction(request) }
                    }
                }))
    }

    private func save() {
        let subject = scope.trimmingCharacters(in: .whitespacesAndNewlines)
        let selected = effects.first { $0.label == effect }?.effect
        guard selected != nil || effect == Instruction.noEffect else {
            failure = "Couldn’t load the control. Reopen Preferences to try again."
            return
        }
        let request = InstructionRequest(
            scope: fixed?.scope ?? (subject.isEmpty ? "everything" : subject),
            about: line?.about ?? fixed?.scope ?? "all", text: words, said: words,
            effect: selected ?? (line?.effect == nil ? nil : "none"), until: until?.end(from: life.now()),
            replaces: line?.id)
        perform { await life.applyOwnerInstruction(request) }
    }

    private func perform(_ action: @escaping @MainActor () async -> String?) {
        guard !isSaving, !life.isOutOfReach else { return }
        isSaving = true
        Task {
            failure = await action()
            isSaving = false
            if failure == nil { done() }
        }
    }
}
