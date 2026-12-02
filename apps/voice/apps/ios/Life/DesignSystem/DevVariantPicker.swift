#if DEV_VARIANT
    import Observation
    import SwiftUI

    /// Live design-iteration selector shown only in `LifeDev` so the owner can compare variants side-by-side in 0 ms.
    enum DesignVariant: String, CaseIterable, Identifiable {
        case a = "A"
        case b = "B"
        case c = "C"

        var id: String { rawValue }

        var label: String {
            switch self {
            case .a: "Monolith"
            case .b: "Editorial Split"
            case .c: "Lower Stage"
            }
        }
    }

    @MainActor @Observable
    final class DevVariantStore {
        var selected: DesignVariant = .a
        var isReplayingOnboarding = false
        var splashReplayToken = 0

        func replayOnboarding() {
            splashReplayToken += 1
            isReplayingOnboarding = true
        }
    }

    /// Compact segmented variant buttons + onboarding replay trigger for the iPhone Duo side rail.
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

            ForEach(DesignVariant.allCases) { variant in
                let isSelected = variants.selected == variant
                Button {
                    Motion.animate { variants.selected = variant }
                } label: {
                    Text(variant.rawValue)
                        .font(.heading)
                        .foregroundStyle(isSelected ? Palette.on : Palette.muted)
                        .frame(width: 28, height: 28)
                        .background(isSelected ? Palette.fg : .clear, in: .circle)
                        .frame(width: Metrics.tapTarget, height: Metrics.tapTarget)
                }
                .accessibilityLabel("Variant \(variant.rawValue), \(variant.label)")
                .accessibilityAddTraits(isSelected ? .isSelected : [])
            }
        }
    }

    /// Compact horizontal segmented glass pill + replay button for standard iPhones (top bar).
    struct DevVariantBarPill: View {
        @Environment(DevVariantStore.self) private var variants

        var body: some View {
            HStack(spacing: Metrics.Spacing.xs) {
                Button {
                    variants.replayOnboarding()
                } label: {
                    Glyph(.play, size: 13)
                        .foregroundStyle(Palette.fg)
                        .frame(width: 30, height: 30)
                        .contentShape(.circle)
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Replay onboarding flow")

                ForEach(DesignVariant.allCases) { variant in
                    let isSelected = variants.selected == variant
                    Button {
                        Motion.animate { variants.selected = variant }
                    } label: {
                        Text(variant.rawValue)
                            .font(.heading)
                            .foregroundStyle(isSelected ? Palette.on : Palette.muted)
                            .frame(width: 30, height: 30)
                            .background(isSelected ? Palette.fg : .clear, in: .circle)
                            .contentShape(.circle)
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Variant \(variant.rawValue), \(variant.label)")
                    .accessibilityAddTraits(isSelected ? .isSelected : [])
                }
            }
            .padding(Metrics.Spacing.xs)
            .glassEffect(.regular, in: .capsule)
        }
    }
#endif
