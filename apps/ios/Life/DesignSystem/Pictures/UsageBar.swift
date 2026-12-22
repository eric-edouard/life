import LifeUI
import SwiftUI

/// What is left on one AI account, as a flat bar. `left` nil: Life doesn't know, so the bar stays empty and its words
/// say so.
struct UsageBar: View {
    /// From 0 to 1.
    let left: Double?
    var color = Palette.ai
    var height = Metrics.Settings.bar

    var body: some View {
        GeometryReader { space in
            RoundedRectangle(cornerRadius: height / 2, style: .continuous).fill(color)
                .frame(width: space.size.width * min(1, max(0, left ?? 0)))
        }
        .frame(height: height)
        .background(Palette.line, in: .rect(cornerRadius: height / 2, style: .continuous))
        .motion(Motion.morph, value: left)
        .accessibilityHidden(true)
    }
}
