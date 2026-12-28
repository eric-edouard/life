import LifeWire
import LifeUI
import SwiftUI
import UIKit

/// A chat page's own header, over its scroll: Back, who it is with, then each of its networks' own app, several in one
/// glass. Part of the page, not of the system's bar: it slides and zooms away with the page, and its glass is the
/// composer's (the owner, 25 Dec 2026).
struct ChatPageBar: ViewModifier {
    let head: ChatPageHead
    var zoomFrom: String?
    @Environment(\.dismiss) private var dismiss
    @Environment(OutsideThreadDoor.self) private var door
    @Environment(\.hasTrailingSideBar) private var hasTrailingSideBar
    @Environment(\.phoneLayout) private var phoneLayout
    @Environment(\.nativeTopBarCenterY) private var nativeTopBarCenterY
    @Environment(\.macHeaderTopInset) private var macHeaderTopInset
    @Environment(\.isEveryAppInstalled) private var isEveryAppInstalled

    /// Unfolded Duo portrait: no vertical rail, regular width. The system's `UINavigationBar` centers its buttons
    /// vertically with the top-right status pill inside `window.safeAreaInsets.top`; match that exact `midY`.
    private var isDuoPortrait: Bool { phoneLayout == .openUpright }
    private var isDesktop: Bool { phoneLayout == .desktop }

    private var windowTopInset: CGFloat {
        UIApplication.shared.connectedScenes
            .compactMap { ($0 as? UIWindowScene)?.keyWindow }
            .first?.safeAreaInsets.top ?? 0
    }

    private var duoPortraitTopPadding: CGFloat {
        let windowTop = windowTopInset
        guard windowTop > 0 else { return Metrics.Spacing.s }
        return max(0, (nativeTopBarCenterY ?? (windowTop * 0.55)) - Metrics.tapTarget / 2)
    }

    /// The networks whose app is on the phone; one whose link isn't read yet keeps its place.
    private var opens: [ChatNetworkOpen] {
        head.opens.filter { one in
            one.open?.isShown(isInstalled: { isAppInstalled($0, isEveryAppInstalled: isEveryAppInstalled) }) ?? true
        }
    }

    private var headerRow: some View {
        HStack(spacing: Metrics.Spacing.s) {
            if !hasTrailingSideBar { back }
            head.pageZoomSource(zoomFrom)
            if isDuoPortrait {
                if !opens.isEmpty { ChatOpenButtons(opens: opens) }
                Spacer(minLength: Metrics.Spacing.zero)
            } else {
                Spacer(minLength: Metrics.Spacing.zero)
                if !opens.isEmpty { ChatOpenButtons(opens: opens) }
            }
        }
        .padding(.leading, Metrics.Spacing.l)
        .padding(.trailing, isDuoPortrait ? 160 : Metrics.Spacing.l)
        .padding(.top, macHeaderTopInset)
        .padding(.bottom, Metrics.Spacing.s)
    }

