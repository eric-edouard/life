import LifeUI
import SwiftUI

struct OnboardingProgressIndicator: View {
    let currentIndex: Int
    let totalCount: Int

    var body: some View {
        HStack(spacing: Metrics.Spacing.xs) {
            ForEach(0..<totalCount, id: \.self) { index in
                Capsule()
                    .fill(index <= currentIndex ? Palette.fg : Palette.tint)
                    .frame(
                        width: index == currentIndex ? Metrics.Progress.currentWidth : Metrics.Progress.width,
                        height: Metrics.Progress.height)
            }
        }
        .motion(Motion.onboardingStep, value: currentIndex)
    }
}
