#if DEV_VARIANT
    import LifeUI
    import Observation
    import SwiftUI

    /// Dev-only onboarding replay trigger shown in `LifeDev` so the owner can test the full onboarding flow on demand.
    @MainActor @Observable
    final class DevVariantStore {
        var isReplayingOnboarding = false
        var splashReplayToken = 0

        func replayOnboarding() {
            splashReplayToken += 1
            isReplayingOnboarding = true
        }
    }

    /// Compact onboarding replay trigger for the iPhone Duo side rail.
    struct DevVariantRailButtons: View {
        @Environment(DevVariantStore.self) private var variants

        var body: some View {
            Button {
                variants.replayOnboarding()
            } label: {
                Glyph(.play, size: 14)
                    .foregroundStyle(Palette.fg)
                    .frame(width: Metrics.tapTarget, height: Metrics.tapTarget)
            }
            .accessibilityLabel("Replay onboarding flow")
        }
    }

    /// Compact glass replay pill for standard iPhones (top bar).
    struct DevVariantBarPill: View {
        @Environment(DevVariantStore.self) private var variants

        var body: some View {
            Button {
                variants.replayOnboarding()
            } label: {
                Glyph(.play, size: 13)
                    .foregroundStyle(Palette.fg)
                    .frame(width: Metrics.Spacing.l * 2, height: Metrics.Spacing.l * 2)
                    .contentShape(.circle)
            }
            .buttonStyle(.plain)
            .padding(Metrics.Spacing.xs)
            .floatingGlass()
            .accessibilityLabel("Replay onboarding flow")
        }
    }
#endif
