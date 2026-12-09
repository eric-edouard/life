import LifeConnector
import LifeUI
import SwiftUI

// His instructions (`read_instructions`): in force by scope, each opened to change, end or delete; History of what was
// replaced or ended; Add, on Everything. Writes go through `record_instruction` (`via` `tap`) and `delete_from_memory`.

/// The lines in force, grouped as Life groups them; History in the top bar as its mark alone, so "Instructions" fits
/// whole on an iPhone (#2860), and Add floating under them.
struct InstructionsPage: View {
    @Binding var path: [SettingsPath]
    @Environment(LifeStore.self) private var life
    @State private var search = ""

    var body: some View {
        SettingsScroll {
            if let view = life.instructions.value {
                ForEach(view.groups) { group in
                    let lines = group.lines.filter { search.isEmpty || $0.matches(search) }
                    if !lines.isEmpty {
                        VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
                            Caps(group.title).accessibilityAddTraits(.isHeader)
                            ForEach(lines) { line in
                                InstructionLine(line: line) { path.append(.instruction(line.id)) }
                            }
                        }
                    }
                }
            } else {
                ReadWait(state: life.instructions)
            }
        }
        .navigationTitle("Instructions")
        .navigationBarTitleDisplayMode(.inline)
        .searchable(text: $search, prompt: "Search instructions")
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Button {
                    path.append(.history)
                } label: {
                    Glyph(.clock)
                }
                .accessibilityLabel("History")
                .accessibilityIdentifier(AID.instructionsHistory)
            }
        }
        .safeAreaBar(edge: .bottom) {
            Button {
                path.append(.instruction(nil))
            } label: {
                Label {
                    Text("Add")
                } icon: {
                    Glyph(.plus)
                }
            }
            .buttonStyle(.pill(.filled))
            .disabled(life.isOutOfReach)
            .accessibilityIdentifier(AID.instructionsAdd)
            .padding(.horizontal, Metrics.gutter).padding(.bottom, Metrics.Spacing.s)
        }
        .task { await life.refreshInstructions() }
    }
}

/// One line: its effect in his words (on its scope's name), his quoted words, when, until, and where a narrower line
/// holds instead.
struct InstructionLine: View {
    let line: Instruction
    var open: (() -> Void)?

    var body: some View {
        Group {
            if let open {
                Button(action: open) {
                    HStack(alignment: .top, spacing: Metrics.Spacing.m) {
                        words
                        RowValue()
                    }
                    .contentShape(.rect)
                }
                .buttonStyle(SpringPressStyle(pressedScale: 0.96))
            } else {
                words
            }
        }
        .opacity(line.replacedBy == nil && line.deciding != false ? 1 : Metrics.Opacity.dim)
    }

    private var words: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
            let effect = Text(line.label).foregroundStyle(line.effect == nil ? Palette.ai : Palette.fg)
            (line.name.map { Text("\($0): \(effect)") } ?? effect).font(.rowTitle)
            Text("“\(line.said)”").font(.body15).foregroundStyle(Palette.fg).fixedSize(
                horizontal: false, vertical: true)
            Text(meta).font(.line).foregroundStyle(Palette.muted)
            if let over = line.overriddenFor, !over.isEmpty {
                Text("Overridden for \(over.map { $0.name ?? $0.scope }.formatted(.list(type: .and)))")
                    .font(.heading).foregroundStyle(Palette.ai)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private var meta: String {
        [
            "Said \(line.at.formatted(.dateTime.day().month()))",
            line.until.map { "until \($0.formatted(.dateTime.day().month()))" },
        ]
        .compactMap(\.self).joined(separator: ", ")
    }
}

/// The lines replaced or ended, newest first; each turned on again as it was.
struct InstructionsHistoryPage: View {
    @Environment(OutsideThreadDoor.self) private var door: OutsideThreadDoor?
    @Environment(LifeStore.self) private var life
    @State private var failure: String?

    var body: some View {
        SettingsScroll {
            if let failure { Text(failure).font(.line).foregroundStyle(Palette.flag) }
            ForEach(life.instructions.value?.history ?? []) { line in
                VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                    InstructionLine(line: line)
                    QuietChip("Turn on again") {
                        let request = InstructionRequest(
                            scope: line.scope, text: line.text, said: line.text,
                            effect: line.effect, until: nil, replaces: nil)
                        door.record(request) {
                            Task { failure = await life.recordInstruction(request) }
                        }
                    }
                    .disabled(life.isOutOfReach)
                }
            }
        }
        .navigationTitle("History")
        .navigationBarTitleDisplayMode(.inline)
    }
}

/// A line opened (its effect, words and end changed; its scope fixed; ended or deleted), or a new one on Everything
/// or on the subject it was added from (`fixed`).
struct InstructionPage: View {
    let id: String?
    var fixed: InstructionScope?
    var saved: (() -> Void)?
    @Environment(LifeStore.self) private var life
    @Environment(OutsideThreadDoor.self) private var door: OutsideThreadDoor?
    @Environment(\.dismiss) private var dismiss
    @State private var effect = Instruction.noEffect
    @State private var text = ""
    /// nil keeps the opened line's own end (none for a new line).
    @State private var until: Until?
    @State private var showsAllEffects = false
    @State private var failure: String?
    @State private var isSaving = false

