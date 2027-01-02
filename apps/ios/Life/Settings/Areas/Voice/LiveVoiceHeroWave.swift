import LifeUI
import SwiftUI

/// 13-bar hero waveform of the Live voice page: rests as a gentle bell curve and animates while a sample plays.
struct LiveVoiceHeroWave: View {
    private static let barCount = 13
    private static let barWidth: CGFloat = 6
    private static let waveHeight: CGFloat = 56
    static let heroHeight: CGFloat = 132

    let accent: Color
    let isAnimating: Bool
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        TimelineView(.animation(minimumInterval: 0.08, paused: !isAnimating || reduceMotion)) { timeline in
            let t = timeline.date.timeIntervalSinceReferenceDate * 6.25
            HStack(spacing: Metrics.Spacing.s) {
                ForEach(0..<Self.barCount, id: \.self) { index in
                    RoundedRectangle(cornerRadius: Self.barWidth / 2)
                        .fill(accent)
                        .frame(width: Self.barWidth, height: height(for: index, time: t))
                }
            }
            .frame(height: Self.waveHeight, alignment: .center)
            .animation(Motion.standard, value: isAnimating)
        }
    }

    private func height(for index: Int, time: Double) -> CGFloat {
        let i = Double(index)
        if isAnimating && !reduceMotion {
            return CGFloat(8 + abs(sin(time + i * 0.9)) * 44)
        }
        let d = i - 6.0
        return CGFloat(10 + 22 * exp(-(d * d) / 9.0))
    }
}
