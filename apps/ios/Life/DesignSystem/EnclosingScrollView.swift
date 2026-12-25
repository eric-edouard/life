import SwiftUI
import UIKit

/// Finds the scroll view it is drawn in: goes in the content's background. A fling keeps its speed when the offset is
/// set on that view itself; SwiftUI's own `scrollTo` ends it.
/// When `dismissesKeyboardOnDrag` is true, attaches a T3-style downward-drag threshold (`24pt`) on the scroll view's
/// `panGestureRecognizer` so slight scroll nudges keep the keyboard open, scrolling up never dismisses it, and a
/// deliberate downward drag dismisses it in one smooth native curve.
struct EnclosingScrollView: UIViewRepresentable {
    var dismissesKeyboardOnDrag = false
    let found: @MainActor (UIScrollView?) -> Void

    func makeUIView(context: Context) -> Finder {
        Finder(dismissesKeyboardOnDrag: dismissesKeyboardOnDrag, found: found)
    }

    func updateUIView(_ view: Finder, context: Context) {
        view.found = found
        view.setDismissesKeyboardOnDrag(dismissesKeyboardOnDrag)
    }

    final class Finder: UIView {
        private static let keyboardDismissDragDistance: CGFloat = 24
        var found: @MainActor (UIScrollView?) -> Void
        private var dismissesKeyboardOnDrag: Bool
        private weak var observedScrollView: UIScrollView?
        private var hasDismissedOnDrag = false

        init(dismissesKeyboardOnDrag: Bool, found: @escaping @MainActor (UIScrollView?) -> Void) {
            self.dismissesKeyboardOnDrag = dismissesKeyboardOnDrag
            self.found = found
            super.init(frame: .zero)
            isUserInteractionEnabled = false
        }

        @available(*, unavailable) required init?(coder: NSCoder) { fatalError("made in code") }

        func setDismissesKeyboardOnDrag(_ enabled: Bool) {
            guard dismissesKeyboardOnDrag != enabled else { return }
            dismissesKeyboardOnDrag = enabled
            if enabled {
                if let scroll = observedScrollView { attachPan(to: scroll) }
            } else {
                detachPan()
            }
        }

        override func willMove(toWindow newWindow: UIWindow?) {
            if newWindow == nil { detachPan() }
            super.willMove(toWindow: newWindow)
        }

        override func didMoveToWindow() {
            super.didMoveToWindow()
            guard window != nil else { return }
            let scroll = sequence(first: superview, next: { $0?.superview }).lazy
                .compactMap { $0 as? UIScrollView }.first
            found(scroll)
            if dismissesKeyboardOnDrag, let scroll { attachPan(to: scroll) }
        }

        private func attachPan(to scroll: UIScrollView) {
            if observedScrollView === scroll { return }
            detachPan()
            observedScrollView = scroll
            scroll.panGestureRecognizer.addTarget(self, action: #selector(handlePan(_:)))
        }

        private func detachPan() {
            observedScrollView?.panGestureRecognizer.removeTarget(self, action: #selector(handlePan(_:)))
            observedScrollView = nil
            hasDismissedOnDrag = false
        }

        @objc private func handlePan(_ pan: UIPanGestureRecognizer) {
            switch pan.state {
            case .began:
                hasDismissedOnDrag = false
            case .changed:
                guard !hasDismissedOnDrag,
                    let scroll = observedScrollView,
                    pan.translation(in: scroll).y > Self.keyboardDismissDragDistance
                else { return }
                hasDismissedOnDrag = true
                scroll.window?.endEditing(true)
            default:
                hasDismissedOnDrag = false
            }
        }
    }
}
