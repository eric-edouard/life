import LifeConnector
import LifeUI
import SwiftUI

/// Life's compact tabs (owner, 9 Dec 2026): on a compact-width iPhone the two tabs are small icon-only buttons under the
/// field, the chosen one on a Liquid Glass pill that slides to the other on a tap. No labels (each keeps its
/// accessibility label); Messaging's unread count on its icon. Tapping the chosen one again goes back to its tab's root,
/// as the system's bar does. `CompactTabsSlot` places it.
struct CompactTabBar: View {
    @Binding var selection: AppTab
    let unreadChats: Int
    /// The chosen tab tapped again: its pages close.
    var reselected: () -> Void = {}
    @Namespace private var pill

    var body: some View {
        HStack(spacing: Metrics.Spacing.xl) {
            item(.life, title: "Life", image: "tab.life")
            let messaging = selection == .messaging ? "tab.messaging" : "tab.messaging.outline"
            item(.messaging, title: "Messaging", image: messaging)
                .accessibilityValue(unreadChats > 0 ? "\(unreadChats) unread" : "")
                .accessibilityIdentifier(AID.messagingTab)
        }
        // One glass pill, never inserted or removed, behind the icons (glass in a container would draw over them):
        // it follows the chosen tab's frame, so a tap slides it across.
        .background {
            Capsule().fill(.clear)
                .glassEffect(.regular.interactive(), in: .capsule)
                .matchedGeometryEffect(id: selection, in: pill, isSource: false)
        }
        .padding(.bottom, Metrics.Spacing.xs)
        .sensoryFeedback(.selection, trigger: selection)
    }

    private func item(_ tab: AppTab, title: String, image: String) -> some View {
        let isOn = selection == tab
        return Button {
            if isOn { reselected() } else { Motion.animate(Motion.rise) { selection = tab } }
        } label: {
            Image(image).renderingMode(.template)
                .resizable().scaledToFit()
                .frame(width: Self.icon, height: Self.icon)
                .foregroundStyle(isOn ? Palette.fg : Palette.muted)
                .overlay(alignment: .topTrailing) { if tab == .messaging { badge } }
                .frame(width: Self.pill, height: Metrics.tapTarget)
                .contentShape(.capsule)
                .matchedGeometryEffect(id: tab, in: pill)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(title)
        .accessibilityAddTraits(isOn ? [.isSelected, .isButton] : .isButton)
    }

    @ViewBuilder private var badge: some View {
        if unreadChats > 0 {
            CountBadge(count: unreadChats, color: Palette.unread)
                .offset(x: Metrics.countBadge / 2, y: -Metrics.Spacing.xs)
                .appears(.scale.combined(with: .opacity))
        }
    }

    /// The chosen tab's pill, ChatGPT's proportions: wider than tall.
    private static let pill: CGFloat = 72
    private static let icon: CGFloat = 24
}

extension EnvironmentValues {
    /// Whether Life's compact tabs show now (`TabbedPages.tabsShown` is `.compact`), set once on the tab view.
    @Entry var areCompactTabsShown = false
}

/// Where the compact tabs stand: last in each tab's own bottom bar (under Life's field; alone on Messaging's pages), since
/// a tab view passes no bar of its own down to its tabs' content. Empty while `areCompactTabsShown` is off: they leave
/// and come back with the keyboard's spring.
struct CompactTabsSlot: View {
    @Environment(\.areCompactTabsShown) private var isShown
    @Environment(OutsideThreadDoor.self) private var door
    @Environment(LifeStore.self) private var life

    var body: some View {
        VStack {
            if isShown {
                CompactTabBar(selection: Bindable(door).selectedTab, unreadChats: life.messaging.list.unreadChats ?? 0) {
                    door.closeOverlays()
                }
                .appears(.move(edge: .bottom).combined(with: .opacity))
            }
        }
        .frame(maxWidth: .infinity)
        .motion(Motion.keyboard, value: isShown)
    }
}

#Preview("Compact tabs") {
    @Previewable @State var selection = AppTab.life
    VStack {
        Spacer()
        CompactTabBar(selection: $selection, unreadChats: 3)
        CompactTabBar(selection: .constant(.messaging), unreadChats: 120)
    }
    .frame(maxWidth: .infinity)
    .background(Palette.bg)
}
