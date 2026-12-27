import LifeUI
import SwiftUI
import UIKit

/// The four ways a phone shows Life. Use the whole window, never the width of a single pane. The rail also appears
/// on an open Duo held sideways, so neither width nor rail alone identifies a fold.
enum PhoneLayout {
    case phone, foldedDuo, openUpright, openSideways

    init(width: UserInterfaceSizeClass?, rail: HorizontalEdge?) {
        switch (width == .regular, rail != nil) {
        case (false, false): self = .phone
        case (false, true): self = .foldedDuo
        case (true, false): self = .openUpright
        case (true, true): self = .openSideways
        }
    }
}

/// What softens where content runs under a bar, by screen and by how the phone is held. A screen reads its value here
/// and never asks for the layout itself.
///
/// | | `phone` | `foldedDuo` | `openUpright` | `openSideways` |
/// |---|---|---|---|---|
/// | Status bar | top | on the rail | top | on the rail |
/// | Tabs | bottom | on the rail | bottom | on the rail |
/// | Life, top | blur and fade | blur and fade | blur and fade | blur and fade |
/// | Chat list, top | blur and fade | blur and fade, lower | blur and fade | blur and fade |
/// | Chat, top | blur only | blur only, one row | blur only, medium | blur only, one row |
/// | All three, bottom | both | blur and fade | both | blur and fade |
/// | Work pill on Life | above the edge | in the edge | in the edge | in the edge |
///
/// The system's edge follows its bar, so it is shorter by itself where the status bar or the tabs are on the rail. A drawn
/// height is given here for each pose.
///
/// Every other screen has the system's blur and fade, whatever the layout. The computer's screen has a fade without
/// blur (`ComputerScreenScrim`).
enum EdgeBlur {
    enum Screen { case life, chatList, chat }

    /// iOS's soft scroll edge: blurs, and fades to the page's color (black in dark mode). As tall as the bar over it,
    /// plus `lower`.
    case systemBlurAndFade(lower: CGFloat = 0)
    /// Life's `ProgressiveBlur`: no fade, so black stays black and a blue bubble keeps its blue. Measured from the
    /// screen's edge.
    case drawnBlurOnly(height: CGFloat)
    /// The drawn blur over the system's blur and fade.
    case both(drawnHeight: CGFloat)

    /// `headerFoot`: where a chat's header ends, from the top of the screen, the status bar included if one is there.
    static func top(_ screen: Screen, _ layout: PhoneLayout, headerFoot: CGFloat = 0) -> EdgeBlur {
        switch (screen, layout) {
        case (.life, _), (.chatList, .phone), (.chatList, .openUpright), (.chatList, .openSideways):
            .systemBlurAndFade()
        case (.chatList, .foldedDuo):
            .systemBlurAndFade(lower: Metrics.Spacing.s)
        case (.chat, .phone):
            .drawnBlurOnly(height: headerFoot + Metrics.tapTarget + Metrics.Spacing.xl)
        // The rail holds the controls and the status bar: one row.
        case (.chat, .foldedDuo), (.chat, .openSideways):
            .drawnBlurOnly(height: Metrics.tapTarget + Metrics.Spacing.m)
        // The header stands in the status bar's own row.
        case (.chat, .openUpright):
            .drawnBlurOnly(height: headerFoot + Metrics.Spacing.xl)
        }
    }

    /// The same on Life, the chat list and a chat.
    static func bottom(_ layout: PhoneLayout) -> EdgeBlur {
        switch layout {
        // The tabs, the field over them and a feather above.
        case .phone, .openUpright:
            .both(
                drawnHeight: Metrics.CompactTab.gap - Metrics.Spacing.s + Metrics.CompactTab.pillHeight
                    + Metrics.CompactTab.edge + Metrics.Chat.rowFace + Metrics.Spacing.xl)
        // The tabs are on the rail.
        case .foldedDuo, .openSideways:
            .systemBlurAndFade()
        }
    }

