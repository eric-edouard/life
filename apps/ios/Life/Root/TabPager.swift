import LifeNavigation
import LifeUI
import SwiftUI
import UIKit.UIGestureRecognizerSubclass

/// Life and Messaging genuinely side by side in a native UIKit `UIPageViewController` (the owner, 25 Dec 2026):
/// both tabs stay live as child `UIHostingController`s with native 1:1 paging, momentum, and interruptibility, while
/// preserving each tab's native `UIScrollEdgeEffect` (`.soft` top and bottom blur) and window safe-area insets
/// without an enclosing SwiftUI `ScrollView(.horizontal)` swallowing `.safeAreaBar` interactions.
struct TabPager<Life: View, Messaging: View>: View {
    let isSwipeEnabled: Bool
    @Binding var selection: AppTab
    @ViewBuilder let life: () -> Life
    @ViewBuilder let messaging: () -> Messaging

    @Environment(OutsideThreadDoor.self) private var door

    /// The window's own, which the keyboard never swells.
    private static var homeIndicator: CGFloat {
        UIApplication.shared.connectedScenes.compactMap { ($0 as? UIWindowScene)?.keyWindow }.first?.safeAreaInsets
            .bottom ?? 0
    }

    var body: some View {
        PagerController(
            isSwipeEnabled: isSwipeEnabled,
            selection: $selection,
            life: life(),
            messaging: messaging()
        )
        .ignoresSafeArea()
        // The keyboard's room is made here, once: the padding stands inside what ignores the system's own (outside it, every
        // field in both tabs was lifted twice). While Search is in front, Search lifts its own bottom bar locally so the
        // underlying Life/Messaging/Settings screen never shrinks or floats on Back.
        .padding(.bottom, door.isSearchInFront ? 0 : door.keyboardRoom)
        .ignoresSafeArea(.keyboard)
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillChangeFrameNotification)) {
            notice in
            let end = notice.userInfo?[UIResponder.keyboardFrameEndUserInfoKey] as? CGRect ?? .zero
            let screen = (notice.object as? UIScreen)?.bounds
            let overlap: CGFloat =
                if KeyboardNotice.isOnScreen(end: end, screen: screen) {
                    // The keyboard's height counts the home indicator's room, already left. One point clear of its edge: a
                    // scroll view that touches it stretches under the keyboard.
                    max(0, (screen.map { $0.maxY - end.minY } ?? end.height) - Self.homeIndicator + 1)
                } else {
                    0
                }
            Motion.animate(Motion.keyboardRoom) { door.keyboardRoom = overlap }
        }
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillHideNotification)) { _ in
            Motion.animate(Motion.keyboardRoom) { door.keyboardRoom = 0 }
        }
        // Gone with the keyboard up (the Duo turned to its side rail), it would miss the keyboard leaving.
        .onDisappear { door.keyboardRoom = 0 }
    }
}

/// Hosts `Life` and `Messaging` as two persistent `UIHostingController` children inside a horizontal scrolling
/// `UIPageViewController`, keeping UIKit's native safe-area and `.safeAreaBar` scroll-edge blur intact on every tab.
private struct PagerController<Life: View, Messaging: View>: UIViewControllerRepresentable {
    let isSwipeEnabled: Bool
    @Binding var selection: AppTab
    let life: Life
    let messaging: Messaging

    func makeCoordinator() -> Coordinator {
        Coordinator(selection: $selection, life: life, messaging: messaging)
    }

    func makeUIViewController(context: Context) -> UIPageViewController {
        let pager = UIPageViewController(transitionStyle: .scroll, navigationOrientation: .horizontal)
        pager.dataSource = context.coordinator
        pager.delegate = context.coordinator
        pager.view.backgroundColor = .clear
        let initial = context.coordinator.controller(for: selection)
        pager.setViewControllers([initial], direction: .forward, animated: false)
        context.coordinator.displayed = selection
        context.coordinator.tuneScrollView(in: pager)
        return pager
    }

    func updateUIViewController(_ pager: UIPageViewController, context: Context) {
        let coord = context.coordinator
        coord.selection = $selection
        coord.lifeController.rootView = life
        coord.messagingController.rootView = messaging
        coord.tuneScrollView(in: pager)
        coord.pagerScrollView?.isScrollEnabled = isSwipeEnabled

        if coord.displayed != selection, !coord.isTransitioning {
            coord.transition(pager, to: selection, animated: true)
        }
    }

    final class Coordinator: NSObject, UIPageViewControllerDataSource, UIPageViewControllerDelegate {
        var selection: Binding<AppTab>
        let lifeController: UIHostingController<Life>
        let messagingController: UIHostingController<Messaging>
        var displayed: AppTab = .life
        var isTransitioning = false
        weak var pagerScrollView: UIScrollView?
        private weak var wiredScroll: UIScrollView?

        init(selection: Binding<AppTab>, life: Life, messaging: Messaging) {
            self.selection = selection
            self.lifeController = UIHostingController(rootView: life)
            self.messagingController = UIHostingController(rootView: messaging)
            self.lifeController.view.backgroundColor = .clear
            self.messagingController.view.backgroundColor = .clear
            super.init()
        }

        func controller(for tab: AppTab) -> UIViewController {
            tab == .life ? lifeController : messagingController
        }

        func tab(for controller: UIViewController) -> AppTab? {
            if controller === lifeController { return .life }
            if controller === messagingController { return .messaging }
            return nil
        }

