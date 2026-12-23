import LifeWire
import LifeUI
import SwiftUI

/// Numbered steps on a tile (the design's `.steps`): what to tap, in order. Each step is Markdown (its **bold**).
struct NumberedSteps: View {
    let steps: [String]
    @ScaledMetric private var badgeSize = Metrics.Spacing.l

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
            ForEach(Array(steps.enumerated()), id: \.offset) { i, step in
                HStack(spacing: Metrics.Spacing.s) {
                    Text("\(i + 1)").font(.metaStrong).frame(minWidth: badgeSize, minHeight: badgeSize).background(
                        Palette.tint, in: .circle)
                    Text(LocalizedStringKey(step)).font(.line).fixedSize(horizontal: false, vertical: true)
                }
            }
        }
        .padding(.horizontal, Metrics.Spacing.content).padding(.vertical, Metrics.Spacing.m)
        .frame(maxWidth: .infinity, alignment: .leading)
        .card(Palette.tile)
    }
}
