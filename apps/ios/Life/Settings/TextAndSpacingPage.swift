import LifeWire
import LifeUI
import SwiftUI

/// His thread's design basics (`DesignCatalog`: the bundled definitions, the live values) in three parts, each with its
/// stepper or choices, its default and Reset; Undo takes back the last change, Reset all puts every one back after
/// "Are you sure?". Every pick is one `change_design`, the thread drawing the catalog read after.
struct TextAndSpacingPage: View {
    @Environment(LifeStore.self) private var life
    @Environment(\.designCatalog) private var designCatalog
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
        .navigationTitle(GlanceCopy.textAndSpacing)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Menu {
                    Button(GlanceCopy.undo) { write(.undo) }
                    Button(GlanceCopy.resetAll, role: .destructive, action: confirmResetAll)
                } label: {
                    Glyph(.undo).accessibilityLabel(GlanceCopy.undo)
                }
                .disabled(life.isOutOfReach)
            }
        }
    }

    private func title(_ group: Basic.Group) -> String {
        switch group {
        case .text: GlanceCopy.text
        case .spacing: "Spacing"
        case .messages: "Your messages"
        }
    }

    private func value(_ basic: Basic) -> String { pending[basic.name] ?? designCatalog.value(basic.name) }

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

    private func set(_ basic: Basic, _ value: String) {
        pending[basic.name] = value
        write(.set(basic.name, to: value)) {
            if pending[basic.name] == value { pending[basic.name] = nil }
        }
    }

    private func confirmResetAll() {
        door?.open(
            .confirm(
                .init(
                    title: "Reset text and spacing?",
                    message: "Puts every text and spacing setting back to its default.",
                    action: GlanceCopy.resetAll, isDestructive: true
                ) {
                    write(.resetAll)
                }))
    }

    private func write(_ change: DesignChange, then: @escaping () -> Void = {}) {
        failure = nil
        let previous = lastWrite
        lastWrite = Task {
            await previous?.value
            failure = await life.changeDesign(change)
            then()
        }
    }
}
