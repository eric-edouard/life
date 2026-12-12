import LifeWire
import LifeUI
import SwiftUI

struct OptionCard: View {
    let title: String
    let subtitle: String
    let isSelected: Bool
    var badge: String?
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack(spacing: Metrics.Spacing.m) {
                ZStack {
                    Circle()
                        .fill(isSelected ? Palette.fg : Palette.tint)
                        .frame(width: Metrics.Radius.sheet, height: Metrics.Radius.sheet)
                    if isSelected {
                        Circle()
                            .fill(Palette.on)
                            .frame(width: Metrics.Spacing.s, height: Metrics.Spacing.s)
                    }
                }
                VStack(alignment: .leading, spacing: Metrics.Spacing.optical) {
                    HStack(alignment: .firstTextBaseline, spacing: Metrics.Spacing.s) {
                        Text(title)
                            .font(.bodyStrong)
                            .foregroundStyle(Palette.fg)
                        if let badge {
                            Text(badge)
                                .font(.metaStrong)
                                .foregroundStyle(Palette.ai)
                        }
                    }
                    Text(subtitle)
                        .font(.line)
                        .foregroundStyle(Palette.muted)
                        .fixedSize(horizontal: false, vertical: true)
                }
                Spacer(minLength: 0)
            }
            .padding(.horizontal, Metrics.Spacing.l)
            .padding(.vertical, Metrics.Spacing.content)
            .card(isSelected ? Palette.wash : Color.clear)
            .card(isSelected ? Palette.card : Palette.tile)
            .contentShape(.rect)
        }
        .buttonStyle(SpringPressStyle(pressedScale: Metrics.Onboarding.optionCardPressScale))
        .motion(Motion.standard, value: isSelected)
        .accessibilityAddTraits(isSelected ? .isSelected : [])
    }
}
