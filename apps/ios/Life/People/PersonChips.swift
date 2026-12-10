import LifeWire
import LifeUI
import SwiftUI

struct PersonChips: View {

    let people: [Party]
    var pick: (Party) -> Void = { _ in }

    var body: some View {
        FlowLayout(spacing: Metrics.Spacing.s) {
            ForEach(people, id: \.ref) { party in
                Button {
                    pick(party)
                } label: {
                    HStack(spacing: Metrics.Spacing.s) {
                        Face(party: party, size: 24)
                        Text(party.isOwner ? "It’s me" : party.name).font(.lineStrong).accessibleLineLimit()
                    }
                    .padding(.vertical, Metrics.Spacing.xs).padding(.leading, Metrics.Spacing.xs)
                    .padding(.trailing, Metrics.Spacing.m)
                    .pillFill(Palette.tint)
                }
                .buttonStyle(.plain)
            }
        }
    }
}
