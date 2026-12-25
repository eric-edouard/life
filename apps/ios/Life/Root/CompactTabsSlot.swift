import LifeUI
import SwiftUI

/// The room one layer (a tab's root or a pushed page) keeps for the compact tabs, which are drawn over both tabs
/// (`CompactTabs`). Under another layer it keeps what it had, so nothing behind a page moves as the page zooms out of it
/// and back.
struct CompactTabsSlot: View {
    /// A tab's root by its name, a page by its id (`OutsideThreadDoor.isFrontLayer`).
    let layer: String
    /// Room above the tabs, where no field stands over them.
    var gap = Metrics.Spacing.zero

    @Environment(\.areCompactTabsShown) private var isShown
    @Environment(\.homeIndicatorRoom) private var homeIndicatorRoom
    @Environment(OutsideThreadDoor.self) private var door
    /// Whether they showed when this layer was last on top.
    @State private var wasShown = false

    private var isKept: Bool { door.isFrontLayer(layer) ? isShown : wasShown }

    /// The room the tabs take over the safe area, whose lower part they share with the home indicator; the field above
    /// keeps the rest of its gap to them itself.
    private var height: CGFloat {
        Metrics.CompactTab.gap - Metrics.Spacing.s + Metrics.CompactTab.pillHeight + Metrics.CompactTab.edge
            - homeIndicatorRoom
    }

    var body: some View {
        Color.clear.frame(height: isKept ? height + gap : 0)
            .frame(maxWidth: .infinity)
            .accessibilityHidden(true)
            .motion(Motion.keyboard, value: isKept)
            .onChange(of: isKept, initial: true) { wasShown = isKept }
    }
}
