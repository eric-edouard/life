import LifeWire
import LifeUI
import SwiftUI
import UIKit

struct StillRing: View {
    /// 0 to 1.
    let progress: Double
    @ScaledMetric private var size = Metrics.pieSmall

    init(progress: Double, size: CGFloat = Metrics.pieSmall) {
        self.progress = progress
        _size = ScaledMetric(wrappedValue: size)
    }

    var body: some View {
        ZStack {
            Circle().stroke(Palette.muted.opacity(Metrics.Opacity.wash * 2), lineWidth: size * 0.16)
            Circle().trim(from: 0, to: max(progress, 0.06)).stroke(
                Palette.muted, style: StrokeStyle(lineWidth: size * 0.16, lineCap: .round)
            )
            .rotationEffect(.degrees(-90))
        }
        .padding(size * 0.08).frame(width: size, height: size).accessibilityLabel(UICopy.underWay).accessibilityValue(
            Text(progress, format: .percent.precision(.fractionLength(0))))
    }
}
