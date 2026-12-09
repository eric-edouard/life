import LifeConnector
import LifeUI
import SwiftUI

/// How Life handles one matter or chat: his instructions on it, then the broader ones still deciding that reach it
/// (`InstructionsView.handling`), each saying where it comes from; "Add rule" opens a new instruction with its scope
/// fixed. A matter also shows "How much Life does": its mode pills, written as a `matter:<id>` line.
struct HowLifeHandles: View {
    let title: String
    /// The subject's own scopes (its rule goes on the first), and the broader ones reaching it.
    let own: [String]
    var reaching: Set<String> = []
    let name: String
    /// A matter's id: its mode pills show.
    var matter: String?
    @Environment(LifeStore.self) private var life
    @Environment(OutsideThreadDoor.self) private var door: OutsideThreadDoor?
    @State private var failure: String?

    var body: some View {
        let view = life.instructions.value
        let lines = view?.handling(own: Set(own), reaching: reaching) ?? (own: [], broader: [])
        VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
            MatterSectionHeading(title)
            if let matter, let modes = view?.modes { modePills(modes, matter: matter, own: lines.own) }
            if lines.own.isEmpty, lines.broader.isEmpty {
                Text("Follows your defaults.").font(.line).foregroundStyle(Palette.muted)
            }
            ForEach(lines.own) { InstructionLine(line: $0) }
            ForEach(lines.broader) { line in
                VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                    Text("From \(line.name ?? "Everything")").font(.line).foregroundStyle(Palette.muted)
                    InstructionLine(line: line)
                }
            }
            if let failure { Text(failure).font(.line).foregroundStyle(Palette.flag) }
            if let scope = own.first {
                QuietChip("Add rule", symbol: "plus") {
                    door?.open(.settings(.newInstruction(InstructionScope(scope: scope, name: name))))
                }
                .disabled(life.isOutOfReach)
            }
        }
        .task { if life.instructions.value == nil { await life.refreshInstructions() } }
    }

    /// "How much Life does" here: his mode on this matter, else the default's pill; a pick replaces its line.
    private func modePills(_ modes: DefaultRow, matter: String, own: [Instruction]) -> some View {
        let effects = Set(modes.choices.compactMap(\.effect))
        let current = own.first { $0.effect.map(effects.contains) == true }
        let chosen = modes.choices.first { $0.effect == current?.effect }?.label ?? ""
        return VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
            Caps("How much Life does")
            ChoicePills(
                choices: modes.choices.map(\.label),
                selection: Binding(
                    get: { chosen },
                    set: { picked in
                        let effect = modes.choices.first { $0.label == picked }?.effect
                        guard picked != chosen,
                            let request = modes.pick(
                                effect.map(SettingValue.string) ?? .null, on: "matter:\(matter)",
                                replacing: current.map { ($0.id, $0.effect) })
                        else { return }
                        failure = nil
                        Task { failure = await life.recordInstruction(request) }
                    })
            )
            .disabled(life.isOutOfReach)
        }
    }
}
