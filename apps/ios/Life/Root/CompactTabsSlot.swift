import LifeUI
import SwiftUI
import UIKit

/// The room one layer (a tab's root or a pushed page) keeps for the compact tabs, which are drawn over both tabs
/// (`CompactTabs`). Under another layer it keeps what it had, so nothing behind a page moves as the page zooms out of it
/// and back.
struct CompactTabsSlot: View {
    /// A tab's root by its name, a page by its id (`OutsideThreadDoor.isFrontLayer`).
    let layer: String
    /// Room above the tabs, where no field stands over them.
    var gap = Metrics.Spacing.zero

    @Environment(\.areCompactTabsShown) private var isShown
    @Environment(\.homeIndicatorRoom) private var homeIndicatorRoom
    @Environment(OutsideThreadDoor.self) private var door
    /// Whether they showed when this layer was last on top.
    @State private var wasShown = false

    private var isKept: Bool { door.isFrontLayer(layer) ? isShown : wasShown }

    /// The room the tabs take over the safe area, whose lower part they share with the home indicator; the field above
    /// keeps the rest of its gap to them itself.
    private var height: CGFloat {
        Metrics.CompactTab.gap - Metrics.Spacing.s + Metrics.CompactTab.pillHeight + Metrics.CompactTab.edge
            - homeIndicatorRoom
    }

    var body: some View {
        ZStack(alignment: .bottom) {
            if isKept {
                ScrollEdgePocket(edge: .bottom)
            }
        }
        .frame(maxWidth: .infinity)
        .frame(height: isKept ? height + gap : 0, alignment: .bottom)
        .zIndex(-1)
        .allowsHitTesting(false)
        .accessibilityHidden(true)
        .motion(Motion.standard, value: isKept)
        .onChange(of: isKept, initial: true) { wasShown = isKept }
    }
}

/// Pure zero-gray progressive blur overlay pinned to the bottom of the screen (`ignoresSafeArea(.keyboard)`),
/// sitting directly above scroll content and below the composer and `CompactTabs` (only when bottom tabs are shown,
/// never on Duo side rail). Kept outside `.safeAreaBar(edge: .bottom)` so it NEVER rides or trails behind a
/// dismissing keyboard (owner, 26 Dec 2026). Uses stripped `UIVisualEffectView` Gaussian backdrop layers (no gray
/// material tint or black opacity curtain) so pure `#000000` stays `#000000` while bubbles and text blur softly.
struct BottomTabBlurOverlay: View {
    let layer: String
    var gap: CGFloat = Metrics.Spacing.zero
    var hasComposer: Bool = true

    @Environment(\.areCompactTabsShown) private var isShown
    @Environment(\.homeIndicatorRoom) private var homeIndicatorRoom
    @Environment(OutsideThreadDoor.self) private var door
    @State private var wasShown = false

    private var isKept: Bool { door.isFrontLayer(layer) ? isShown : wasShown }

    private var slotHeight: CGFloat {
        Metrics.CompactTab.gap - Metrics.Spacing.s + Metrics.CompactTab.pillHeight + Metrics.CompactTab.edge
            - homeIndicatorRoom
    }

    var body: some View {
        let baseHeight = slotHeight + gap + homeIndicatorRoom
        let blurHeight = baseHeight + (hasComposer ? Metrics.Chat.rowFace + Metrics.Spacing.xl : Metrics.Spacing.xl)
        ZStack(alignment: .bottom) {
            if isKept {
                // Three stepped pure-Gaussian backdrop bands approximate a true progressive variable-radius blur
                // (light feather near top edge of composer -> lush ~22pt blur behind composer & tabs) with zero
                // gray tint over pure black and zero dark veil dulling blue bubbles.
                ZStack(alignment: .bottom) {
                    PureBackdropBlur(radius: 6)
                        .frame(height: blurHeight)
                        .mask(
                            LinearGradient(
                                stops: [
                                    .init(color: .black, location: 0.0),
                                    .init(color: .black, location: 0.72),
                                    .init(color: .clear, location: 1.0),
                                ],
                                startPoint: .bottom,
                                endPoint: .top
                            )
                        )
                    PureBackdropBlur(radius: 14)
                        .frame(height: blurHeight * 0.84)
                        .mask(
                            LinearGradient(
                                stops: [
                                    .init(color: .black, location: 0.0),
                                    .init(color: .black, location: 0.62),
                                    .init(color: .clear, location: 1.0),
                                ],
                                startPoint: .bottom,
                                endPoint: .top
                            )
                        )
                    PureBackdropBlur(radius: 24)
                        .frame(height: blurHeight * 0.66)
                        .mask(
                            LinearGradient(
                                stops: [
                                    .init(color: .black, location: 0.0),
                                    .init(color: .black, location: 0.55),
                                    .init(color: .clear, location: 1.0),
                                ],
                                startPoint: .bottom,
                                endPoint: .top
                            )
                        )
                }
                .frame(height: blurHeight, alignment: .bottom)
                .transition(.opacity)
            }
        }
        .frame(maxWidth: .infinity, alignment: .bottom)
        .ignoresSafeArea(.all, edges: .bottom)
        .ignoresSafeArea(.keyboard)
        .allowsHitTesting(false)
        .accessibilityHidden(true)
        .motion(Motion.standard, value: isKept)
        .onChange(of: isKept, initial: true) { wasShown = isKept }
    }
}

