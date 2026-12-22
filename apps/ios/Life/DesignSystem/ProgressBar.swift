import LifeUI
import SwiftUI

/// The one progress bar: how much of something counted is done, `fg` on a `tint` track. With no count yet it is a wait,
/// which is the `Spinner`'s.
struct ProgressBar: View {
    /// 0 to 1.
    let value: Double

    var body: some View {
        ProgressView(value: min(max(value, 0), 1)).progressViewStyle(Style())
    }

    private struct Style: ProgressViewStyle {
        func makeBody(configuration: Configuration) -> some View {
            Capsule().fill(Palette.tint)
                .overlay {
                    GeometryReader { room in
                        Capsule().fill(Palette.fg)
                            .frame(width: room.size.width * (configuration.fractionCompleted ?? 0))
                    }
                }
                .clipShape(.capsule)
                .frame(height: Metrics.Spacing.xs)
                .motion(Motion.standard, value: configuration.fractionCompleted)
        }
    }
}
