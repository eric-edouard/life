import LifeWire
import LifeUI
import SwiftUI

struct PersonChips: View {
    private static let badgeSize: CGFloat = 24

    let people: [Party]
    var selectedRef: String? = nil
    var nameSomeone: (() -> Void)? = nil
    var pick: (Party) -> Void = { _ in }

    var body: some View {
        FlowLayout(spacing: Metrics.Spacing.s) {
            ForEach(people, id: \.ref) { party in
                let isSelected = selectedRef == party.ref
                let isDimmed = selectedRef != nil && !isSelected
                Button {
                    pick(party)
                } label: {
                    HStack(spacing: Metrics.Spacing.s) {
                        if isSelected {
                            Glyph(.tick, size: 14)
                                .foregroundStyle(Palette.ok)
                                .frame(width: Self.badgeSize, height: Self.badgeSize)
                                .background(Palette.ok.opacity(Metrics.Opacity.wash), in: .circle)
                                .transition(.scale.combined(with: .opacity))
                        } else {
                            Face(party: party, size: Self.badgeSize)
                        }
                        Text(party.isOwner ? "It’s me" : party.name).font(.lineStrong).accessibleLineLimit()
                    }
                    .padding(.vertical, Metrics.Spacing.xs).padding(.leading, Metrics.Spacing.xs)
                    .padding(.trailing, Metrics.Spacing.m)
                    .pillFill(isSelected ? Palette.glass : Palette.tint)
                    .scaleEffect(isSelected ? 1.03 : 1)
                    .opacity(isDimmed ? Metrics.Opacity.dim : 1)
                    .frame(minHeight: Metrics.tapTarget).contentShape(.rect)
                }
                .buttonStyle(.plain)
                .motion(Motion.pillApproved, value: isSelected)
                .motion(Motion.standard, value: isDimmed)
            }
            if let nameSomeone {
                let isDimmed = selectedRef != nil
                Button(action: nameSomeone) {
                    HStack(spacing: Metrics.Spacing.xs) {
                        Glyph(.plus, size: 15)
                        Text("Name someone").font(.lineStrong).accessibleLineLimit()
                    }
                    .foregroundStyle(Palette.fg)
                    .padding(.vertical, Metrics.Spacing.xs)
                    .padding(.horizontal, Metrics.Spacing.m)
                    .pillFill(Palette.glass)
                    .opacity(isDimmed ? Metrics.Opacity.dim : 1)
                    .frame(minHeight: Metrics.tapTarget).contentShape(.rect)
                }
                .buttonStyle(.plain)
                .identified(AID.voicesNameSomeone)
                .motion(Motion.standard, value: isDimmed)
            }
        }
    }
}