/// Pure zero-gray progressive blur overlay baked into a screen's top edge (e.g. `ChatPage`), sitting directly above
/// scroll content and below `.safeAreaBar(edge: .top)`. Because it is part of the page view itself instead of UIKit's
/// scroll-edge effect, interactive zoom/swipe-to-dismiss moves it 1-to-1 with zero black-bar flash on cancel.
struct TopScrollBlurOverlay: View {
    @Environment(\.hasTrailingSideBar) private var hasTrailingSideBar
    @Environment(\.windowSizeClass) private var windowSizeClass
    @State private var topInset: CGFloat = 0

    /// On unfolded Duo portrait the header pills sit inside `topInset` (alongside the status pill) rather than below it.
    private var isDuoPortrait: Bool { !hasTrailingSideBar && windowSizeClass == .regular }

    var body: some View {
        let blurHeight = topInset + (isDuoPortrait ? Metrics.Spacing.xl : Metrics.tapTarget + Metrics.Spacing.xl)
        ZStack(alignment: .top) {
            PureBackdropBlur(radius: 6)
                .frame(height: blurHeight)
                .mask(
                    LinearGradient(
                        stops: [
                            .init(color: .black, location: 0.0),
                            .init(color: .black, location: 0.70),
                            .init(color: .clear, location: 1.0),
                        ],
                        startPoint: .top,
                        endPoint: .bottom
                    )
                )
            PureBackdropBlur(radius: 14)
                .frame(height: blurHeight * 0.84)
                .mask(
                    LinearGradient(
                        stops: [
                            .init(color: .black, location: 0.0),
                            .init(color: .black, location: 0.60),
                            .init(color: .clear, location: 1.0),
                        ],
                        startPoint: .top,
                        endPoint: .bottom
                    )
                )
            PureBackdropBlur(radius: 24)
                .frame(height: blurHeight * 0.66)
                .mask(
                    LinearGradient(
                        stops: [
                            .init(color: .black, location: 0.0),
                            .init(color: .black, location: 0.52),
                            .init(color: .clear, location: 1.0),
                        ],
                        startPoint: .top,
                        endPoint: .bottom
                    )
                )
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
        .ignoresSafeArea(.all, edges: .top)
        .onGeometryChange(for: CGFloat.self) {
            $0.safeAreaInsets.top
        } action: { next in
            if abs(topInset - next) > 0.5 { topInset = next }
        }
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }
}

/// Pure Gaussian backdrop blur built from `UIVisualEffectView` with its material tint subviews and non-blur
/// color/luminance filters stripped so pure black stays `#000000` (zero gray lift) and colored bubbles glow cleanly.
private struct PureBackdropBlur: UIViewRepresentable {
    let radius: CGFloat

    func makeUIView(context _: Context) -> PureBackdropView {
        PureBackdropView(radius: radius)
    }

    func updateUIView(_ view: PureBackdropView, context _: Context) {
        view.radius = radius
    }

    final class PureBackdropView: UIVisualEffectView {
        var radius: CGFloat {
            didSet { if oldValue != radius { applyPureBlur() } }
        }

        init(radius: CGFloat) {
            self.radius = radius
            super.init(effect: UIBlurEffect(style: .regular))
            isUserInteractionEnabled = false
            backgroundColor = .clear
            registerForTraitChanges([UITraitUserInterfaceStyle.self]) { (view: PureBackdropView, _) in
                view.applyPureBlur()
            }
            applyPureBlur()
        }

