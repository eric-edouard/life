import LifeConnector
import LifeUI
import SwiftUI

/// His thread's design basics (`DesignCatalog`: the bundled definitions, the live values) in three parts, each with its
/// stepper or choices, its default and Reset; Undo takes back the last change, Reset all puts every one back after
/// "Are you sure?". Every pick is one `change_design`, the thread drawing the catalog read after.
struct TextAndSpacingPage: View {
    @Environment(LifeStore.self) private var life
    @Environment(OutsideThreadDoor.self) private var door: OutsideThreadDoor?
    /// His picks on their way, shown at once.
    @State private var pending: [String: String] = [:]
    @State private var failure: String?
    /// The write under way: each waits for the one before, so Life keeps his picks in the order he made them.
    @State private var lastWrite: Task<Void, Never>?

    private typealias Basic = DesignCatalog.BasicDefinition

    var body: some View {
        SettingsScroll {
            if let failure { Text(failure).font(.line).foregroundStyle(Palette.flag) }
            ForEach(Basic.Group.allCases, id: \.self) { group in
                VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
                    Caps(title(group)).accessibilityAddTraits(.isHeader)
                    ForEach(DesignCatalog.basicDefinitions.filter { $0.group == group }) { basic in
                        row(basic)
                    }
                }
            }
        }
        .disabled(life.isOutOfReach)
        .navigationTitle("Text and spacing")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Menu {
                    Button("Undo") { write([.undo]) }
                    Button("Reset all", role: .destructive, action: confirmResetAll)
                } label: {
                    Glyph(.undo).accessibilityLabel("Undo")
                }
                .disabled(life.isOutOfReach)
            }
        }
    }

    private func title(_ group: Basic.Group) -> String {
        switch group {
        case .text: "Text"
        case .spacing: "Spacing"
        case .messages: "Your messages"
        }
    }

    private func value(_ basic: Basic) -> String { pending[basic.name] ?? life.designCatalog.value(basic.name) }

    private func row(_ basic: Basic) -> some View {
        let now = value(basic)
        return VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
            Text(basic.description).font(.rowTitle).foregroundStyle(Palette.fg)
                .fixedSize(horizontal: false, vertical: true)
            if let choices = basic.choices {
                ChoicePills(choices: choices, selection: Binding(get: { now }, set: { set(basic, $0) }))
            } else if let min = basic.min, let max = basic.max {
                SettingStepper(
                    value: Binding(get: { Int(Double(now) ?? min) }, set: { set(basic, "\($0)") }),
                    range: Int(min)...Int(max), step: basic.name.hasSuffix(".weight") ? 50 : 1)
            }
            DefaultLine(word: basic.default, differs: now != basic.default) { set(basic, basic.default) }
        }
    }

    private func set(_ basic: Basic, _ value: String) { set([(basic, value)]) }

    /// His picks shown at once, then written in order; each shows Life's value once its own write is done.
    private func set(_ picks: [(Basic, String)]) {
        for (basic, value) in picks { pending[basic.name] = value }
        write(picks.map { .set($0.0.name, to: $0.1) }) {
            for (basic, value) in picks where pending[basic.name] == value { pending[basic.name] = nil }
        }
    }

    private func confirmResetAll() {
        door?.open(
            .confirm(
                .init(
                    title: "Reset text and spacing?",
                    message: "Puts every text and spacing setting back to its default.",
                    action: "Reset all", isDestructive: true
                ) {
                    // ponytail: one change_design per changed basic, in one run; a batch change when Life offers one.
                    set(DesignCatalog.basicDefinitions.filter { value($0) != $0.default }.map { ($0, $0.default) })
                }))
    }

    private func write(_ changes: [DesignChange], then: @escaping () -> Void = {}) {
        failure = nil
        let previous = lastWrite
        lastWrite = Task {
            await previous?.value
            for change in changes {
                if let why = await life.changeDesign(change) {
                    failure = why
                    break
                }
            }
            then()
        }
    }
}