    /// Whether Life's bottom edge rises over the work pill, or stops at the field under it.
    static func isBehindWorkPill(_ layout: PhoneLayout) -> Bool {
        switch layout {
        case .phone: false
        case .foldedDuo, .openUpright, .openSideways: true
        }
    }

    var drawnHeight: CGFloat? {
        switch self {
        case .systemBlurAndFade: nil
        case .drawnBlurOnly(let height), .both(let height): height
        }
    }

    /// Room added under the bar, which the system's edge follows.
    var lower: CGFloat {
        if case .systemBlurAndFade(let lower) = self { lower } else { 0 }
    }
}

/// The drawn bottom edge of a tab's root or a chat, over the scroll and under the field and `CompactTabs`. Outside
/// `.safeAreaBar(edge: .bottom)`, so it never rides or trails a closing keyboard (owner, 26 Dec 2026).
struct BottomTabBlurOverlay: View {
    let layer: String

    @Environment(\.phoneLayout) private var layout
    @Environment(\.areCompactTabsShown) private var isShown
    @Environment(OutsideThreadDoor.self) private var door
    @State private var wasShown = false

    private var isKept: Bool { door.isFrontLayer(layer) ? isShown : wasShown }

    var body: some View {
        ZStack {
            if let height = EdgeBlur.bottom(layout).drawnHeight {
                ProgressiveBlur(edge: .bottom, height: height).opacity(isKept ? 1 : 0)
            }
        }
        .frame(maxWidth: .infinity, alignment: .bottom)
        .ignoresSafeArea(.all, edges: .bottom)
        .ignoresSafeArea(.keyboard)
        .motion(Motion.standard, value: isKept)
        .onChange(of: isKept, initial: true) { wasShown = isKept }
    }
}

/// A chat's drawn top edge, over the scroll and under its header. Part of the page, where the system's edge flashed a
/// black bar when a swipe to close was cancelled (owner, 25 Dec 2026).
struct TopScrollBlurOverlay: View {
    @Environment(\.phoneLayout) private var layout
    @State private var headerFoot: CGFloat = 0

    var body: some View {
        ProgressiveBlur(edge: .top, height: EdgeBlur.top(.chat, layout, headerFoot: headerFoot).drawnHeight ?? 0)
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
            .ignoresSafeArea(.all, edges: .top)
            .onGeometryChange(for: CGFloat.self) {
                $0.safeAreaInsets.top
            } action: { next in
                if abs(headerFoot - next) > 0.5 { headerFoot = next }
            }
    }
}

/// Three bands of pure blur, stronger toward the screen's edge, each feathered at its inner end. No gray and no dark
/// veil: black stays black and a blue bubble keeps its blue.
private struct ProgressiveBlur: View {
    let edge: VerticalEdge
    let height: CGFloat

    /// A band's radius, its share of the height, and how much of it is solid before the feather.
    private var bands: [(radius: CGFloat, share: CGFloat, solid: CGFloat)] {
        switch edge {
        case .top: [(6, 1, 0.70), (14, 0.84, 0.60), (24, 0.66, 0.52)]
        case .bottom: [(6, 1, 0.72), (14, 0.84, 0.62), (24, 0.66, 0.55)]
        }
    }

    var body: some View {
        let outer: Alignment = edge == .top ? .top : .bottom
        ZStack(alignment: outer) {
            ForEach(bands, id: \.radius) { band in
                PureBackdropBlur(radius: band.radius)
                    .frame(height: height * band.share)
                    .mask(
                        LinearGradient(
                            stops: [
                                .init(color: .black, location: 0),
                                .init(color: .black, location: band.solid),
                                .init(color: .clear, location: 1),
                            ],
                            startPoint: edge == .top ? .top : .bottom,
                            endPoint: edge == .top ? .bottom : .top
                        )
                    )
            }
        }
        .frame(height: height, alignment: outer)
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
