import LifeNavigation
import LifeUI
import SwiftUI
import UIKit.UIGestureRecognizerSubclass

/// Life and Messaging genuinely side by side in a native UIKit paging `UIScrollView` (the owner, 25 Dec 2026):
/// both tabs stay permanently mounted as child `UIHostingController`s with native 1:1 paging, momentum, zero
/// mount hitch on drag start, instant tab-pill sync on swipe release, and an interruptible spring transition on
/// tab-bar tap — while preserving each tab's native `UIScrollEdgeEffect` (`.soft` top and bottom blur) and window
/// safe-area insets without an enclosing SwiftUI `ScrollView(.horizontal)` swallowing `.safeAreaBar` interactions.
struct TabPager<Life: View, Messaging: View>: View {
    let isSwipeEnabled: Bool
    @Binding var selection: AppTab
    @ViewBuilder let life: () -> Life
    @ViewBuilder let messaging: () -> Messaging

    var body: some View {
        PagerController(
            isSwipeEnabled: isSwipeEnabled,
            selection: $selection,
            life: life(),
            messaging: messaging()
        )
        .ignoresSafeArea()
        .modifier(TabPagerKeyboardRoom())
    }
}

/// Isolated so keyboard-height frames never re-evaluate `PagerController` or reassign both tabs' `rootView`s.
private struct TabPagerKeyboardRoom: ViewModifier {
    @Environment(OutsideThreadDoor.self) private var door

    /// The window's own, which the keyboard never swells.
    private static var homeIndicator: CGFloat {
        UIApplication.shared.connectedScenes.compactMap { ($0 as? UIWindowScene)?.keyWindow }.first?.safeAreaInsets
            .bottom ?? 0
    }

    private var hidesKeyboardRoom: Bool {
        !door.modals.isEmpty || door.isSearchInFront || (door.selectedTab == .messaging && door.messagingPath.isEmpty)
    }

