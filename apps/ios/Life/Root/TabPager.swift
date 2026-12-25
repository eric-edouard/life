import LifeNavigation
import LifeUI
import SwiftUI
import UIKit.UIGestureRecognizerSubclass

/// Lightweight observable keyboard lift published by `TabPager` so ONLY the bottom composer bar translates via GPU
/// `.offset(y:)` at 120 FPS during interactive swipe-down — never mutating `additionalSafeAreaInsets` or triggering
/// `_UIHostingView.layoutSubviews()` / `AG::Graph` across `ThreadView`.
@Observable final class TabKeyboardLift {
    var height: CGFloat = 0
    var tabsRoom: CGFloat = 0
}

private struct KeyboardLiftPadding: ViewModifier {
    let hasBottomTabs: Bool
    let isActive: Bool
    @Environment(TabKeyboardLift.self) private var lift: TabKeyboardLift?

    func body(content: Content) -> some View {
        let base = hasBottomTabs ? (lift?.tabsRoom ?? 0) : 0
        let delta = isActive ? max(0, (lift?.height ?? 0) - base) : 0
        content.padding(.bottom, delta)
    }
}

extension View {
    /// Pads a sibling overlay composer bar above the keyboard inside `TabPager` so UIKit hit-testing stays 100%
    /// intact at every keyboard height while keeping the underlying `ThreadView` layout graph untouched at 120 FPS.
    func keyboardLiftPadding(hasBottomTabs: Bool = false, isActive: Bool = true) -> some View {
        modifier(KeyboardLiftPadding(hasBottomTabs: hasBottomTabs, isActive: isActive))
    }
}

private final class KeyboardTrackerView: UIView {
    var onLayout: (() -> Void)?

    override func layoutSubviews() {
        super.layoutSubviews()
        onLayout?()
    }
}

/// Life and Messaging genuinely side by side in a native UIKit paging `UIScrollView` (the owner, 25 Dec 2026):
/// both tabs stay permanently mounted as child `UIHostingController`s with native 1:1 paging, momentum, zero
/// mount hitch on drag start, instant tab-pill sync on swipe release, and an interruptible spring transition on
/// tab-bar tap — while preserving each tab's native `UIScrollEdgeEffect` (`.soft` top and bottom blur) and window
/// safe-area insets without an enclosing SwiftUI `ScrollView(.horizontal)` swallowing `.safeAreaBar` interactions.
struct TabPager<Life: View, Messaging: View>: View {
    let isSwipeEnabled: Bool
    let lifeHasBottomTabs: Bool
    let messagingHasBottomTabs: Bool
    @Binding var selection: AppTab
    @ViewBuilder let life: () -> Life
    @ViewBuilder let messaging: () -> Messaging
    @State private var keyboardLift = TabKeyboardLift()

    var body: some View {
        PagerController(
            isSwipeEnabled: isSwipeEnabled,
            lifeHasBottomTabs: lifeHasBottomTabs,
            messagingHasBottomTabs: messagingHasBottomTabs,
            keyboardLift: keyboardLift,
            selection: $selection,
            life: life().environment(keyboardLift),
            messaging: messaging().environment(keyboardLift)
        )
        // Edge-to-edge host; `PagerHostController` keeps both tab `UIHostingController`s full-screen and static
        // during keyboard show/hide/drag, publishing only `keyboardLift.height` for GPU-only composer offset.
        .ignoresSafeArea()
    }
}

/// Hosts `Life` and `Messaging` as two permanently mounted `UIHostingController` children inside a native UIKit
/// paging `UIScrollView`, keeping UIKit's native safe-area and `.safeAreaBar` scroll-edge blur intact on every tab.
private struct PagerController<Life: View, Messaging: View>: UIViewControllerRepresentable {
    let isSwipeEnabled: Bool
    let lifeHasBottomTabs: Bool
    let messagingHasBottomTabs: Bool
    let keyboardLift: TabKeyboardLift
    @Binding var selection: AppTab
    let life: Life
    let messaging: Messaging

    func makeUIViewController(context: Context) -> PagerHostController<Life, Messaging> {
        PagerHostController(
            initialTab: selection,
            isSwipeEnabled: isSwipeEnabled,
            lifeHasBottomTabs: lifeHasBottomTabs,
            messagingHasBottomTabs: messagingHasBottomTabs,
            keyboardLift: keyboardLift,
            life: life,
            messaging: messaging,
            onSelect: { selection = $0 }
        )
    }

    func updateUIViewController(_ host: PagerHostController<Life, Messaging>, context: Context) {
        host.onSelect = { selection = $0 }
        host.update(
            life: life,
            messaging: messaging,
            isSwipeEnabled: isSwipeEnabled,
            lifeHasBottomTabs: lifeHasBottomTabs,
            messagingHasBottomTabs: messagingHasBottomTabs,
            selection: selection
        )
    }
}

private final class PagerHostController<Life: View, Messaging: View>: UIViewController, UIScrollViewDelegate {
    let scrollView = UIScrollView()
    let lifeController: UIHostingController<Life>
    let messagingController: UIHostingController<Messaging>
    let keyboardLift: TabKeyboardLift
    var onSelect: (AppTab) -> Void

