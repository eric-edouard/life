import LifeUI
import SwiftUI
import UIKit

/// A long task's mark: a still ring in `muted` that fills at each milestone (docs/brand.md). It never turns, so it never
/// reads as a spinner (owner, 26 Nov 2026).
struct StillRing: View {
    /// 0 to 1.
    let progress: Double
    @ScaledMetric private var size = Metrics.pieSmall

    init(progress: Double, size: CGFloat = Metrics.pieSmall) {
        self.progress = progress
        _size = ScaledMetric(wrappedValue: size)
    }

    var body: some View {
        let stroke = size * 0.16
        // Half the stroke hangs outside the circle.
        let overhang = stroke / 2
        return ZStack {
            Circle().stroke(Palette.muted.opacity(Metrics.Opacity.wash * 2), lineWidth: stroke)
            Circle().trim(from: 0, to: max(progress, 0.06)).stroke(
                Palette.muted, style: StrokeStyle(lineWidth: stroke, lineCap: .round)
            )
            .rotationEffect(.degrees(-90))
        }
        .padding(overhang).frame(width: size, height: size).accessibilityLabel(UICopy.underWay).accessibilityValue(
            Text(progress, format: .percent.precision(.fractionLength(0))))
    }
}
