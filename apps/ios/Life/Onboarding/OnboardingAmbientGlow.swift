import LifeUI
import SwiftUI

struct OnboardingAmbientGlow: View {
    @Environment(\.colorScheme) private var scheme

    var body: some View {
        RadialGradient(
            colors: [
                Palette.ai.opacity(scheme == .dark ? 0.14 : 0.09),
                Palette.ai.opacity(scheme == .dark ? 0.04 : 0.02),
                .clear,
            ],
            center: .top,
            startRadius: Metrics.Onboarding.ambientGlowStart,
            endRadius: Metrics.Onboarding.ambientGlowEnd
        )
        .ignoresSafeArea()
        .allowsHitTesting(false)
    }
}