    private let keyboardTracker = KeyboardTrackerView()
    private var displayed: AppTab
    private var lifeHasBottomTabs: Bool
    private var messagingHasBottomTabs: Bool
    private var lastBoundsSize: CGSize = .zero
    private var transitionAnimator: UIViewPropertyAnimator?
    private var pendingRoots: (life: Life, messaging: Messaging)?

    private var isMoving: Bool {
        scrollView.isDragging || scrollView.isDecelerating || transitionAnimator != nil
    }

    init(
        initialTab: AppTab,
        isSwipeEnabled: Bool,
        lifeHasBottomTabs: Bool,
        messagingHasBottomTabs: Bool,
        keyboardLift: TabKeyboardLift,
        life: Life,
        messaging: Messaging,
        onSelect: @escaping (AppTab) -> Void
    ) {
        self.displayed = initialTab
        self.lifeHasBottomTabs = lifeHasBottomTabs
        self.messagingHasBottomTabs = messagingHasBottomTabs
        self.keyboardLift = keyboardLift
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

        // Visible-to-layout transparent tracker pinned to UIKit's native `keyboardLayoutGuide` so `onLayout` fires on
        // EVERY pixel of slow interactive swipe-down without resizing `scrollView` or either hosting VC.
        keyboardTracker.isUserInteractionEnabled = false
        keyboardTracker.isHidden = false
        keyboardTracker.backgroundColor = .clear
        keyboardTracker.translatesAutoresizingMaskIntoConstraints = false
        keyboardTracker.onLayout = { [weak self] in self?.applyKeyboardLift() }
        view.addSubview(keyboardTracker)
        view.keyboardLayoutGuide.usesBottomSafeArea = false
        NSLayoutConstraint.activate([
            keyboardTracker.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            keyboardTracker.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            keyboardTracker.topAnchor.constraint(equalTo: view.keyboardLayoutGuide.topAnchor),
            keyboardTracker.bottomAnchor.constraint(equalTo: view.bottomAnchor),
        ])

        let yield = EdgeYieldRecognizer(scrollView: scrollView)
        scrollView.addGestureRecognizer(yield)
        scrollView.panGestureRecognizer.require(toFail: yield)

        for child in [lifeController as UIViewController, messagingController as UIViewController] {
            addChild(child)
            child.view.backgroundColor = .clear
            scrollView.addSubview(child.view)
            child.didMove(toParent: self)
        }
        lifeController.safeAreaRegions = [.container]
        messagingController.safeAreaRegions = [.container]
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

        applyBottomSafeArea()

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

    /// Keeps `additionalSafeAreaInsets.bottom` static at `tabsRoom` (never mutated during keyboard drag so SwiftUI
    /// never runs `_UIHostingView.layoutSubviews()` across `ThreadView`), and updates only `keyboardLift.height` for
    /// GPU-only composer translation: animated on `Motion.keyboard` for tap-to-focus/dismiss, instant 1:1 on drag.
    private func applyBottomSafeArea() {
        let homeIndicator = view.safeAreaInsets.bottom
        let tabsRoom = max(
            0,
            Metrics.CompactTab.gap - Metrics.Spacing.s + Metrics.CompactTab.pillHeight + Metrics.CompactTab.edge
                - homeIndicator
        )
        if abs(keyboardLift.tabsRoom - tabsRoom) > 0.25 {
            keyboardLift.tabsRoom = tabsRoom
        }
        let lifeBottom: CGFloat = lifeHasBottomTabs ? tabsRoom : 0
        let messagingBottom: CGFloat = messagingHasBottomTabs ? tabsRoom : 0
        if abs(lifeController.additionalSafeAreaInsets.bottom - lifeBottom) > 0.25 {
            lifeController.additionalSafeAreaInsets.bottom = lifeBottom
        }
        if abs(messagingController.additionalSafeAreaInsets.bottom - messagingBottom) > 0.25 {
            messagingController.additionalSafeAreaInsets.bottom = messagingBottom
        }
        applyKeyboardLift()
    }

    private func applyKeyboardLift() {
        let homeIndicator = view.safeAreaInsets.bottom
        let keyboardOverlap = max(0, view.bounds.maxY - keyboardTracker.frame.minY)
        let keyboardAboveHome = max(0, keyboardOverlap - homeIndicator)
        guard abs(keyboardLift.height - keyboardAboveHome) > 0.25 else { return }
        if UIView.inheritedAnimationDuration > 0 {
            Motion.animate(Motion.keyboard) { keyboardLift.height = keyboardAboveHome }
        } else {
            keyboardLift.height = keyboardAboveHome
        }
    }

    func update(
        life: Life,
        messaging: Messaging,
        isSwipeEnabled: Bool,
        lifeHasBottomTabs: Bool,
        messagingHasBottomTabs: Bool,
        selection: AppTab
    ) {
        let tabsChanged =
            self.lifeHasBottomTabs != lifeHasBottomTabs || self.messagingHasBottomTabs != messagingHasBottomTabs
        self.lifeHasBottomTabs = lifeHasBottomTabs
        self.messagingHasBottomTabs = messagingHasBottomTabs
        if tabsChanged { applyBottomSafeArea() }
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
