import AVFAudio
import Accessibility
import FieldDictation
import Library
import LifeUI
import ServerAPI
import SwiftUI

struct VoiceMark: View {
    let level: Double

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    private static let heights: [CGFloat] = [8, 14, 20, 14, 8]

    var body: some View {
        HStack(spacing: Metrics.Spacing.xs / 4.8) {
            ForEach(0..<5, id: \.self) { i in
                Capsule().frame(width: 2.6, height: Self.heights[i] * (0.4 + 0.6 * level))
            }
        }
        .foregroundStyle(Palette.on)
        .frame(height: Metrics.gutter)
        .motion(Motion.level, value: level)
        .accessibilityHidden(true)
    }
}
