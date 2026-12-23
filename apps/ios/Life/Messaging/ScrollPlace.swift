import SwiftUI
import UIKit

/// Holds a scroll view's place as content goes in above what he reads: the offset moves by exactly what was added, in the
/// same layout, so nothing on screen moves and a fling keeps its speed. SwiftUI's own anchors and `scrollTo` lose to a
/// fling's next frame.
@MainActor final class ScrollPlace {
    fileprivate weak var scroll: UIScrollView? {
        didSet {
            guard scroll !== oldValue else { return }
            watch = scroll?.observe(\.contentSize, options: [.old, .new]) { [weak self] _, change in
                MainActor.assumeIsolated {
                    guard let self, let old = change.oldValue?.height, let new = change.newValue?.height else { return }
                    self.grew(by: new - old)
                }
            }
        }
    }
    private var watch: NSKeyValueObservation?
    private var isHeld = false

    /// Content is about to go in above: called before it is laid out.
    func hold() { isHeld = true }

    private func grew(by added: CGFloat) {
        guard isHeld, added > 0, let scroll else { return }
        isHeld = false
        scroll.contentOffset.y += added
    }
}

/// Finds the scroll view it is drawn in, for a `ScrollPlace`: goes in the content's background.
struct ScrollPlaceReader: UIViewRepresentable {
    let place: ScrollPlace

    func makeUIView(context: Context) -> Finder { Finder(place: place) }
    func updateUIView(_ view: Finder, context: Context) { view.place = place }

    final class Finder: UIView {
        var place: ScrollPlace

        init(place: ScrollPlace) {
            self.place = place
            super.init(frame: .zero)
            isUserInteractionEnabled = false
        }

        @available(*, unavailable) required init?(coder: NSCoder) { fatalError("made in code") }

        override func didMoveToWindow() {
            super.didMoveToWindow()
            guard window != nil else { return }
            place.scroll =
                sequence(first: superview, next: { $0?.superview }).lazy.compactMap { $0 as? UIScrollView }.first
        }
    }
}
