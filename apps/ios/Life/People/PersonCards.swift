import LifeWire
import LifeUI
import SwiftUI

struct PersonCards: View {
    let people: [Party]
    var pick: (Party) -> Void = { _ in }
    @State private var picked: String?
    @Environment(\.isEnabled) private var isEnabled

    var body: some View {
        HStack(spacing: Metrics.Spacing.s + 2) {
            ForEach(people, id: \.ref) { party in
                Button {
                    guard picked == nil else { return }
                    Motion.animate { picked = party.ref }
                    pick(party)
                } label: {
                    VStack(spacing: Metrics.Spacing.compact) {
                        Face(party: party, size: Metrics.disc)
                        // Wraps rather than cuts a name (a narrow card, larger text).
                        Text(party.name).font(.rowTitle).multilineTextAlignment(.center)
                        if let line = party.line {
                            Text(line).font(.meta).foregroundStyle(Palette.muted).multilineTextAlignment(.center)
                        }
                    }
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, Metrics.Spacing.m).padding(.horizontal, Metrics.Spacing.compact)
                    .card(Palette.tile)
                    .opacity(picked == party.ref || (picked == nil && isEnabled) ? 1 : Metrics.Opacity.earlier)
                }
                .buttonStyle(.plain).disabled(picked != nil)
                .accessibilityAddTraits(picked == party.ref ? .isSelected : [])
            }
        }
    }
}
