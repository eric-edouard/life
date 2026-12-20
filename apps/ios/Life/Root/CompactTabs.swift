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
                    waitingCount: life.cards.waitingCount ?? 0
                ) {
                    door.closeOverlays()
                }
                .appears(.asymmetric(insertion: .opacity, removal: .opacity.animation(Motion.yields)))
            }
        }
        .ignoresSafeArea(.keyboard)
        .motion(Motion.keyboard, value: isShown)
    }
}
