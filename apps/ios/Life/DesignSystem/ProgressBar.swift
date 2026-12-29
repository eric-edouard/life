import LifeUI
import SwiftUI

/// The one progress bar: how much of something counted is done or left, `fg` on a `tint` track. With no count yet it is a wait,
/// which is the `Spinner`'s.
struct ProgressBar: View {
    /// 0 to 1.
    let value: Double

    private var done: Double { min(max(value, 0), 1) }

    var body: some View {
        Palette.tint
            .overlay(alignment: .leading) {
                GeometryReader { room in Palette.fg.frame(width: room.size.width * done) }
            }
            .clipShape(.capsule)
            .frame(height: Metrics.Spacing.xs)
            .motion(Motion.standard, value: done)
            .accessibilityElement()
            .accessibilityValue(Text(done, format: .percent.precision(.fractionLength(0))))
            .accessibilityAddTraits(.updatesFrequently)
    }
}