        @available(*, unavailable) required init?(coder _: NSCoder) { fatalError() }

        override func didMoveToWindow() {
            super.didMoveToWindow()
            applyPureBlur()
        }

        override func layoutSubviews() {
            super.layoutSubviews()
            applyPureBlur()
        }

        private func applyPureBlur() {
            for subview in subviews {
                let filters = subview.layer.filters ?? []
                if let gaussian = filters.first(where: { String(describing: $0).contains("gaussianBlur") }) {
                    let object = gaussian as AnyObject
                    let currentRadius = object.value(forKey: "inputRadius") as? CGFloat
                    if currentRadius != radius {
                        object.setValue(radius, forKey: "inputRadius")
                    }
                    if filters.count != 1 {
                        subview.layer.filters = [gaussian]
                    }
                    if subview.isHidden { subview.isHidden = false }
                    if subview.alpha != 1 { subview.alpha = 1 }
                } else {
                    if !subview.isHidden { subview.isHidden = true }
                    if subview.alpha != 0 { subview.alpha = 0 }
                }
            }
        }
    }
}

/// Registers this view's frame with UIKit's native `UIScrollEdgeElementContainerInteraction` so the nearest
/// vertical scroll view (`ScrollView` or `List`) renders iOS's native `.soft` scroll-edge blur across this bar
/// even when the bar holds no opaque/glass control of its own (e.g. Messaging chat list above `CompactTabs`).
struct ScrollEdgePocket: UIViewRepresentable {
    let edge: UIRectEdge

    func makeUIView(context _: Context) -> PocketView {
        PocketView(edge: edge)
    }

    func updateUIView(_ view: PocketView, context _: Context) {
        view.attachIfNeeded()
    }

    final class PocketView: UIView {
        private let edge: UIRectEdge
        private let interaction = UIScrollEdgeElementContainerInteraction()
        private let shapeElement: UILabel = {
            let label = UILabel()
            label.text = " "
            label.textColor = .clear
            label.isUserInteractionEnabled = false
            label.isAccessibilityElement = false
            label.autoresizingMask = [.flexibleWidth, .flexibleHeight]
            return label
        }()

        init(edge: UIRectEdge) {
            self.edge = edge
            super.init(frame: .zero)
            isUserInteractionEnabled = false
            backgroundColor = .clear
            shapeElement.frame = bounds
            addSubview(shapeElement)
            interaction.edge = edge
            addInteraction(interaction)
        }

        @available(*, unavailable) required init?(coder _: NSCoder) { fatalError() }

        override func didMoveToWindow() {
            super.didMoveToWindow()
            attachIfNeeded()
        }

        override func layoutSubviews() {
            super.layoutSubviews()
            if shapeElement.frame != bounds { shapeElement.frame = bounds }
            attachIfNeeded()
        }

        func attachIfNeeded() {
            if let existing = interaction.scrollView, existing.window != nil { return }
            interaction.scrollView = nil
            guard let root = window else { return }
            var ancestor: UIView? = superview
            while let current = ancestor, current !== root {
                if let scroll = Self.findVerticalScrollView(in: current, excluding: self) {
                    if edge.contains(.bottom) {
                        scroll.bottomEdgeEffect.style = .soft
                        scroll.bottomEdgeEffect.isHidden = false
                    }
                    if edge.contains(.top) {
                        scroll.topEdgeEffect.style = .soft
                        scroll.topEdgeEffect.isHidden = false
                    }
                    interaction.scrollView = scroll
                    return
                }
                // Stop at this page's own UIViewController root so we never walk into UINavigationTransitionView
                // or attach to an outgoing screen's scroll view during a push transition.
                if current.next is UIViewController { return }
                ancestor = current.superview
            }
        }

        private static func findVerticalScrollView(in view: UIView, excluding ignored: UIView) -> UIScrollView? {
            if view === ignored { return nil }
            if let scroll = view as? UIScrollView,
                scroll.bounds.height > 120,
                !String(describing: type(of: scroll)).contains("Queuing"),
                scroll is UICollectionView || scroll is UITableView || scroll.alwaysBounceVertical
            {
                return scroll
            }
            for sub in view.subviews {
                if let found = findVerticalScrollView(in: sub, excluding: ignored) { return found }
            }
            return nil
        }
    }
}
