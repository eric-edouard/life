import AVFAudio
import Accessibility
import LifeUI
import SwiftUI

struct VoiceMark: View {
    let level: Double

    private static let heights: [CGFloat] = [8, 14, 20, 14, 8]

    var body: some View {
        HStack(spacing: Metrics.Spacing.xs / Metrics.VoiceMark.spacingDivisor) {
            ForEach(0..<5, id: \.self) { i in
                Capsule().frame(width: Metrics.VoiceMark.bar, height: Self.heights[i] * (0.4 + 0.6 * level))
            }
        }
        .foregroundStyle(Palette.on)
        .frame(height: Metrics.gutter)
        .motion(Motion.level, value: level)
        .accessibilityHidden(true)
    }
}
