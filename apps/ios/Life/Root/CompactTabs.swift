import LifeMessaging
import LifeNavigation
import LifeUI
import SwiftUI

struct CompactTabs: View {
    @Environment(\.areCompactTabsShown) private var isShown
    @Environment(\.homeIndicatorRoom) private var homeIndicatorRoom
    @Environment(OutsideThreadDoor.self) private var door
    @Environment(MessagingStore.self) private var messaging

    var body: some View {
        ZStack {
            if isShown {
                CompactTabBar(
                    selection: Bindable(door).selectedTab, unreadChats: messaging.list.unreadChats ?? 0
                ) {
                    door.selectOrReselect(door.selectedTab)
                }
                .appears(.asymmetric(insertion: .opacity, removal: .opacity.animation(Motion.yields)))
            }
        }
        .padding(.bottom, isShown ? Metrics.CompactTab.edge - homeIndicatorRoom : 0)
        .motion(Motion.keyboard, value: isShown)
    }
}