    /// When a line ends, from today.
    enum Until: String, CaseIterable, Hashable {
        case none = "No end", tomorrow = "Tomorrow", week = "In a week"

        func date(from now: Date) -> Date? {
            switch self {
            case .none: nil
            case .tomorrow: Calendar.current.date(byAdding: .day, value: 1, to: now)
            case .week: Calendar.current.date(byAdding: .day, value: 7, to: now)
            }
        }
    }

    private var view: InstructionsView? { life.instructions.value }
    private var line: Instruction? { id.flatMap { view?.line($0) } }
    private var effects: [InstructionsView.Effect] { view?.effects ?? [] }
    /// The effects offered, "Life follows this" first; all of them once More is tapped or the line's own is past the
    /// first ones (#2830).
    private var effectChoices: (labels: [String], shown: Int) {
        view?.effectChoices(selected: effect, shown: showsAllEffects ? .max : Self.firstEffects)
            ?? ([Instruction.noEffect], 1)
    }
    /// The ends on offer; an opened line's own end first, by its date.
    private var untilChoices: [(choice: Until?, name: String)] {
        (line?.until.map { [(nil, $0.formatted(.dateTime.day().month()))] } ?? [])
            + Until.allCases.map { ($0, $0.rawValue) }
    }
    /// The effects offered first; More shows them all.
    private static let firstEffects = 10

    var body: some View {
        SettingsScroll {
            part("Applies to") {
                Text(line?.name ?? fixed?.name ?? view?.groups.first { $0.kind == "all" }?.title ?? "Everything")
                    .font(.rowTitle)
            }
            part("Effect") {
                let choices = effectChoices
                ChoicePills(choices: Array(choices.labels.prefix(choices.shown)), selection: $effect)
                if choices.shown < choices.labels.count {
                    QuietChip("More effects", symbol: "ellipsis") { showsAllEffects = true }
                }
            }
            part(line == nil ? "Your words" : "Text") {
                Field(prompt: "What should Life do?", text: $text)
            }
            HStack {
                Text("Until").font(.rowTitle)
                Spacer()
                RowMenu(
                    title: "Until", choices: untilChoices, selection: until ?? (line?.until == nil ? Until.none : nil)
                ) {
                    until = $0
                }
            }
            if let line {
                part("You said") {
                    SaidMessage(text: line.said, line: line.at.formatted(.dateTime.day().month().year()))
                }
                HStack(spacing: Metrics.Spacing.s) {
                    Button("End now") {
                        door?.open(
                            .confirm(
                                .init(
                                    title: "End this rule?",
                                    message:
                                        "Life stops following this rule right away. You can restore it from History.",
                                    action: "End", isDestructive: true
                                ) { save(endingNow: true) }))
                    }.buttonStyle(.pill(.quiet, size: .row))
                    Button {
                        door?.open(
                            .confirm(
                                .init(
                                    title: "Delete this instruction?", message: line.said, action: "Delete",
                                    isDestructive: true
                                ) {
                                    Task {
                                        failure = await life.deleteInstruction(line.id, said: line.text)
                                        if failure == nil { dismiss() }
                                    }
                                }))
                    } label: {
                        Text("Delete").foregroundStyle(Palette.flag)
                    }
                    .buttonStyle(.pill(.quiet, size: .row))
                }
            }
            if let failure { Text(failure).font(.line).foregroundStyle(Palette.flag) }
        }
        .disabled(life.isOutOfReach)
        .navigationTitle(line == nil ? "Add" : "Instructions")
        .navigationBarTitleDisplayMode(.inline)
        .safeAreaBar(edge: .bottom) {
            Button("Save") { save(endingNow: false) }
                .buttonStyle(.pill(.filled, isBusy: isSaving))
                .disabled(text.trimmingCharacters(in: .whitespaces).isEmpty || life.isOutOfReach)
                .padding(.horizontal, Metrics.gutter).padding(.bottom, Metrics.Spacing.s)
        }
        .onAppear {
            guard let line else { return }
            effect = line.effect == nil ? Instruction.noEffect : line.label
            text = line.text
        }
    }

    private func part<Content: View>(_ label: String, @ViewBuilder _ content: () -> Content) -> some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
            Caps(label)
            content()
        }
    }

    private func save(endingNow: Bool) {
        let words = text.trimmingCharacters(in: .whitespaces)
        guard !words.isEmpty else { return }
        let now = life.now()
        // Ended now on Life's clock (#2829); else a day he picked, or the line's own end.
        let end: InstructionRequest.End? =
            endingNow ? .now : (until.map { $0.date(from: now) } ?? line?.until).map(InstructionRequest.End.at)
        let request = InstructionRequest(
            scope: line?.scope ?? fixed?.scope ?? "all", text: words, said: words,
            effect: effects.first { $0.label == effect }?.effect, until: end, replaces: line?.id)
        door.record(request) {
            isSaving = true
            Task {
                failure = await life.recordInstruction(request)
                isSaving = false
                if failure == nil { if let saved { saved() } else { dismiss() } }
            }
        }
    }
}
