import LifeWire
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
                    .frame(width: index == currentIndex ? 18 : 6, height: 5)
            }
        }
        .motion(Motion.onboardingStep, value: currentIndex)
    }
}
