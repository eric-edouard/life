import LifeUI
import SwiftUI

/// A count in a small capsule of `color` (99 at most, then "99+"), on an icon's corner: the Duo's side bar, the compact
/// tabs. Its owner says the count to VoiceOver.
struct CountBadge: View {
    let count: Int
    let color: Color

    var body: some View {
        Text(count > 99 ? "99+" : "\(count)").font(.metaStrong).monospacedDigit().foregroundStyle(Palette.on)
            .padding(.horizontal, Metrics.Spacing.xs + Metrics.Spacing.hairlineGap)
            .frame(minWidth: Metrics.countBadge, minHeight: Metrics.countBadge)
            .pillFill(color).fixedSize()
            .accessibilityHidden(true)
    }
}
