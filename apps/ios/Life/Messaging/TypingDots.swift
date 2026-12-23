import LifeUI
import SwiftUI
import UIKit

/// Someone typing: three dots that bob in turn round their line's middle, still under Reduce Motion (they fade
/// instead).
struct TypingDots: View {
    /// One rise of each dot, in seconds.
    private static let period = 1.2
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    /// Set once on appear: each dot's rise repeats in the render server, never a body per frame.
    @State private var isRisen = false

    var body: some View {
        HStack(spacing: Metrics.Spacing.xs / 2) {
            ForEach(0..<3, id: \.self) { i in
                Circle().fill(Palette.muted)
                    .frame(width: Metrics.flagDot, height: Metrics.flagDot)
                    .opacity(Metrics.Opacity.earlier + (isRisen ? 0.65 : 0))
                    .offset(y: reduceMotion ? 0 : (isRisen ? -0.5 : 0.5) * Metrics.Spacing.xs)
                    .animation(
                        .easeInOut(duration: Self.period / 2).repeatForever(autoreverses: true)
                            .delay(Double(i) * Self.period / 7),
                        value: isRisen)
            }
        }
        .onAppear { isRisen = true }
        // Back at rest, unanimated, when it leaves: a row or tab that comes back starts the repeat again, never frozen.
        .onDisappear {
            var still = Transaction()
            still.disablesAnimations = true
            withTransaction(still) { isRisen = false }
        }
        .frame(minHeight: Metrics.Spacing.l, alignment: .center)
        .geometryGroup()  // As `Spinner`: a list that moves as they appear is never repeated with them.
        .accessibilityLabel("Typing")
    }
}
