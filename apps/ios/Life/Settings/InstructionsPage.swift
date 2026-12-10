import LifeNavigation
import LifeWire
import LifeUI
import SwiftUI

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
        .navigationTitle(GlanceCopy.instructions)
        .navigationBarTitleDisplayMode(.inline)
        .searchable(text: $search, prompt: "Search instructions")
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Button {
                    path.append(.history)
                } label: {
                    Glyph(.clock)
                }
                .accessibilityLabel(GlanceCopy.history)
                .accessibilityIdentifier(AID.instructionsHistory)
            }
        }
        .safeAreaBar(edge: .bottom) {
            Button {
                path.append(.instruction(nil))
            } label: {
                Label {
                    Text(GlanceCopy.add)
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
