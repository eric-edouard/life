import LifeMessaging
import LifeNavigation
import LifeUI
import SwiftUI

struct CompactTabs: View {
    @Environment(\.areCompactTabsShown) private var isShown
    @Environment(OutsideThreadDoor.self) private var door
    @Environment(LifeStore.self) private var life
    @Environment(MessagingStore.self) private var messaging

    var body: some View {
        ZStack {
            if isShown {
                CompactTabBar(
                    selection: Bindable(door).selectedTab, unreadChats: messaging.list.unreadChats ?? 0,
                    waitingCount: life.inboxWaitingCount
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