    func body(content: Content) -> some View {
        content
            // The Duo's rail is the system's, and holds its Back.
            .toolbar(hasTrailingSideBar ? .visible : .hidden, for: .navigationBar)
            .background {
                if !hasTrailingSideBar {
                    SwipesBackWithoutBar {
                        UIApplication.shared.sendAction(
                            #selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
                    }
                }
            }
            .safeAreaBar(edge: .top, spacing: Metrics.Spacing.zero) {
                if isDesktop {
                    EmptyView()
                } else if isDuoPortrait {
                    // Reserve only the portion extending below the top safe area; the interactive header itself is
                    // hosted in `.overlay(alignment: .top)` with `.ignoresSafeArea(.container, edges: .top)` so its
                    // buttons stay 100% inside hit-test bounds instead of clipped above `.safeAreaBar` by negative padding.
                    let overflow = max(
                        0, duoPortraitTopPadding + Metrics.tapTarget + Metrics.Spacing.s - windowTopInset)
                    // Never of no height, or the system draws no edge at all.
                    ScrollEdgePocket(edge: .top)
                        .frame(maxWidth: .infinity)
                        .frame(height: max(overflow, Metrics.Spacing.s))
                        .allowsHitTesting(false)
                } else {
                    headerRow
                }
            }
            .safeAreaInset(edge: .top, spacing: Metrics.Spacing.zero) {
                if isDesktop {
                    headerRow
                        .background(alignment: .top) {
                            TopScrollBlurOverlay(screen: .chatList, minBarFoot: 36)
                        }
                }
            }
            .overlay(alignment: .top) {
                if isDuoPortrait {
                    headerRow
                        .padding(.top, duoPortraitTopPadding)
                        .ignoresSafeArea(.container, edges: .top)
                }
            }
    }

    private var back: some View {
        Button {
            UIApplication.shared.sendAction(
                #selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
            dismiss()
        } label: {
            Glyph(.back).foregroundStyle(Palette.fg)
                .frame(width: Metrics.tapTarget, height: Metrics.tapTarget).contentShape(.circle)
        }
        .buttonStyle(.plain)
        .glassEffect(.bar.interactive(), in: .circle)
        .accessibilityLabel("Back")
    }
}

/// The system refuses its swipe back on a page whose bar or Back is hidden (a chat's, search's): this keeps the edge
/// pop enabled and, for plain-pushed pages without a zoom transition, lets a mid-screen rightward swipe pop too.
struct SwipesBackWithoutBar: UIViewControllerRepresentable {
    var onWillDisappear: () -> Void = {}

    func makeUIViewController(context: Context) -> Controller { Controller(onWillDisappear: onWillDisappear) }
    func updateUIViewController(_ controller: Controller, context: Context) {
        controller.onWillDisappear = onWillDisappear
    }
    static func dismantleUIViewController(_ controller: Controller, coordinator: ()) { controller.tearDown() }

    final class Controller: UIViewController {
        var onWillDisappear: () -> Void
        private var allowances: [SwipeAllowance] = []
        private var midScreenPop: MidScreenPop?

        init(onWillDisappear: @escaping () -> Void) {
            self.onWillDisappear = onWillDisappear
            super.init(nibName: nil, bundle: nil)
        }

        @available(*, unavailable) required init?(coder: NSCoder) { fatalError("made in code") }

        override func viewDidAppear(_ animated: Bool) {
            super.viewDidAppear(animated)
            guard allowances.isEmpty, let navigationController else { return }
            allowances = [
                navigationController.interactivePopGestureRecognizer,
                navigationController.interactiveContentPopGestureRecognizer,
            ].compactMap(\.self).map {
                SwipeAllowance(swipe: $0, pages: navigationController)
            }
            if navigationController.topViewController?.preferredTransition == nil, midScreenPop == nil {
                midScreenPop = MidScreenPop(pages: navigationController)
            }
        }

        override func viewWillDisappear(_ animated: Bool) {
            super.viewWillDisappear(animated)
            onWillDisappear()
            tearDown()
        }

        func tearDown() {
            for allowance in allowances { allowance.giveBack() }
            allowances = []
            midScreenPop?.remove()
            midScreenPop = nil
        }
    }
}

/// A rightward horizontal swipe from the middle of a plain-pushed chat pops it when the system's content pop is
/// withheld behind a hidden navigation bar.
private final class MidScreenPop: NSObject, UIGestureRecognizerDelegate {
    private let pan = UIPanGestureRecognizer()
    private weak var pages: UINavigationController?

    init(pages: UINavigationController) {
        self.pages = pages
        super.init()
        pan.maximumNumberOfTouches = 1
        pan.delegate = self
        pan.addTarget(self, action: #selector(handle(_:)))
        pages.view.addGestureRecognizer(pan)
    }

    func remove() { pan.view?.removeGestureRecognizer(pan) }

    @objc private func handle(_ recognizer: UIPanGestureRecognizer) {
        guard recognizer.state == .ended, let pages, pages.viewControllers.count > 1,
            pages.transitionCoordinator == nil
        else { return }
        let moved = recognizer.translation(in: pages.view).x
        let speed = recognizer.velocity(in: pages.view).x
        if moved > 60 || speed > 400 { pages.popViewController(animated: true) }
    }

    func gestureRecognizerShouldBegin(_ recognizer: UIGestureRecognizer) -> Bool {
        guard let pages, pages.viewControllers.count > 1, pages.transitionCoordinator == nil,
            let pan = recognizer as? UIPanGestureRecognizer
        else { return false }
        // Let the system's interactive edge pop own the left edge, and never steal drags from an editable composer.
        let location = pan.location(in: pages.view)
        guard location.x >= 30 else { return false }
        if let hit = pages.view.hitTest(location, with: nil),
            sequence(first: hit as UIResponder?, next: { $0?.next }).contains(where: {
                ($0 as? UITextView)?.isEditable == true || $0 is UITextField
            })
        {
            return false
        }
        let speed = pan.velocity(in: pages.view)
        return speed.x > 0 && abs(speed.x) > 1.5 * abs(speed.y)
    }

    func gestureRecognizer(
        _: UIGestureRecognizer, shouldRequireFailureOf other: UIGestureRecognizer
    ) -> Bool {
        guard let pages, other !== pan, other is UIPanGestureRecognizer, let view = other.view else { return false }
        return view !== pages.view && view.isDescendant(of: pages.view) && !(view is UIScrollView)
    }

    func gestureRecognizer(
        _: UIGestureRecognizer, shouldBeRequiredToFailBy other: UIGestureRecognizer
    ) -> Bool {
        other is UIPanGestureRecognizer && other.view is UIScrollView && !(other.view is UITextView)
    }
}

/// Stands before one swipe's own delegate and answers whether it may begin while the system bar is hidden.
private final class SwipeAllowance: NSObject, UIGestureRecognizerDelegate {
    private let swipe: UIGestureRecognizer
    private let before: (any UIGestureRecognizerDelegate)?
    private weak var pages: UINavigationController?

    init(swipe: UIGestureRecognizer, pages: UINavigationController) {
        self.swipe = swipe
        self.pages = pages
        before = swipe.delegate
        super.init()
        swipe.isEnabled = true
        swipe.delegate = self
    }

    func giveBack() {
        if swipe.delegate === self { swipe.delegate = before }
    }

    func gestureRecognizer(_: UIGestureRecognizer, shouldReceive _: UITouch) -> Bool {
        true
    }

    func gestureRecognizerShouldBegin(_ recognizer: UIGestureRecognizer) -> Bool {
        guard (pages?.viewControllers.count ?? 0) > 1, pages?.transitionCoordinator == nil else { return false }
        guard let pan = recognizer as? UIPanGestureRecognizer else { return true }
        let speed = pan.velocity(in: pan.view)
        return speed.x > 0 && abs(speed.x) > abs(speed.y)
    }

    func gestureRecognizer(
        _: UIGestureRecognizer, shouldBeRequiredToFailBy other: UIGestureRecognizer
    ) -> Bool {
        other is UIPanGestureRecognizer && other.view is UIScrollView && !(other.view is UITextView)
    }
}

/// His apps with them, side by side in one glass: close together, so the name has the room.
private struct ChatOpenButtons: View {
    let opens: [ChatNetworkOpen]

    /// One alone is a round button; several share a capsule.
    private static func width(of count: Int) -> CGFloat {
        count == 1 ? Metrics.tapTarget : CGFloat(count) * each + 2 * end
    }
    private static let each: CGFloat = 38
    private static let end = Metrics.Spacing.xs

    var body: some View {
        HStack(spacing: Metrics.Spacing.zero) {
            ForEach(opens) { one in
                ChatOpenButton(network: one.network, open: one.open).frame(maxWidth: .infinity)
            }
        }
        .padding(.horizontal, opens.count == 1 ? 0 : Self.end)
        .frame(width: Self.width(of: opens.count), height: Metrics.tapTarget)
        .glassEffect(.bar.interactive(), in: .capsule)
    }
}

/// One network's mark in the bar, alone (the owner, 23 Dec 2026: no arrow): its own chat, in its own app.
private struct ChatOpenButton: View {
    let network: String
    /// Nil until the page is read: in its place, not pressable yet.
    let open: ChatOpen?
    @Environment(Toasts.self) private var toasts: Toasts?

    var body: some View {
        Button {
            if let open { ChatOpenLink.follow(open, toasts: toasts) }
        } label: {
            NetworkMark(network: network, size: kOpenMark)
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .disabled(open == nil)
        .accessibilityLabel(open?.label ?? "Open in \(NetworkName.name(network))")
        .accessibilityHint("Opens another app")
    }
}

private let kOpenMark: CGFloat = 22

extension EnvironmentValues {
    /// The native `UINavigationBar` button vertical center measured from `PhoneControls`, so `ChatPageBar` matches
    /// the exact native top-bar vertical alignment on unfolded Duo portrait.
    @Entry var nativeTopBarCenterY: CGFloat? = nil
    /// Top inset for custom page headers on Mac Catalyst where the title bar is hidden and content runs to y = 0.
    @Entry var macHeaderTopInset: CGFloat = 0
}