    func body(content: Content) -> some View {
        content
            // The keyboard's room is made here, once: the padding stands inside what ignores the system's own (outside
            // it, every field in both tabs was lifted twice). While Search is in front or Messaging is at its root
            // chat list (no composer), never shrink the underlying tab with a black keyboard gap.
            .padding(.bottom, hidesKeyboardRoom ? 0 : door.keyboardRoom)
            .ignoresSafeArea(.keyboard)
            .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillChangeFrameNotification)) {
                notice in
                let end = notice.userInfo?[UIResponder.keyboardFrameEndUserInfoKey] as? CGRect ?? .zero
                let screen = (notice.object as? UIScreen)?.bounds
                let overlap: CGFloat =
                    if KeyboardNotice.isOnScreen(end: end, screen: screen) {
                        // The keyboard's height counts the home indicator's room, already left. One point clear of its
                        // edge: a scroll view that touches it stretches under the keyboard.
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

/// Hosts `Life` and `Messaging` as two permanently mounted `UIHostingController` children inside a native UIKit
/// paging `UIScrollView`, keeping UIKit's native safe-area and `.safeAreaBar` scroll-edge blur intact on every tab.
private struct PagerController<Life: View, Messaging: View>: UIViewControllerRepresentable {
    let isSwipeEnabled: Bool
    @Binding var selection: AppTab
    let life: Life
    let messaging: Messaging

    func makeUIViewController(context: Context) -> PagerHostController<Life, Messaging> {
        PagerHostController(
            initialTab: selection,
            isSwipeEnabled: isSwipeEnabled,
            life: life,
            messaging: messaging,
            onSelect: { selection = $0 }
        )
    }

    func updateUIViewController(_ host: PagerHostController<Life, Messaging>, context: Context) {
        host.onSelect = { selection = $0 }
        host.update(life: life, messaging: messaging, isSwipeEnabled: isSwipeEnabled, selection: selection)
    }
}

private final class PagerHostController<Life: View, Messaging: View>: UIViewController, UIScrollViewDelegate {
    let scrollView = UIScrollView()
    let lifeController: UIHostingController<Life>
    let messagingController: UIHostingController<Messaging>
    var onSelect: (AppTab) -> Void

    private var displayed: AppTab
    private var lastBoundsSize: CGSize = .zero
    private var transitionAnimator: UIViewPropertyAnimator?
    private var pendingRoots: (life: Life, messaging: Messaging)?

    private var isMoving: Bool {
        scrollView.isDragging || scrollView.isDecelerating || transitionAnimator != nil
    }

    init(
        initialTab: AppTab,
        isSwipeEnabled: Bool,
        life: Life,
        messaging: Messaging,
        onSelect: @escaping (AppTab) -> Void
    ) {
        self.displayed = initialTab
        self.lifeController = UIHostingController(rootView: life)
        self.messagingController = UIHostingController(rootView: messaging)
        self.onSelect = onSelect
        super.init(nibName: nil, bundle: nil)
        scrollView.isScrollEnabled = isSwipeEnabled
    }

    @available(*, unavailable) required init?(coder: NSCoder) { fatalError("made in code") }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .clear

        scrollView.isPagingEnabled = true
        scrollView.bounces = false
        scrollView.alwaysBounceHorizontal = false
        scrollView.alwaysBounceVertical = false
        scrollView.showsHorizontalScrollIndicator = false
        scrollView.showsVerticalScrollIndicator = false
        scrollView.delaysContentTouches = false
        scrollView.contentInsetAdjustmentBehavior = .never
        scrollView.backgroundColor = .clear
        scrollView.delegate = self
        view.addSubview(scrollView)

        let yield = EdgeYieldRecognizer(scrollView: scrollView)
        scrollView.addGestureRecognizer(yield)
        scrollView.panGestureRecognizer.require(toFail: yield)

        for child in [lifeController as UIViewController, messagingController as UIViewController] {
            addChild(child)
            child.view.backgroundColor = .clear
            scrollView.addSubview(child.view)
            child.didMove(toParent: self)
        }
    }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        let size = view.bounds.size
        guard size.width > 0, size.height > 0 else { return }

        if scrollView.frame != view.bounds {
            scrollView.frame = view.bounds
        }
        let targetContentSize = CGSize(width: size.width * 2, height: size.height)
        if scrollView.contentSize != targetContentSize {
            scrollView.contentSize = targetContentSize
        }

        let lifeFrame = CGRect(x: 0, y: 0, width: size.width, height: size.height)
        let messagingFrame = CGRect(x: size.width, y: 0, width: size.width, height: size.height)
        if lifeController.view.frame != lifeFrame { lifeController.view.frame = lifeFrame }
        if messagingController.view.frame != messagingFrame { messagingController.view.frame = messagingFrame }

        if lastBoundsSize.width != size.width {
            lastBoundsSize = size
        }
        // Always ensure the pager rests on a full page boundary when idle (never stuck halfway between Life and
        // Messaging after a Duo fold/unfold, rotation, or mid-swipe disable).
        let expectedX = offsetX(for: displayed, width: size.width)
        if !isMoving, abs(scrollView.contentOffset.x - expectedX) > 0.5 {
            scrollView.setContentOffset(CGPoint(x: expectedX, y: 0), animated: false)
        }
    }

    func update(life: Life, messaging: Messaging, isSwipeEnabled: Bool, selection: AppTab) {
        if isMoving {
            // Defer SwiftUI rootView re-diffing until the horizontal glide settles so finger-lift tab-pill sync
            // never triggers a mid-deceleration commit hitch.
            pendingRoots = (life, messaging)
        } else {
            pendingRoots = nil
            lifeController.rootView = life
            messagingController.rootView = messaging
        }
        if scrollView.isScrollEnabled != isSwipeEnabled {
            scrollView.isScrollEnabled = isSwipeEnabled
            if !isSwipeEnabled {
                // Disabling swipe mid-drag/transition (e.g. pushing a page or opening the keyboard) must snap to the
                // active tab immediately instead of freezing halfway between tabs.
                transitionAnimator?.stopAnimation(true)
                transitionAnimator = nil
                let width = view.bounds.width
                if width > 0 {
                    let expectedX = offsetX(for: displayed, width: width)
                    if abs(scrollView.contentOffset.x - expectedX) > 0.5 {
                        scrollView.setContentOffset(CGPoint(x: expectedX, y: 0), animated: false)
                    }
                }
                flushPendingRootsIfIdle()
            }
        }
        if displayed != selection {
            animate(to: selection)
        }
    }

    private func flushPendingRootsIfIdle() {
        guard !isMoving, let pending = pendingRoots else { return }
        pendingRoots = nil
        lifeController.rootView = pending.life
        messagingController.rootView = pending.messaging
    }

    private func offsetX(for tab: AppTab, width: CGFloat) -> CGFloat {
        tab == .life ? 0 : width
    }

    private func animate(to targetTab: AppTab) {
        displayed = targetTab
        let width = view.bounds.width
        guard width > 0 else { return }
        let targetX = offsetX(for: targetTab, width: width)
        guard abs(scrollView.contentOffset.x - targetX) > 0.5 else { return }

        transitionAnimator?.stopAnimation(true)
        transitionAnimator = nil

        if UIAccessibility.isReduceMotionEnabled {
            scrollView.setContentOffset(CGPoint(x: targetX, y: 0), animated: false)
            return
        }

        // Crisp, interruptible spring matching native iOS sheet/pager feel.
        let timing = UISpringTimingParameters(dampingRatio: 0.92, initialVelocity: .zero)
        let animator = UIViewPropertyAnimator(duration: 0.34, timingParameters: timing)
        animator.addAnimations { [weak scrollView] in
            scrollView?.contentOffset = CGPoint(x: targetX, y: 0)
        }
        animator.addCompletion { [weak self] _ in
            self?.transitionAnimator = nil
            self?.flushPendingRootsIfIdle()
        }
        transitionAnimator = animator
        animator.startAnimation()
    }

    // MARK: UIScrollViewDelegate

    func scrollViewWillBeginDragging(_ scrollView: UIScrollView) {
        // Immediately interrupt any in-flight tap transition so the finger takes over 1:1.
        if let animator = transitionAnimator {
            animator.stopAnimation(true)
            transitionAnimator = nil
        }
    }

    func scrollViewWillEndDragging(
        _ scrollView: UIScrollView,
        withVelocity velocity: CGPoint,
        targetContentOffset: UnsafeMutablePointer<CGPoint>
    ) {
        let width = scrollView.bounds.width
        guard width > 0 else { return }
        // Sync the tab pill the instant the finger lifts, so it glides in lockstep with the page settling.
        let targetTab: AppTab = targetContentOffset.pointee.x >= width * 0.5 ? .messaging : .life
        if displayed != targetTab {
            displayed = targetTab
            onSelect(targetTab)
        }
    }

    func scrollViewDidEndDecelerating(_ scrollView: UIScrollView) {
        syncFromOffset(scrollView)
        flushPendingRootsIfIdle()
    }

    func scrollViewDidEndScrollingAnimation(_ scrollView: UIScrollView) {
        syncFromOffset(scrollView)
        flushPendingRootsIfIdle()
    }

    func scrollViewDidEndDragging(_ scrollView: UIScrollView, willDecelerate decelerate: Bool) {
        if !decelerate {
            syncFromOffset(scrollView)
            flushPendingRootsIfIdle()
        }
    }

    private func syncFromOffset(_ scrollView: UIScrollView) {
        let width = scrollView.bounds.width
        guard width > 0 else { return }
        let settled: AppTab = scrollView.contentOffset.x >= width * 0.5 ? .messaging : .life
        if displayed != settled {
            displayed = settled
            onSelect(settled)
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

        // Outer-edge drag, open row swipe actions, or active text selection: claim so the pager pan fails, while
        // `cancelsTouchesInView = false` + simultaneous recognition let the inner control handle it.
        let width = scroll.bounds.width
        let atOuterEdge =
            (scroll.contentOffset.x <= 0 && dx > 0) || (width > 0 && scroll.contentOffset.x >= width && dx < 0)
        if yieldsToChild || atOuterEdge {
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
