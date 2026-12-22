import LifeNavigation
import LifeUI
import SwiftUI
import UIKit

/// Life's compact tabs (owner, 9, 18, and 21 Dec 2026): wherever the system has no vertical bar on the side (a standard
/// iPhone, or the Duo open upright), the three tabs (Life, Inbox, Messaging) sit in a compact Liquid Glass capsule
/// backed by a trackless `UISegmentedControl` (adapted from MIT-licensed `union-tab-view`), giving native iOS Liquid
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
            GeometryReader { geometry in
                CompactTabSegment(
                    size: geometry.size,
                    tabs: Self.tabs,
                    selection: $selection,
                    reselected: reselected
                )
            }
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

/// Hides `UISegmentedControl`'s default track so only the native Liquid Glass selection lens renders inside the
/// capsule, while preserving tap, drag-scrub, and reselect-active-tab behavior.
private final class TracklessSegmentedControl: UISegmentedControl {
    var onReselect: (() -> Void)?
    private var indexAtTouchDown: Int = UISegmentedControl.noSegment

    override func layoutSubviews() {
        super.layoutSubviews()
        let indicator = subviews.last
        for subview in subviews where subview is UIImageView && subview !== indicator {
            subview.alpha = 0
        }
    }

    override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent?) {
        indexAtTouchDown = selectedSegmentIndex
        super.touchesBegan(touches, with: event)
    }

    override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent?) {
        let previous = indexAtTouchDown
        super.touchesEnded(touches, with: event)
        if let touch = touches.first, bounds.contains(touch.location(in: self)),
            previous != UISegmentedControl.noSegment, selectedSegmentIndex == previous,
            segment(at: touch.location(in: self).x) == previous
        {
            onReselect?()
        }
    }

    /// The control itself drops a tap shorter than about a tenth of a second.
    @objc func quickTapped(_ tap: UITapGestureRecognizer) {
        let tapped = segment(at: tap.location(in: self).x)
        guard selectedSegmentIndex != tapped else { return }
        selectedSegmentIndex = tapped
        sendActions(for: .valueChanged)
    }

    private func segment(at x: CGFloat) -> Int {
        let fromLeft = min(Int(x / bounds.width * CGFloat(numberOfSegments)), numberOfSegments - 1)
        return effectiveUserInterfaceLayoutDirection == .rightToLeft ? numberOfSegments - 1 - fromLeft : fromLeft
    }
}

@MainActor
private struct CompactTabSegment: UIViewRepresentable {
    let size: CGSize
    let tabs: [AppTab]
    @Binding var selection: AppTab
    let reselected: () -> Void

    func makeCoordinator() -> Coordinator { Coordinator(parent: self) }

    func makeUIView(context: Context) -> TracklessSegmentedControl {
        let control = TracklessSegmentedControl(items: tabs.map { _ in "" })
        control.selectedSegmentIndex = tabs.firstIndex(of: selection) ?? 0
        control.selectedSegmentTintColor = UIColor(Palette.fg.opacity(0.14))
        control.backgroundColor = .clear
        control.isAccessibilityElement = false
        control.accessibilityElementsHidden = true
        control.onReselect = { [weak coordinator = context.coordinator] in
            coordinator?.parent.reselected()
        }
        control.addTarget(
            context.coordinator,
            action: #selector(Coordinator.tabSelected(_:)),
            for: .valueChanged
        )
        let tap = UITapGestureRecognizer(target: control, action: #selector(TracklessSegmentedControl.quickTapped(_:)))
        tap.cancelsTouchesInView = false
        control.addGestureRecognizer(tap)
        return control
    }

    func updateUIView(_ uiView: TracklessSegmentedControl, context: Context) {
        context.coordinator.parent = self
        let index = tabs.firstIndex(of: selection) ?? 0
        if uiView.selectedSegmentIndex != index {
            uiView.selectedSegmentIndex = index
        }
    }

    func sizeThatFits(_ proposal: ProposedViewSize, uiView: TracklessSegmentedControl, context: Context) -> CGSize? {
        size
    }

    final class Coordinator: NSObject {
        var parent: CompactTabSegment

        init(parent: CompactTabSegment) { self.parent = parent }

        @MainActor @objc func tabSelected(_ control: UISegmentedControl) {
            let index = control.selectedSegmentIndex
            guard parent.tabs.indices.contains(index) else { return }
            parent.selection = parent.tabs[index]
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
