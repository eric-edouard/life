import LifeNavigation
import LifeWire
import LifeUI
import SwiftUI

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
                            restore(request)
                        }
                    }
                    .disabled(life.isOutOfReach)
                }
            }
        }
        .navigationTitle(GlanceCopy.history)
        .navigationBarTitleDisplayMode(.inline)
    }
    private func restore(_ request: InstructionRequest) { Task { failure = await life.recordInstruction(request) } }

}
