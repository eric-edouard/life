import LifeUI
import SwiftUI
import UIKit

/// The five ways Life lays out a window: four phone poses plus the Mac desktop shell. Use the whole window, never the
/// width of a single pane. The rail also appears on an open Duo held sideways, so neither width nor rail alone
/// identifies a fold.
enum PhoneLayout {
    case phone, foldedDuo, openUpright, openSideways, desktop

    init(width: UserInterfaceSizeClass?, rail: HorizontalEdge?) {
        switch (width == .regular, rail != nil) {
        case (false, false): self = .phone
        case (false, true): self = .foldedDuo
        case (true, false): self = .openUpright
        case (true, true): self = .openSideways
        }
    }

    /// From Life's own tabs to the screen's bottom edge.
    var tabEdge: CGFloat { self == .openUpright ? Metrics.CompactTab.edgeOpen : Metrics.CompactTab.edge }
}

/// What softens where content runs under a bar, by screen and by how the phone is held. A screen reads its value here
/// and never asks for the layout itself.
///
/// | | `phone` | `foldedDuo` | `openUpright` | `openSideways` |
/// |---|---|---|---|---|
/// | Status bar | top | on the rail | top | on the rail |
/// | Tabs | bottom | on the rail | bottom | on the rail |
/// | Life, top | blur and fade | blur and fade | blur and fade | blur and fade |
/// | A chat, top | drawn blur | drawn blur | drawn blur | drawn blur |
/// | Chat list, top | drawn blur and fade | drawn blur and fade | drawn blur and fade | drawn blur and fade |
/// | All three, bottom | both | blur and fade | both | blur and fade |
/// | Work pill on Life | above the edge | in the edge | in the edge | in the edge |
///
/// The system's edge follows its bar, so it is shorter by itself where the status bar or the tabs are on the rail. The
/// chat list's drawn blur follows its bar too, down to the foot of the network filters, and a chat's to its header's.
///
/// Every other screen has the system's blur and fade, whatever the layout. The computer's screen has a fade without
/// blur (`ComputerScreenScrim`).
enum EdgeBlur {
    enum Screen { case life, chatList, chat }

    /// iOS's soft scroll edge: blurs, and fades to the page's color (black in dark mode). As tall as the bar over it.
    case systemBlurAndFade
    /// Life's `ProgressiveBlur` over the system's, measured from the screen's edge. It only blurs, so a blue bubble keeps
    /// its blue.
    case both(drawnHeight: CGFloat)
    /// Life's alone, the system's hidden: only blurs, never a black fade.
    case drawnBlur(height: CGFloat)
    /// Life's alone, the system's hidden: blurs, and dims toward the page's color without ever reaching it, so what
    /// passes stays visible.
    case drawnBlurAndFade(height: CGFloat)

    /// `barFoot`: where the screen's top bar ends, from the top of the screen, the status bar included if one is there.
    static func top(_ screen: Screen, barFoot: CGFloat) -> EdgeBlur {
        switch screen {
        case .life: .systemBlurAndFade
        // The system's edge has faded out by the filters, where rows ran sharp behind them, and is near black at the
        // title. This one melts away just under the filters, with no line where it ends (owner, 27 Dec 2026).
        case .chatList: .drawnBlurAndFade(height: barFoot + Metrics.Spacing.xl)
        // iOS drops its own edge while a page zooms and pops it back after, black, over messages already there. This one
        // is part of the page, so it comes and goes with it (owner, 30 Dec 2026: "the blur was great", no black).
        case .chat: .drawnBlur(height: barFoot + Metrics.Spacing.xl)
        }
    }

    /// The same on Life, the chat list and a chat.
    static func bottom(_ layout: PhoneLayout) -> EdgeBlur {
        switch layout {
        // The tabs, the field over them and a feather above.
        case .phone, .openUpright:
            .both(
                drawnHeight: Metrics.CompactTab.gap - Metrics.Spacing.s + Metrics.CompactTab.pillHeight
                    + layout.tabEdge + Metrics.Chat.rowFace + Metrics.Spacing.xl)
        // The tabs are on the rail or in the desktop sidebar.
        case .foldedDuo, .openSideways, .desktop:
            .systemBlurAndFade
        }
    }

    /// What Life draws of it, at the screen's `edge`.
    @ViewBuilder
    func drawn(at edge: VerticalEdge) -> some View {
        switch self {
        case .systemBlurAndFade: EmptyView()
        case .both(let height): ProgressiveBlur(edge: edge, height: height, fades: false)
        case .drawnBlur(let height): ProgressiveBlur(edge: edge, height: height, fades: false)
        case .drawnBlurAndFade(let height): ProgressiveBlur(edge: edge, height: height, fades: true)
        }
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
            EdgeBlur.bottom(layout).drawn(at: .bottom).opacity(isKept ? 1 : 0)
        }
        .frame(maxWidth: .infinity, alignment: .bottom)
        .ignoresSafeArea(.all, edges: .bottom)
        .ignoresSafeArea(.keyboard)
        .motion(Motion.standard, value: isKept)
        .onChange(of: isKept, initial: true) { wasShown = isKept }
    }
}

/// The drawn top edge of the chat list or a chat, over the rows and under its title or header.
struct TopScrollBlurOverlay: View {
    let screen: EdgeBlur.Screen

    @State private var barFoot: CGFloat = 0

    var body: some View {
        ZStack {
            EdgeBlur.top(screen, barFoot: barFoot).drawn(at: .top)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
        .ignoresSafeArea(.all, edges: .top)
        .onGeometryChange(for: CGFloat.self) {
            $0.safeAreaInsets.top
        } action: { next in
            if abs(barFoot - next) > 0.5 { barFoot = next }
        }
        .allowsHitTesting(false)
    }
}

/// Bands of pure blur, stronger toward the screen's edge, each feathered at its inner end. No gray and no dark
/// veil: black stays black and a blue bubble keeps its blue, unless it `fades`.
private struct ProgressiveBlur: View {
    let edge: VerticalEdge
    let height: CGFloat
    let fades: Bool

    /// A band's radius, its share of the height, and how much of it is solid before the feather.
    private var bands: [(radius: CGFloat, share: CGFloat, solid: CGFloat)] {
        switch edge {
        // Light steps with long feathers: a row softens little by little as it goes under the filters, and is still
        // seen behind the title, as on Life. Stronger, the blur smears a row into nothing.
        case .top: [(1.5, 1, 0.6), (3, 0.92, 0.55), (6, 0.82, 0.5)]
        case .bottom: [(6, 1, 0.72), (14, 0.84, 0.62), (24, 0.66, 0.55)]
        }
    }

    private var start: UnitPoint { edge == .top ? .top : .bottom }
    private var end: UnitPoint { edge == .top ? .bottom : .top }

    /// A fade is slow at both ends, so no line shows where it starts or stops.
    private func feather(_ color: Color, solid: CGFloat) -> LinearGradient {
        LinearGradient(
            stops: stride(from: 0, through: 1, by: 0.125).map { step in
                .init(
                    color: color.opacity(1 - (fades ? UnitCurve.easeInOut.value(at: step) : step)),
                    location: solid + (1 - solid) * step)
            }, startPoint: start, endPoint: end)
    }

    var body: some View {
        let outer: Alignment = edge == .top ? .top : .bottom
        ZStack(alignment: outer) {
            ForEach(bands, id: \.radius) { band in
                PureBackdropBlur(radius: band.radius)
                    .frame(height: height * band.share)
                    .mask(feather(.black, solid: band.solid))
            }
            if fades { feather(Palette.bg, solid: 0.35).opacity(0.42) }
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
