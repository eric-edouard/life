import LifeUI
import SwiftUI

/// Who does what of one task: Life's part in `ai`, his in `fg`. The parts slide when the choice changes.
struct ShareBar: View {
    /// Life's part, from 0 to 1.
    let share: Double
    var height = Metrics.Settings.bar

    var body: some View {
        GeometryReader { space in
            let gap: CGFloat = share > 0 && share < 1 ? Metrics.Spacing.tight : 0
            let life = max(0, space.size.width * share - gap / 2)
            HStack(spacing: gap) {
                RoundedRectangle(cornerRadius: height / 2, style: .continuous).fill(Palette.ai).frame(width: life)
                RoundedRectangle(cornerRadius: height / 2, style: .continuous).fill(Palette.fg)
                    .frame(width: max(0, space.size.width - life - gap))
            }
        }
        .frame(height: height)
        .motion(Motion.morph, value: share)
        .accessibilityHidden(true)
    }
}
