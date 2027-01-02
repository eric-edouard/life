import LifeNavigation
import LifeReadState
import LifeWire
import LifeUI
import SwiftUI

/// How Life handles one matter or chat: his instructions on it, then the broader ones still deciding that reach it
/// (`InstructionsView.handling`), each saying where it comes from; "Add rule" opens a new instruction with its scope
/// fixed. How far Life goes is his words, read by the model (no mode of its own).
struct HowLifeHandles: View {
    let title: String
    let subject: InstructionSubject
    let name: String
    @Environment(LifeReachability.self) private var reachability
    @Environment(LifeSettingsActions.self) private var settingsActions
    @Environment(ReadStore<InstructionsView>.self) private var instructions
    @Environment(OutsideThreadDoor.self) private var door: OutsideThreadDoor?
    @State private var failure: String?
    @State private var zoomScope = UUID()

    var body: some View {
        let view = instructions.value
        let lines = view?.handling(own: Set(subject.own), reaching: subject.reaching) ?? (own: [], broader: [])
        VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
            MatterSectionHeading(title)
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
                let ruleSource = zoomID(zoomScope, "addRule-\(scope)")
                QuietChip("Add rule", symbol: "plus") {
                    door?.open(
                        .settings(.ownWords(OwnWords(scope: InstructionScope(scope: scope, name: name)))),
                        zoom: .from(ruleSource))
                }
                .pageZoomSource(ruleSource)
                .disabled(reachability.isOutOfReach)
            }
        }
        .task { if instructions.value == nil { await settingsActions.refreshInstructions() } }
    }

}
