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
                let gradientHeight = height + gap + homeIndicatorRoom + Metrics.Spacing.xxl + Metrics.Spacing.l
                ScrollEdgePocket(edge: .bottom)
                // Progressive vertical blur within the view when bottom tabs are shown (never on Duo side rail),
                // replacing the black gradient 1-to-1 so content behind the tabs and composer softens smoothly from
                // full blur at the bottom into clear transparency at the top (owner, 25 Dec 2026).
                ZStack {
                    Rectangle()
                        .fill(.ultraThinMaterial)
                        .mask(
                            LinearGradient(
                                stops: [
                                    .init(color: .black, location: 0.0),
                                    .init(color: .black.opacity(0.82), location: 0.48),
                                    .init(color: .black.opacity(0.28), location: 0.78),
                                    .init(color: .clear, location: 1.0),
                                ],
                                startPoint: .bottom,
                                endPoint: .top
                            )
                        )
                    Rectangle()
                        .fill(.regularMaterial)
                        .mask(
                            LinearGradient(
                                stops: [
                                    .init(color: .black, location: 0.0),
                                    .init(color: .black.opacity(0.75), location: 0.36),
                                    .init(color: .clear, location: 0.72),
                                ],
                                startPoint: .bottom,
                                endPoint: .top
                            )
                        )
                }
                .frame(height: gradientHeight)
                .padding(.bottom, -homeIndicatorRoom)
                .transition(.opacity)
            }
        }
        .frame(maxWidth: .infinity)
        .frame(height: isKept ? height + gap : 0, alignment: .bottom)
        .zIndex(-1)
        .allowsHitTesting(false)
        .accessibilityHidden(true)
        .motion(isKept ? Motion.keyboard : nil, value: isKept)
        .onChange(of: isKept, initial: true) { wasShown = isKept }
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
