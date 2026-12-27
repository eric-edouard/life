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
        if isShown {
            ZStack {
                CompactTabBar(
                    selection: Bindable(door).selectedTab, unreadChats: messaging.list.unreadChats ?? 0
                ) {
                    door.selectOrReselect(door.selectedTab)
                }
                HStack {
                    Spacer(minLength: Metrics.Spacing.zero)
                    Button {
                        Haptics.play(.selection)
                        door.openSearch(zoom: .from(CompactSearchZoomSource.zoomID(door.frontScope)))
                    } label: {
                        Glyph(.search, size: 18)
                            .foregroundStyle(Palette.fg)
                            .frame(width: Metrics.disc, height: Metrics.disc)
                            .contentShape(.circle)
                    }
                    .buttonStyle(.plain)
                    .glassEffect(.bar.interactive(), in: .circle)
                    .onGeometryChange(for: CGPoint.self) {
                        let frame = $0.frame(in: .global)
                        return CGPoint(x: frame.midX, y: frame.midY)
                    } action: { center in
                        guard center.x > 0, center.y > 0 else { return }
                        let prev = door.compactSearchCenter
                        if prev.map({ abs($0.x - center.x) > 0.5 || abs($0.y - center.y) > 0.5 }) ?? true {
                            door.compactSearchCenter = center
                        }
                    }
                    .accessibilityLabel("Search Life")
                    .accessibilityIdentifier(AID.search)
                    .padding(.trailing, Metrics.Spacing.l)
                }
            }
            .padding(.bottom, Metrics.CompactTab.edge - homeIndicatorRoom)
            .ignoresSafeArea(.keyboard)
            .appears(.asymmetric(insertion: .opacity, removal: .opacity.animation(Motion.yields)))
        }
    }
}
