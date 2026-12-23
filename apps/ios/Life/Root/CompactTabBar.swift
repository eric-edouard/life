import LifeNavigation
import LifeUI
import SwiftUI
import UIKit

/// Life's compact tabs (owner, 9, 18, 21 and 23 Dec 2026): wherever the system has no vertical bar on the side (a
/// standard iPhone, or the Duo open upright), the three tabs (Life, Inbox, Messaging) sit bare under the field, as in
/// ChatGPT's app: no capsule around them, the chosen one on a flat quiet pill that turns to clear Liquid Glass only
/// while it is pressed, dragged or travelling (`LensTabBar`). Tapping the chosen tab again closes its overlays, as the
/// system's bar does.
struct CompactTabBar: View {
    @Binding var selection: AppTab
    let unreadChats: Int
    /// Asks waiting on him: the Inbox icon's count.
    var waitingCount = 0
    /// The chosen tab tapped again: its pages close.
    var reselected: () -> Void = {}

    fileprivate static let tabs: [AppTab] = [.life, .inbox, .messaging]

    var body: some View {
        HStack(spacing: Metrics.Spacing.zero) {
            item(.life, title: GlanceCopy.life, image: "tab.life", accessibilityID: AID.lifeTab)
            item(
                .inbox, title: GlanceCopy.inbox, image: "tab.inbox",
                accessibilityValue: waitingCount > 0 ? "\(waitingCount) waiting" : "",
                accessibilityID: AID.inboxTab)
            item(
                .messaging, title: GlanceCopy.messaging, image: "tab.messaging",
                accessibilityValue: unreadChats > 0 ? "\(unreadChats) unread" : "",
                accessibilityID: AID.messagingTab)
        }
        // The icons, the pill and every touch are the system bar's; the items above it only count and speak.
        .background(alignment: .top) {
            LensTabs(selection: $selection, reselected: reselected)
                .frame(width: Metrics.CompactTab.bar.width, height: Metrics.CompactTab.bar.height, alignment: .top)
                .accessibilityHidden(true)
                .padding(.top, (Metrics.CompactTab.pillHeight - Metrics.CompactTab.bar.height) / 2)
        }
        .haptic(.selection, trigger: selection)
    }

    private func item(
        _ tab: AppTab, title: String, image: String, accessibilityValue: String = "", accessibilityID: String
    ) -> some View {
        let isOn = selection == tab
        return Color.clear
            .frame(width: Metrics.CompactTab.icon, height: Metrics.CompactTab.icon)
            .overlay(alignment: .topTrailing) { badge(of: tab) }
            .frame(width: Metrics.CompactTab.pitch, height: Metrics.CompactTab.pillHeight)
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
                // The icon keeps its size, so its count does too; a long press shows both large.
                .dynamicTypeSize(...DynamicTypeSize.large)
                .offset(x: Metrics.countBadge / 2, y: -Metrics.Spacing.xs)
                .appears(.scale.combined(with: .opacity))
        }
    }
}

/// The system's tab bar without its platter, its lens cut down to Life's pill. The lens does the rest as the system
/// draws it: flat at rest, clear glass in motion, following the finger, an icon filled only where it lies under it.
///
/// UIKit has no setting for either, so this reaches its layers by public calls alone. Where a system release arranges
/// them otherwise, each step finds nothing and the system's own bar shows: heavier, never broken.
private final class LensTabBar: UITabBar {
    /// The bar sits where Life puts it, partly in the home indicator's room: its items never move away from that.
    override var safeAreaInsets: UIEdgeInsets { .zero }

    /// Life's own items speak for it (`CompactTabBar.item`), each with its id and count.
    override var accessibilityElements: [Any]? {
        get { [] }
        set { /* UIKit's own say is dropped. */  }
    }
    override var accessibilityElementsHidden: Bool {
        get { true }
        set { /* UIKit's own say is dropped. */  }
    }

