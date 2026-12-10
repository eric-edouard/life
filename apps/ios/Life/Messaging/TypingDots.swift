import LifeReadState
import LifeWire
import LifeUI
import SwiftUI
import UIKit

struct TypingDots: View {
    /// One rise of each dot, in seconds.
    private static let period = 1.2
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        TimelineView(.animation) { context in
            let t = context.date.timeIntervalSinceReferenceDate
            HStack(spacing: Metrics.Spacing.xs / 2) {
                ForEach(0..<3, id: \.self) { i in
                    let phase = (sin(t * 2 * .pi / Self.period - Double(i) * 0.9) + 1) / 2
                    Circle().fill(Palette.muted)
                        .frame(width: Metrics.flagDot, height: Metrics.flagDot)
                        .opacity(Metrics.Opacity.earlier + 0.65 * phase)
                        .offset(y: reduceMotion ? 0 : (0.5 - phase) * Metrics.Spacing.xs)
                }
            }
        }
        .frame(minHeight: Metrics.Spacing.l, alignment: .center)
        .accessibilityLabel("Typing")
    }
}
