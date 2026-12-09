import LifeConnector
import LifeUI
import SwiftUI

/// How Life handles one matter or chat: his instructions on it, then the broader ones still deciding that reach it
/// (`InstructionsView.handling`), each saying where it comes from; "Add rule" opens a new instruction with its scope
/// fixed. A matter also shows "How much Life does": its mode pills, written as a `matter:<id>` line.
struct HowLifeHandles: View {
    let title: String
    let subject: InstructionSubject
    let name: String
    /// A matter's id: its mode pills show.
    var matter: String?
    /// The matter's mode as Life holds it now (its own line or a broader one), shown when it has no line of its own.
    var mode: String?
    /// After a mode pick lands: the matter reads again, so its mode line agrees.
    var modeChanged: () async -> Void = {}
    @Environment(LifeStore.self) private var life
    @Environment(OutsideThreadDoor.self) private var door: OutsideThreadDoor?
    @State private var failure: String?

    var body: some View {
        let view = life.instructions.value
        let lines = view?.handling(own: Set(subject.own), reaching: subject.reaching) ?? (own: [], broader: [])
        VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
            MatterSectionHeading(title)
            if let matter, let modes = view?.modes { modePills(modes, matter: matter, own: lines.own) }
            if lines.own.isEmpty, lines.broader.isEmpty {
                Text("Follows your defaults.").font(.line).foregroundStyle(Palette.muted)
            }
            ForEach(lines.own) { InstructionLine(line: $0) }
            ForEach(lines.broader) { line in
                VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                    Text("From \(line.from)").font(.line).foregroundStyle(Palette.muted)
                    InstructionLine(line: line)
                }
            }
            if let failure { Text(failure).font(.line).foregroundStyle(Palette.flag) }
            if let scope = subject.own.first {
                QuietChip("Add rule", symbol: "plus") {
                    door?.open(.settings(.newInstruction(InstructionScope(scope: scope, name: name))))
                }
                .disabled(life.isOutOfReach)
            }
        }
        .task { if life.instructions.value == nil { await life.refreshInstructions() } }
    }

    /// "How much Life does" here: his mode on this matter, else his default's pill; a pick writes its line.
    private func modePills(_ modes: DefaultRow, matter: String, own: [Instruction]) -> some View {
        let (current, chosen) = modes.pick(on: own, effective: mode)
        return VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
            Caps("How much Life does")
            ChoicePills(
                choices: modes.choices.map(\.label),
                selection: Binding(
                    get: { chosen },
                    set: { picked in
                        guard picked != chosen || current == nil,
                            let request = modes.pick(picked, on: "matter:\(matter)", replacing: current)
                        else { return }
                        door.record(
                            request,
                            message: "Life will close open matters that match this rule and stay quiet on new ones.",
                            action: "Do nothing"
                        ) {
                            failure = nil
                            Task {
                                failure = await life.recordInstruction(request)
                                if failure == nil { await modeChanged() }
                            }
                        }
                    })
            )
            .disabled(life.isOutOfReach)
        }
    }
}
