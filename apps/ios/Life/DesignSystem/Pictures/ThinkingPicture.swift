import LifeNavigation
import LifeUI
import LifeWire
import SwiftUI

/// How hard an AI thinks: its mark, then a wave of dots, more of them the deeper it goes. Small, it leads a card and
/// the card's words say it; else its own words stand under it.
struct ThinkingPicture: View {
    let product: KnownProduct?
    let name: String
    let depth: ThinkingDepth
    var isSmall = false

    var body: some View {
        VStack(spacing: Metrics.Spacing.s) {
            HStack(spacing: isSmall ? Metrics.Spacing.m : Metrics.Spacing.l) {
                ProductTile(
                    product: product, name: name,
                    size: isSmall ? Metrics.tapTarget : Metrics.Settings.thinkingMark, isRound: true)
                ThinkingDots(depth: depth, gap: isSmall ? Metrics.Spacing.xs : Metrics.Spacing.compact)
            }
            .frame(maxWidth: .infinity, alignment: isSmall ? .leading : .center)
            if !isSmall, let words = depth.words {
                Text(words).font(.line).foregroundStyle(Palette.muted).multilineTextAlignment(.center)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .padding(.vertical, isSmall ? Metrics.Spacing.zero : Metrics.Spacing.s)
        .accessibilityElement(children: .combine)
    }
}

private struct ThinkingDots: View {
    let depth: ThinkingDepth
    let gap: CGFloat
    @Environment(\.accessibilityReduceMotion) private var isStill

    var body: some View {
        HStack(spacing: gap) {
            ForEach(0..<ThinkingDepth.dots, id: \.self) { index in
                let isFull = index < depth.full
                Circle().fill(isFull ? Palette.ai : Palette.line)
                    .opacity(isFull && !depth.isSet ? Metrics.Opacity.faded : 1)
                    .frame(width: Metrics.Settings.thinkingDot, height: Metrics.Settings.thinkingDot)
                    .offset(y: CGFloat(index % 3 - 1) * Metrics.Settings.thinkingWave)
                    .animation(isStill ? nil : Motion.standard.delay(Double(index) * 0.018), value: depth)
            }
        }
        .accessibilityHidden(true)
    }
}
