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
            .accessibilityHidden(true)
            .motion(Motion.keyboard, value: isShown)
    }
}
