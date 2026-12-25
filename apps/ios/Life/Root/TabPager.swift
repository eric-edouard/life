import LifeNavigation
import LifeUI
import SwiftUI
import UIKit.UIGestureRecognizerSubclass

/// Life and Messaging genuinely side by side in a native horizontal paging scroll (the owner, 25 Dec 2026):
/// both tabs stay live next to each other, tracking the finger 1:1 with native momentum and mid-flight
/// interruptibility. Scrolling turns off whenever a page is pushed or the keyboard is up so each page's
/// own swipe-back and controls stay untouched.
struct TabPager<Life: View, Messaging: View>: View {
    let isSwipeEnabled: Bool
    @Binding var selection: AppTab
    @ViewBuilder let life: () -> Life
    @ViewBuilder let messaging: () -> Messaging

    @Environment(OutsideThreadDoor.self) private var door
    @State private var scrolledTab: AppTab?

    /// The window's own, which the keyboard never swells.
    private static var homeIndicator: CGFloat {
        UIApplication.shared.connectedScenes.compactMap { ($0 as? UIWindowScene)?.keyWindow }.first?.safeAreaInsets
            .bottom ?? 0
    }

    init(
        isSwipeEnabled: Bool,
        selection: Binding<AppTab>,
        @ViewBuilder life: @escaping () -> Life,
        @ViewBuilder messaging: @escaping () -> Messaging
    ) {
        self.isSwipeEnabled = isSwipeEnabled
        self._selection = selection
        self.life = life
        self.messaging = messaging
        self._scrolledTab = State(initialValue: selection.wrappedValue)
    }

    var body: some View {
        GeometryReader { room in
            ScrollView(.horizontal) {
                HStack(spacing: Metrics.Spacing.zero) {
                    life()
                        .safeAreaPadding(.top, room.safeAreaInsets.top)
                        .containerRelativeFrame(.horizontal)
                        .id(AppTab.life)
                    messaging()
                        .safeAreaPadding(.top, room.safeAreaInsets.top)
                        .containerRelativeFrame(.horizontal)
                        .id(AppTab.messaging)
                }
                .scrollTargetLayout()
                .background(PagerScrollBridge())
            }
            .scrollTargetBehavior(.paging)
            .scrollIndicators(.hidden)
            .scrollDisabled(!isSwipeEnabled)
            .scrollPosition(id: $scrolledTab)
            // To the screen's top, with the same room left to the tabs: on the Duo unfolded and upright the system draws the
            // bar's buttons above the safe area, and no touch reaches them outside the scroll view.
            .ignoresSafeArea(.container, edges: .top)
        }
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
        .onChange(of: scrolledTab) { _, tab in
            guard let tab, tab != selection else { return }
            selection = tab
        }
        .onChange(of: selection) { _, tab in
            guard scrolledTab != tab else { return }
            Motion.animate(Motion.turn) {
                scrolledTab = tab
            }
        }
    }
}

/// Tunes the enclosing horizontal paging `UIScrollView` so it never bounces past either tab's outer edge,
/// never delays touches to controls inside either tab, and yields to `List` row swipe actions (both opening
/// trailing actions and swiping an open row shut) without stealing them.
private struct PagerScrollBridge: UIViewRepresentable {
    final class ProbeView: UIView {
        private weak var wiredScroll: UIScrollView?

        override func didMoveToWindow() {
            super.didMoveToWindow()
            tuneEnclosingPager()
        }

        func tuneEnclosingPager() {
            var current = superview
            while let parent = current {
                if let scroll = parent as? UIScrollView {
                    scroll.bounces = false
                    scroll.alwaysBounceHorizontal = false
                    scroll.delaysContentTouches = false
                    if wiredScroll !== scroll {
                        wiredScroll = scroll
                        let yield = EdgeYieldRecognizer(scrollView: scroll)
                        scroll.addGestureRecognizer(yield)
                        scroll.panGestureRecognizer.require(toFail: yield)
                    }
                    return
                }
                current = parent.superview
            }
        }
    }

    func makeUIView(context _: Context) -> ProbeView {
        let view = ProbeView()
        view.isHidden = true
        view.isUserInteractionEnabled = false
        return view
    }

    func updateUIView(_ view: ProbeView, context _: Context) {
        view.tuneEnclosingPager()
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

        // Outer edge: dragging right on Life (leftmost) or left on Messaging (rightmost) cannot page,
        // so claim to keep the pager out of the way of chat-row trailing swipe actions.
        let maxOffset = max(0, scroll.contentSize.width - scroll.bounds.width)
        let atLeftEdge = scroll.contentOffset.x <= 1
        let atRightEdge = scroll.contentOffset.x >= maxOffset - 1
        if (atLeftEdge && dx > 0) || (atRightEdge && dx < 0) {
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
