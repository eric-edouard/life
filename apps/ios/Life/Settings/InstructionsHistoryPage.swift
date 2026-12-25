import LifeReadState
import LifeWire
import LifeUI
import SwiftUI

struct InstructionsHistoryPage: View {
    @Environment(LifeReachability.self) private var reachability
    @Environment(LifeSettingsActions.self) private var settingsActions
    @Environment(ReadStore<InstructionsView>.self) private var instructions
    @Environment(OutsideThreadDoor.self) private var door
    @State private var failure: String?
    @State private var isSaving = false

    var body: some View {
        SettingsScroll {
            if let failure { Text(failure).font(.line).foregroundStyle(Palette.flag) }
            let history = instructions.value?.genericHistory ?? []
            if instructions.value == nil {
                ReadWait(state: instructions[""])
            } else if history.isEmpty {
                SettingsNote(text: "No earlier instructions")
            }
            ForEach(history) { line in
                VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                    Text(line.at.formatted()).font(.line).foregroundStyle(Palette.muted)
                    InstructionLine(line: line)
                    if line.said != line.text {
                        SaidMessage(text: line.said, line: PhoneCopy.youSaid)
                    }
                    if let request = line.restoration(at: reachability.now()) {
                        QuietChip("Restore") { confirm(request) }
                            .disabled(reachability.isOutOfReach || isSaving)
                    }
                }
            }
        }
        .navigationTitle("Earlier instructions")
        .navigationBarTitleDisplayMode(.inline)
    }

    private func confirm(_ request: InstructionRequest) {
        let current = instructions.value?.groups.flatMap(\.lines).first { $0.id == request.replaces }
        let change =
            current.map { "This replaces the whole current instruction:\n\n\($0.text)" }
            ?? "Life will follow this again."
        let end = request.until == nil ? " It will have no end date." : ""
        door.open(
            .confirm(
                .init(
                    title: "Restore this?", message: change + end, action: "Restore",
                    isDestructive: current != nil
                ) {
                    isSaving = true
                    Task {
                        failure = await settingsActions.applyOwnerInstruction(request)
                        isSaving = false
                    }
                }), zoom: .system)
    }
}
