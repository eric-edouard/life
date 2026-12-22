import LifeNavigation
import LifeUI
import SwiftUI

/// Life's compact tabs (owner, 9, 18, and 21 Dec 2026): wherever the system has no vertical bar on the side (a standard
/// iPhone, or the Duo open upright), the three tabs (Life, Inbox, Messaging) sit in a compact Liquid Glass capsule
/// backed by `GlassSegments`, giving native iOS Liquid
/// Glass lensing, drag-to-scrub across tabs, and spring physics in a sleeker footprint. Tapping the chosen tab again
/// closes its overlays, as the system's bar does.
struct CompactTabBar: View {
    @Binding var selection: AppTab
    let unreadChats: Int
    /// Asks waiting on him: the Inbox icon's count.
    var waitingCount = 0
    /// The chosen tab tapped again: its pages close.
    var reselected: () -> Void = {}

    /// The room it takes at the bottom: what `CompactTabsSlot` keeps under each tab's field.
    static let height = Self.itemHeight + Metrics.Spacing.xs * 2 + Metrics.Spacing.xs

    private static let tabs: [AppTab] = [.life, .inbox, .messaging]
    private static let pill: CGFloat = Metrics.CompactTab.pill
    private static let icon: CGFloat = Metrics.CompactTab.icon
    private static let itemHeight: CGFloat = 40

    var body: some View {
        HStack(spacing: Metrics.Spacing.zero) {
            item(.life, title: GlanceCopy.life, image: "tab.life", accessibilityID: AID.lifeTab)
            item(
                .inbox, title: GlanceCopy.inbox, image: selection == .inbox ? "tab.inbox" : "tab.inbox.outline",
                accessibilityValue: waitingCount > 0 ? "\(waitingCount) waiting" : "",
                accessibilityID: AID.inboxTab)
            item(
                .messaging, title: GlanceCopy.messaging,
                image: selection == .messaging ? "tab.messaging" : "tab.messaging.outline",
                accessibilityValue: unreadChats > 0 ? "\(unreadChats) unread" : "",
                accessibilityID: AID.messagingTab)
        }
        .background {
            GlassSegments(
                count: Self.tabs.count, selection: Self.tabs.firstIndex(of: selection),
                choose: { selection = Self.tabs[$0] }, reselected: reselected)
        }
        .padding(Metrics.Spacing.xs)
        .glassEffect(.bar.interactive(), in: .capsule)
        .padding(.bottom, Metrics.Spacing.xs)
        .haptic(.selection, trigger: selection)
    }

    private func item(
        _ tab: AppTab, title: String, image: String, accessibilityValue: String = "", accessibilityID: String
    ) -> some View {
        let isOn = selection == tab
        return Image(image).renderingMode(.template)
            .resizable().scaledToFit()
            .frame(width: Self.icon, height: Self.icon)
            .foregroundStyle(isOn ? Palette.fg : Palette.muted)
            .overlay(alignment: .topTrailing) { badge(of: tab) }
            .frame(width: Self.pill, height: Self.itemHeight)
            .allowsHitTesting(false)
            .accessibilityElement(children: .ignore)
            .accessibilityShowsLargeContentViewer { Label(title, image: image) }
            .accessibilityLabel(title)
            .accessibilityValue(accessibilityValue)
            .accessibilityIdentifier(accessibilityID)
            .accessibilityAddTraits(isOn ? [.isSelected, .isButton] : .isButton)
            .accessibilityAction {
                if isOn { reselected() } else { selection = tab }
            }
    }

    @ViewBuilder private func badge(of tab: AppTab) -> some View {
        let (count, color): (Int, Color) =
            switch tab {
            case .inbox: (waitingCount, Palette.flag)
            case .messaging: (unreadChats, Palette.unread)
            case .life: (0, Palette.unread)
            }
        if count > 0 {
            CountBadge(count: count, color: color)
                .offset(x: Metrics.countBadge / 2, y: -Metrics.Spacing.xs)
                .appears(.scale.combined(with: .opacity))
        }
    }
}

extension EnvironmentValues {
    /// Whether Life's compact tabs show now (`TabbedPages.tabsShown` is `.compact`), set once on the tab view.
    @Entry var areCompactTabsShown = false
}

#if DEBUG
    #Preview("Compact tabs") {
        @Previewable @State var selection = AppTab.life
        VStack {
            Spacer()
            CompactTabBar(selection: $selection, unreadChats: 3, waitingCount: 2)
            CompactTabBar(selection: .constant(.messaging), unreadChats: 120)
        }
        .frame(maxWidth: .infinity)
        .background(Palette.bg)
    }
#endif
