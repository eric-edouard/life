import LifeNavigation
import LifeUI
import SwiftUI
import UIKit

/// Life and Messaging side by side under the finger (the owner, 25 Dec 2026): a swipe left on Life brings his chats in, a
/// swipe right on them brings Life back, and letting go early returns to the tab he was on. Only at a tab's root; a page's
/// own swipe closes it.
///
/// The system's tab view shows one tab at a time, so the tab he leaves travels as a picture of itself while the other,
/// already chosen, slides in live beside it.
struct TabSwipe: UIGestureRecognizerRepresentable {
    let isOn: Bool
    let selected: AppTab
    /// Chooses a tab at once, with no motion of its own.
    let select: (AppTab) -> Void

    func makeCoordinator(converter _: CoordinateSpaceConverter) -> Coordinator { Coordinator(swipe: self) }

    func makeUIGestureRecognizer(context: Context) -> UIPanGestureRecognizer {
        let pan = UIPanGestureRecognizer()
        pan.maximumNumberOfTouches = 1
        pan.delegate = context.coordinator
        return pan
    }

    func updateUIGestureRecognizer(_ pan: UIPanGestureRecognizer, context: Context) {
        context.coordinator.swipe = self
    }

    func handleUIGestureRecognizerAction(_ pan: UIPanGestureRecognizer, context: Context) {
        let moved = pan.translation(in: nil).x
        switch pan.state {
        case .began: context.coordinator.begin()
        case .changed: context.coordinator.move(to: moved)
        case .ended: context.coordinator.letGo(at: moved, speed: pan.velocity(in: nil).x)
        case .cancelled, .failed: context.coordinator.letGo(at: 0, speed: 0)
        default: break
        }
    }

    final class Coordinator: NSObject, UIGestureRecognizerDelegate {
        var swipe: TabSwipe
        /// The tabs as they stand under the finger, from the swipe's start until they rest.
        private var travel: Travel?
        private var isSettling = false
        private var tabs: UITabBarController?

        init(swipe: TabSwipe) { self.swipe = swipe }

        func begin() {
            let from = swipe.selected
            guard let tabs, let page = tabs.selectedViewController?.view, let stage = page.superview,
                let picture = page.snapshotView(afterScreenUpdates: false)
            else { return }
            picture.frame = page.convert(page.bounds, to: tabs.view)
            picture.isUserInteractionEnabled = false
            // Over the pages, under the system's own bar where it shows.
            if stage.superview === tabs.view {
                tabs.view.insertSubview(picture, aboveSubview: stage)
            } else {
                tabs.view.addSubview(picture)
            }
            travel = Travel(from: from, stage: stage, picture: picture, width: page.bounds.width)
            travel?.place(at: 0)
            swipe.select(from.other)
        }

        func move(to moved: CGFloat) { travel?.place(at: moved) }

        func letGo(at moved: CGFloat, speed: CGFloat) {
            guard let travel, !isSettling else { return }
            self.travel = nil
            isSettling = true
            let isKept = travel.isKept(at: moved, speed: speed)
            let select = swipe.select
            travel.finish(isKept: isKept, speed: speed) {
                if !isKept { select(travel.from) }
            } onCleanedUp: { [weak self] in
                self?.isSettling = false
            }
        }

        func gestureRecognizerShouldBegin(_ recognizer: UIGestureRecognizer) -> Bool {
            guard swipe.isOn, travel == nil, !isSettling, let pan = recognizer as? UIPanGestureRecognizer,
                let view = pan.view
            else { return false }
            let speed = pan.velocity(in: nil)
            guard abs(speed.x) > 1.5 * abs(speed.y), swipe.selected.isBeside(speed.x) else { return false }
            let start = pan.location(in: view), moved = pan.translation(in: view)
            let touched = view.hitTest(CGPoint(x: start.x - moved.x, y: start.y - moved.y), with: nil)
            tabs = nil
            for responder in sequence(first: touched as UIResponder?, next: { $0?.next }) {
                if let page = responder as? UITabBarController {
                    tabs = page
                    break
                }
                if (responder as? UIView)?.takesSwipe(speed.x) == true { return false }
            }
            return tabs != nil
        }

