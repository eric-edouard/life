import LifeNavigation
import LifeUI
import SwiftUI

/// Life's compact tabs (owner, 9 and 18 Dec 2026, ChatGPT's): wherever the system has no vertical bar on the side (an
/// iPhone, the Duo open upright) the three tabs (Life, Inbox, Messaging) are small icon-only buttons centred under the
/// field, no pill behind them; the chosen one sits in a clear glass capsule that slides to another on a tap (a
/// cross-fade under Reduce Motion). The tab itself changes at once; only the capsule travels, so a tap never waits on
/// it. No labels (each keeps its accessibility label and the large content viewer); Inbox's waiting count and
/// Messaging's unread count on their icons. Tapping the chosen one again goes back to its tab's root, as the system's
/// bar does. One bar for every tab, drawn once
/// over the tab view (`CompactTabs`); each tab keeps its room under its field (`CompactTabsSlot`).
struct CompactTabBar: View {
    @Binding var selection: AppTab
    let unreadChats: Int
    /// Asks waiting on him: the Inbox icon's count.
    var waitingCount = 0
    /// The chosen tab tapped again: its pages close.
    var reselected: () -> Void = {}
    @Namespace private var pill
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    /// The room it takes at the bottom: what `CompactTabsSlot` keeps under each tab's field.
    static let height = Metrics.tapTarget + Metrics.Spacing.xs

    var body: some View {
        HStack(spacing: Metrics.Spacing.zero) {
            item(.life, title: GlanceCopy.life, image: "tab.life")
                .accessibilityIdentifier(AID.lifeTab)
            let inbox = selection == .inbox ? "tab.inbox" : "tab.inbox.outline"
            item(.inbox, title: GlanceCopy.inbox, image: inbox)
                .accessibilityValue(waitingCount > 0 ? "\(waitingCount) waiting" : "")
                .accessibilityIdentifier(AID.inboxTab)
            let messaging = selection == .messaging ? "tab.messaging" : "tab.messaging.outline"
            item(.messaging, title: GlanceCopy.messaging, image: messaging)
                .accessibilityValue(unreadChats > 0 ? "\(unreadChats) unread" : "")
                .accessibilityIdentifier(AID.messagingTab)
        }
        // One capsule, never inserted or removed, behind the icons: it follows the chosen tab's frame on its own
        // spring, so a tap slides it across. Under Reduce Motion each tab has its own.
        .background {
            if !reduceMotion {
                Self.choice.matchedGeometryEffect(id: selection, in: pill, isSource: false)
                    .animation(Motion.tabSlide, value: selection)
            }
        }
        .padding(.bottom, Metrics.Spacing.xs)
        .sensoryFeedback(.selection, trigger: selection)
    }

    /// What marks the chosen tab: the field's own clear glass (`Glass.bar`, not interactive: the button over it takes
    /// the touch), so the capsule and the field read alike.
    private static var choice: some View {
        Capsule().fill(.clear).glassEffect(.bar, in: .capsule).padding(Metrics.Spacing.tight)
    }

    private func item(_ tab: AppTab, title: String, image: String) -> some View {
        let isOn = selection == tab
        return Button {
            if isOn { reselected() } else { selection = tab }
        } label: {
            Image(image).renderingMode(.template)
                .resizable().scaledToFit()
                .frame(width: Self.icon, height: Self.icon)
                .foregroundStyle(isOn ? Palette.fg : Palette.muted)
                .overlay(alignment: .topTrailing) { badge(of: tab) }
                .frame(width: Self.pill, height: Metrics.tapTarget)
                .background { if reduceMotion, isOn { Self.choice.appears(Motion.fade) } }
                .contentShape(.capsule)
                .matchedGeometryEffect(id: tab, in: pill)
        }
        .buttonStyle(.plain)
        .accessibilityShowsLargeContentViewer { Label(title, image: image) }
        .accessibilityLabel(title)
        .accessibilityAddTraits(isOn ? [.isSelected, .isButton] : .isButton)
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

    /// One tab's width in the pill, ChatGPT's proportions: wider than tall.
    private static let pill: CGFloat = Metrics.CompactTab.pill
    private static let icon: CGFloat = Metrics.CompactTab.icon
}

extension EnvironmentValues {
    /// Whether Life's compact tabs show now (`TabbedPages.tabsShown` is `.compact`), set once on the tab view.
    @Entry var areCompactTabsShown = false
}

/// The compact tabs, drawn once over the tab view at its bottom (one bar: its pill slides between tabs), in the room each
/// tab keeps for them (`CompactTabsSlot`). Never moved by the keyboard: they leave by fading in place, never moving
/// through the field, as the keyboard lifts it, and come back as it lowers it.

/// The compact tabs' room, last in each tab's own bottom bar (under Life's field; alone on Messaging's pages), since a
/// tab view passes no bar of its own down to its tabs' content: the tabs themselves are drawn once over the tab view
/// (`CompactTabs`). Gone while `areCompactTabsShown` is off, on the keyboard's spring, so the field takes the room.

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