    /// Beside its items the page behind takes the touch.
    override func point(inside point: CGPoint, with event: UIEvent?) -> Bool {
        subviews.first?.frame.contains(point) ?? false
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        guard let platter = subviews.first else { return }
        // The platter's glass and glow are the content layer's siblings. Clear, not hidden: UIKit shows them again.
        if let backing = platter.layer.superlayer, backing !== layer {
            for sheet in backing.sublayers ?? [] where sheet !== platter.layer { sheet.opacity = 0 }
        }
        // The platter gives under a finger, moving every icon with it: the lens alone answers here.
        for flex in platter.interactions where String(describing: type(of: flex)) == "_UIFlexInteraction" {
            platter.removeInteraction(flex)
        }
        guard let lens = platter.subviews.first(where: { Self.name(of: $0) == "_UILiquidLensView" }),
            let face = lens.subviews.first
        else { return }
        // Against its resting size, so it still swells as it lifts. Never the lens's own transform, which UIKit moves
        // and stretches it with.
        let system = Metrics.CompactTab.systemPill
        let across = Metrics.CompactTab.pill / system.width, down = Metrics.CompactTab.pillHeight / system.height
        lens.layer.sublayerTransform = CATransform3DMakeScale(across, down, 1)
        // What it draws takes its corners from the nearest shape around it: the pill's, not the larger lens's.
        face.cornerConfiguration = .capsule()
        face.backgroundColor = UIColor(Palette.fg.opacity(Metrics.CompactTab.lensFill))
        // At rest the system tints what is behind the lens, which over the bare page shows nothing: a flat fill.
        if let rest = face.subviews.first(where: { Self.name(of: $0) == "_UITabSelectionView" }) {
            rest.layer.filters = nil
            rest.backgroundColor = UIColor(Palette.fg.opacity(Metrics.CompactTab.pillFill))
        }
        // The outlined icons are cut away under the lens: under the pill alone.
        if let cutout = platter.subviews.first(where: { Self.name(of: $0) == "DestOutView" }) {
            let hole = cutout.layer.mask ?? CALayer()
            hole.backgroundColor = UIColor.black.cgColor
            let size = cutout.bounds.size
            hole.frame = cutout.bounds.insetBy(dx: size.width * (1 - across) / 2, dy: size.height * (1 - down) / 2)
            hole.cornerRadius = hole.bounds.height / 2
            cutout.layer.mask = hole
        }
    }

    private static func name(of view: UIView) -> String { String(describing: type(of: view)) }
}

private struct LensTabs: UIViewRepresentable {
    @Binding var selection: AppTab
    let reselected: () -> Void
    @Environment(\.colorScheme) private var scheme

    func makeCoordinator() -> Coordinator { Coordinator(parent: self) }

    func makeUIView(context: Context) -> LensTabBar {
        let bar = LensTabBar()
        // Icons in a row, never beside their titles, on the Duo's width too.
        bar.traitOverrides.horizontalSizeClass = .compact
        bar.itemPositioning = .centered
        bar.delegate = context.coordinator
        return bar
    }

    func updateUIView(_ bar: LensTabBar, context: Context) {
        context.coordinator.parent = self
        if context.coordinator.drawnScheme != scheme {
            context.coordinator.drawnScheme = scheme
            bar.items = Self.items(in: scheme)
        }
        let chosen = CompactTabBar.tabs.firstIndex(of: selection).flatMap { bar.items?[$0] }
        if bar.selectedItem !== chosen { bar.selectedItem = chosen }
    }

    /// Outlined and muted, filled and in full ink under the lens. Life's L has no outline: its one mark, twice.
    private static func items(in scheme: ColorScheme) -> [UITabBarItem] {
        [("tab.life", "tab.life"), ("tab.inbox.outline", "tab.inbox"), ("tab.messaging.outline", "tab.messaging")]
            .map { outline, filled in
                UITabBarItem(
                    title: nil, image: icon(outline, in: Palette.muted, scheme),
                    selectedImage: icon(filled, in: Palette.fg, scheme))
            }
    }

    /// In its own colour: the bar's tints are made for its platter's glass.
    private static func icon(_ name: String, in color: Color, _ scheme: ColorScheme) -> UIImage? {
        let ink = UIColor(color).resolvedColor(
            with: UITraitCollection(userInterfaceStyle: scheme == .dark ? .dark : .light))
        return UIImage(named: name)?.withTintColor(ink, renderingMode: .alwaysOriginal)
    }

    final class Coordinator: NSObject, UITabBarDelegate {
        var parent: LensTabs
        var drawnScheme: ColorScheme?

        init(parent: LensTabs) { self.parent = parent }

        func tabBar(_ bar: UITabBar, didSelect item: UITabBarItem) {
            guard let index = bar.items?.firstIndex(of: item) else { return }
            let tab = CompactTabBar.tabs[index]
            if parent.selection == tab { parent.reselected() } else { parent.selection = tab }
        }
    }
}

extension EnvironmentValues {
    /// Whether Life's compact tabs show now (`TabbedPages.tabsShown` is `.compact`), set once on the tab view.
    @Entry var areCompactTabsShown = false
    /// The home indicator's room under the page, which the compact tabs sit partly in.
    @Entry var homeIndicatorRoom: CGFloat = 0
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
