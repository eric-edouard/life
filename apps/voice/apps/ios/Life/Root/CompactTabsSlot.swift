import LifeNavigation
import LifeUI
import SwiftUI

struct CompactTabsSlot: View {
    @Environment(\.areCompactTabsShown) private var isShown

    var body: some View {
        Color.clear.frame(height: isShown ? CompactTabBar.height : 0)
            .frame(maxWidth: .infinity)
            .accessibilityHidden(true)
            .motion(Motion.keyboard, value: isShown)
    }
}
