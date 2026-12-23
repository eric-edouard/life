import LifeUI
import SwiftUI

/// What is left on one AI account, as a flat bar. `left` nil or none: the track stays empty, and the words beside it
/// tell used up from unknown.
struct UsageBar: View {
    /// From 0 to 1.
    let left: Double?
    var color = Palette.ai
    var height = Metrics.Settings.usageBar

    var body: some View {
        GeometryReader { space in
            if let left, left > 0 {
                Capsule().fill(color).frame(width: max(height, space.size.width * min(1, left)))
            }
        }
        .frame(height: height)
        .background(Palette.line, in: .capsule)
        .motion(Motion.morph, value: left)
        .accessibilityHidden(true)
    }
}