        /// A page's scroll waits for this swipe to fail, so a sideways one never also scrolls.
        /// Never delay `UITextView` (composer) pan or text-selection handle gestures.
        func gestureRecognizer(
            _: UIGestureRecognizer, shouldBeRequiredToFailBy other: UIGestureRecognizer
        ) -> Bool {
            other is UIPanGestureRecognizer && other.view is UIScrollView && !(other.view is UITextView)
        }
    }

    @MainActor private final class Travel {
        let from: AppTab
        private let stage: UIView
        private let picture: UIView
        private let width: CGFloat
        /// The way the finger goes: -1 to the tab on the right, 1 to the one on the left.
        private var way: CGFloat { from == .life ? -1 : 1 }

        init(from: AppTab, stage: UIView, picture: UIView, width: CGFloat) {
            self.from = from
            self.stage = stage
            self.picture = picture
            self.width = width
        }

        /// Never past either tab.
        private func held(_ moved: CGFloat) -> CGFloat { way * min(max(way * moved, 0), width) }

        func place(at moved: CGFloat) {
            let moved = held(moved)
            picture.transform = CGAffineTransform(translationX: moved, y: 0)
            // The layers' own: the page's frame and safe areas never change under it.
            stage.layer.sublayerTransform = CATransform3DMakeTranslation(moved - way * width, 0, 0)
        }

        func isKept(at moved: CGFloat, speed: CGFloat) -> Bool {
            let far = way * moved, fast = way * speed
            return fast > 300 || (far > width / 3 && fast > -300)
        }

        func finish(
            isKept: Bool, speed: CGFloat, atRest: @escaping () -> Void, onCleanedUp: @escaping () -> Void
        ) {
            let end = isKept ? way * width : 0
            let left = abs(end - picture.transform.tx)
            let duration: TimeInterval = UIAccessibility.isReduceMotionEnabled ? 0 : 0.35
            UIView.animate(
                springDuration: duration, bounce: 0, initialSpringVelocity: left > 0 ? abs(speed) / left : 0,
                options: [.allowUserInteraction]
            ) {
                self.place(at: end)
            } completion: { _ in
                atRest()
                // A tab chosen back is on the screen one pass later: its picture covers it until then.
                DispatchQueue.main.async {
                    self.stage.layer.sublayerTransform = CATransform3DIdentity
                    self.picture.removeFromSuperview()
                    onCleanedUp()
                }
            }
        }
    }
}

extension AppTab {
    fileprivate var other: AppTab { self == .life ? .messaging : .life }

    /// Whether a finger going at `speed` across goes to the other tab: Messaging is on Life's right.
    fileprivate func isBeside(_ speed: CGFloat) -> Bool { self == .life ? speed < 0 : speed > 0 }
}

extension UIView {
    /// Whether a sideways swipe on it is its own: what still scrolls that way, a row held open, an editable composer,
    /// or words being selected.
    fileprivate func takesSwipe(_ speed: CGFloat) -> Bool {
        if let words = self as? UITextView, words.isEditable || words.selectedRange.length > 0 { return true }
        if let list = self as? UICollectionView,
            list.visibleCells.contains(where: { $0.configurationState.isSwiped })
        {
            return true
        }
        guard let scroll = self as? UIScrollView, scroll.isScrollEnabled else { return false }
        let inset = scroll.adjustedContentInset
        let first = -inset.left, last = scroll.contentSize.width + inset.right - scroll.bounds.width
        guard last - first > 1 else { return false }
        return speed < 0 ? scroll.contentOffset.x < last - 1 : scroll.contentOffset.x > first + 1
    }
}