        func transition(_ pager: UIPageViewController, to targetTab: AppTab, animated: Bool) {
            let direction: UIPageViewController.NavigationDirection = targetTab == .messaging ? .forward : .reverse
            let target = controller(for: targetTab)
            isTransitioning = true
            pager.setViewControllers([target], direction: direction, animated: animated) { [weak self, weak pager] _ in
                guard let self, let pager else { return }
                self.isTransitioning = false
                if let current = pager.viewControllers?.first, let shown = self.tab(for: current) {
                    self.displayed = shown
                }
                let desired = self.selection.wrappedValue
                if self.displayed != desired {
                    self.transition(pager, to: desired, animated: false)
                }
            }
        }

        func tuneScrollView(in pager: UIPageViewController) {
            guard let scroll = pager.view.subviews.first(where: { $0 is UIScrollView }) as? UIScrollView else {
                return
            }
            pagerScrollView = scroll
            scroll.bounces = false
            scroll.alwaysBounceHorizontal = false
            scroll.delaysContentTouches = false
            scroll.contentInsetAdjustmentBehavior = .never
            if wiredScroll !== scroll {
                wiredScroll = scroll
                let yield = EdgeYieldRecognizer(scrollView: scroll)
                scroll.addGestureRecognizer(yield)
                scroll.panGestureRecognizer.require(toFail: yield)
            }
        }

        func pageViewController(
            _: UIPageViewController, viewControllerBefore viewController: UIViewController
        ) -> UIViewController? {
            viewController === messagingController ? lifeController : nil
        }

        func pageViewController(
            _: UIPageViewController, viewControllerAfter viewController: UIViewController
        ) -> UIViewController? {
            viewController === lifeController ? messagingController : nil
        }

        func pageViewController(
            _: UIPageViewController,
            willTransitionTo _: [UIViewController]
        ) {
            isTransitioning = true
        }

        func pageViewController(
            _ pageViewController: UIPageViewController,
            didFinishAnimating _: Bool,
            previousViewControllers _: [UIViewController],
            transitionCompleted completed: Bool
        ) {
            isTransitioning = false
            if let current = pageViewController.viewControllers?.first, let shown = tab(for: current) {
                displayed = shown
            }
            if completed {
                if selection.wrappedValue != displayed {
                    selection.wrappedValue = displayed
                }
            } else if displayed != selection.wrappedValue {
                transition(pageViewController, to: selection.wrappedValue, animated: false)
            }
        }
    }
}

/// Recognizes horizontal drags that belong to an inner control rather than the tab pager (swiping past
/// an outer edge, closing an already-swiped list row, or dragging inside selected text), failing immediately
/// for genuine tab-to-tab swipes so the pager's native `panGestureRecognizer` tracks the finger 1:1.
private final class EdgeYieldRecognizer: UIGestureRecognizer, UIGestureRecognizerDelegate {
    private weak var scrollView: UIScrollView?
    private var start: CGPoint = .zero
    private var yieldsToChild = false

    init(scrollView: UIScrollView) {
        self.scrollView = scrollView
        super.init(target: nil, action: nil)
        cancelsTouchesInView = false
        delaysTouchesBegan = false
        delaysTouchesEnded = false
        delegate = self
    }

    override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent) {
        super.touchesBegan(touches, with: event)
        guard touches.count == 1, let touch = touches.first, let scroll = scrollView else {
            state = .failed
            return
        }
        start = touch.location(in: scroll.superview)
        yieldsToChild = Self.hasActiveChildSwipe(from: touch.view, stopAt: scroll)
    }

    override func touchesMoved(_ touches: Set<UITouch>, with event: UIEvent) {
        super.touchesMoved(touches, with: event)
        guard state == .possible, let touch = touches.first, let scroll = scrollView else { return }
        let current = touch.location(in: scroll.superview)
        let dx = current.x - start.x
        let dy = current.y - start.y
        guard abs(dx) > 4 || abs(dy) > 4 else { return }

        // Vertical drag: let inner vertical scrolls handle it; fail immediately.
        guard abs(dx) > abs(dy) else {
            state = .failed
            return
        }

        // Open row swipe actions or active text selection: claim so the pager pan fails, while
        // `cancelsTouchesInView = false` + simultaneous recognition let the inner control handle it.
        if yieldsToChild {
            state = .began
            return
        }

        // Genuine swipe toward the other tab: fail immediately so the pager's native pan takes over.
        state = .failed
    }

    override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent) {
        super.touchesEnded(touches, with: event)
        state = state == .began || state == .changed ? .ended : .failed
    }

    override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent) {
        super.touchesCancelled(touches, with: event)
        state = .cancelled
    }

    override func reset() {
        super.reset()
        start = .zero
        yieldsToChild = false
    }

    func gestureRecognizer(
        _: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer
    ) -> Bool {
        // Never run alongside the pager's own pan; allow every inner gesture (e.g. row swipe actions).
        other !== scrollView?.panGestureRecognizer
    }

    private static func hasActiveChildSwipe(from view: UIView?, stopAt limit: UIView) -> Bool {
        var current = view
        while let node = current, node !== limit {
            if let text = node as? UITextView, text.selectedRange.length > 0 { return true }
            if let list = node as? UICollectionView,
                list.visibleCells.contains(where: { $0.configurationState.isSwiped })
            {
                return true
            }
            current = node.superview
        }
        return false
    }
}
