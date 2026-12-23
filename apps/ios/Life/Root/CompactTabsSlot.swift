import LifeUI
import SwiftUI

struct CompactTabsSlot: View {
    @Environment(\.areCompactTabsShown) private var isShown
    @Environment(\.homeIndicatorRoom) private var homeIndicatorRoom

    /// The room the tabs take over the safe area, whose lower part they share with the home indicator; the field above
    /// keeps the rest of its gap to them itself.
    private var height: CGFloat {
        Metrics.CompactTab.gap - Metrics.Spacing.s + Metrics.CompactTab.pillHeight + Metrics.CompactTab.edge
            - homeIndicatorRoom
    }

    var body: some View {
        Color.clear.frame(height: isShown ? height : 0)
            .frame(maxWidth: .infinity)
            .background {
                CompactTabsVeil()
                    .padding(.top, -Metrics.CompactTab.veilRise)
                    .ignoresSafeArea(edges: .bottom)
                    .opacity(isShown ? 1 : 0)
            }
            // Under the field, whose glass it reaches behind.
            .zIndex(-1)
            .accessibilityHidden(true)
            .motion(Motion.keyboard, value: isShown)
    }
}

/// What scrolls behind the bare tabs, blurred out of reading and into the page (owner, 23 Dec 2026: "a strong blur
/// behind it so that it doesn't get mixed up"). The system's soft edge alone leaves the words readable there.
private struct CompactTabsVeil: View {
    @Environment(\.accessibilityReduceTransparency) private var isOpaque

    var body: some View {
        Rectangle()
            .fill(isOpaque ? AnyShapeStyle(Palette.bg) : AnyShapeStyle(.ultraThinMaterial))
            .overlay(Palette.bg.opacity(Metrics.CompactTab.veil))
            .mask(alignment: .top) {
                VStack(spacing: Metrics.Spacing.zero) {
                    LinearGradient(colors: [.clear, .black], startPoint: .top, endPoint: .bottom)
                        .frame(height: Metrics.CompactTab.veilRise)
                    Color.black
                }
            }
            .allowsHitTesting(false)
    }
}
