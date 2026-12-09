import LifeConnector
import LifeUI
import SwiftUI
import UIKit

/// Life's compact tabs (owner, 9 Dec 2026): on a compact-width iPhone the two tabs are small icon-only Liquid Glass
/// buttons under the field, the chosen one in a glass pill that morphs to the other on a tap. No labels (each keeps its
/// accessibility label); Messaging's unread count on its icon. Tapping the chosen one again goes back to its tab's root,
/// as the system's bar does. `compactTabs` places it.
struct CompactTabBar: View {
    @Binding var selection: AppTab
    let unreadChats: Int
    /// The chosen tab tapped again: its pages close.
    var reselected: () -> Void = {}
    @Namespace private var glass

    var body: some View {
        GlassEffectContainer(spacing: Metrics.Spacing.xl) {
            HStack(spacing: Metrics.Spacing.xl) {
                item(.life, title: "Life", image: "tab.life")
                let messaging = selection == .messaging ? "tab.messaging" : "tab.messaging.outline"
                item(.messaging, title: "Messaging", image: messaging)
                    .accessibilityValue(unreadChats > 0 ? "\(unreadChats) unread" : "")
                    .accessibilityIdentifier(AID.messagingTab)
            }
        }
        .padding(.vertical, Metrics.Spacing.xs)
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
                .background {
                    if isOn {
                        Capsule().fill(.clear)
                            .glassEffect(.regular.interactive(), in: .capsule)
                            .glassEffectID("chosen", in: glass)
                    }
                }
        }
        .buttonStyle(.plain)
        .accessibilityLabel(title)
        .accessibilityAddTraits(isOn ? [.isSelected, .isButton] : .isButton)
    }

    @ViewBuilder private var badge: some View {
        if unreadChats > 0 {
            CountBadge(count: unreadChats, color: Palette.unread)
                .offset(x: Metrics.countBadge / 2, y: -Metrics.Spacing.xs)
                .transition(.scale.combined(with: .opacity))
        }
    }

    /// The chosen tab's pill, ChatGPT's proportions: wider than tall.
    private static let pill: CGFloat = 72
    private static let icon: CGFloat = 24
}

extension View {
    /// The tab view's tabs where the system would put its bar at the bottom (a compact-width iPhone): Life's own
    /// (`CompactTabBar`) under both tabs' content, gone while the keyboard is up or under a page that hides them
    /// (`TabbedPages.tabsShown`). Elsewhere (regular width, the Duo's side rail) the system's; each tab's content hides
    /// the system's bar itself (`.toolbarVisibility`, read there, not on the tab view).
    func compactTabs(door: OutsideThreadDoor, isTabBarAtBottom: Bool, unreadChats: Int) -> some View {
        modifier(CompactTabs(door: door, isTabBarAtBottom: isTabBarAtBottom, unreadChats: unreadChats))
    }
}

private struct CompactTabs: ViewModifier {
    let door: OutsideThreadDoor
    let isTabBarAtBottom: Bool
    let unreadChats: Int
    @State private var isKeyboardUp = false

    func body(content: Content) -> some View {
        let shown = door.tabsShown(isTabBarAtBottom: isTabBarAtBottom, isKeyboardUp: isKeyboardUp)
        content
            .safeAreaBar(edge: .bottom, spacing: 0) {
                if shown == .compact {
                    CompactTabBar(selection: Bindable(door).selectedTab, unreadChats: unreadChats) {
                        door.closeOverlays()
                    }
                        .transition(.move(edge: .bottom).combined(with: .opacity))
                }
            }
            // The keyboard's own spring: the tabs leave and come back as one with it.
            .motion(Motion.keyboard, value: shown)
            .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillShowNotification)) { _ in
                isKeyboardUp = true
            }
            .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillHideNotification)) { _ in
                isKeyboardUp = false
            }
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
