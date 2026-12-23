import LifeNavigation
import LifeReadState
import LifeWire
import LifeUI
import SwiftUI

struct InstructionsPage: View {
    @Binding var path: [SettingsPath]
    @Environment(LifeStore.self) private var life
    @Environment(ReadStore<InstructionsView>.self) private var instructions
    @State private var search = ""
    // Keep the opened paragraph and its revision stable through background refreshes.
    @State private var edit: Edit?

    private struct Edit {
        let lines: [Instruction]
        let id: String?
    }

    var body: some View {
        SettingsScroll {
            if let view = instructions.value {
                let lines = edit?.lines ?? view.groups.flatMap(\.lines).filter { search.isEmpty || $0.matches(search) }
                if let edit, edit.id == nil {
                    PreferenceEditor(line: nil) { self.edit = nil }
                } else if lines.isEmpty {
                    SettingsNote(
                        text: search.isEmpty ? "Tell Life how you like things done." : "No matching preferences")
                }
                if edit == nil, !lines.isEmpty {
                    SettingsNote(text: "Tap a preference to change it.")
                }
                ForEach(lines) { line in
                    if edit?.id == line.id {
                        PreferenceEditor(line: line) { edit = nil }
                    } else {
                        InstructionLine(line: line) { edit = Edit(lines: lines, id: line.id) }
                            .disabled(edit != nil || life.isOutOfReach)
                            .opacity(edit == nil ? 1 : Metrics.Opacity.dim)
                    }
                }
            } else {
                ReadWait(state: instructions[""])
            }
        }
        .interactiveDismissDisabled(edit != nil)
        .navigationBarBackButtonHidden(edit != nil)
        .navigationTitle(GlanceCopy.instructions)
        .navigationBarTitleDisplayMode(.inline)
        .searchable(text: $search, prompt: "Search preferences")
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Button {
                    path.append(.history)
                } label: {
                    Glyph(.clock)
                }
                .accessibilityLabel(GlanceCopy.history)
                .accessibilityIdentifier(AID.instructionsHistory)
                .disabled(edit != nil)
            }
            ToolbarItem(placement: .topBarTrailing) {
                Button {
                    search = ""
                    edit = Edit(lines: instructions.value?.groups.flatMap(\.lines) ?? [], id: nil)
                } label: {
                    Glyph(.plus)
                }
                .accessibilityLabel("Add preference")
                .accessibilityIdentifier(AID.instructionsAdd)
                .disabled(edit != nil || life.isOutOfReach || instructions.value == nil)
            }
        }
        .task { await life.refreshInstructions() }
    }
}
