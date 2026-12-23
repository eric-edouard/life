import LifeNavigation
import LifeUI
import SwiftUI

struct CompactTabs: View {
    @Environment(\.areCompactTabsShown) private var isShown
    @Environment(OutsideThreadDoor.self) private var door
    @Environment(LifeStore.self) private var life

    var body: some View {
        ZStack {
            if isShown {
                CompactTabBar(
                    selection: Bindable(door).selectedTab, unreadChats: life.messaging.list.unreadChats ?? 0,
                    waitingCount: life.inboxWaitingCount
                ) {
                    door.closeOverlays()
                }
                .appears(.asymmetric(insertion: .opacity, removal: .opacity.animation(Motion.yields)))
            }
        }
        .padding(.bottom, Metrics.CompactTab.edge)
        .frame(maxHeight: .infinity, alignment: .bottom)
        .ignoresSafeArea(edges: .bottom)
        .motion(Motion.keyboard, value: isShown)
    }
}
