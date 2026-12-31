import LifeMessaging
import LifeUI
import SwiftUI

struct CompactTabs: View {
    @Environment(\.areCompactTabsShown) private var isShown
    @Environment(\.homeIndicatorRoom) private var homeIndicatorRoom
    @Environment(\.phoneLayout) private var phoneLayout
    @Environment(OutsideThreadDoor.self) private var door
    @Environment(MessagingStore.self) private var messaging

    var body: some View {
        if isShown {
            CompactTabBar(
                selection: Bindable(door).selectedTab, unreadChats: messaging.list.unreadChats ?? 0
            ) {
                door.selectOrReselect(door.selectedTab)
            }
            .padding(.bottom, phoneLayout.tabEdge - homeIndicatorRoom)
            .ignoresSafeArea(.keyboard)
            .appears(.asymmetric(insertion: .opacity, removal: .opacity.animation(Motion.yields)))
        }
    }
}
