import SwiftUI
import UIKit

/// Finds the scroll view it is drawn in: goes in the content's background. A fling keeps its speed when the offset is
/// set on that view itself; SwiftUI's own `scrollTo` ends it.
struct EnclosingScrollView: UIViewRepresentable {
    let found: @MainActor (UIScrollView?) -> Void

    func makeUIView(context: Context) -> Finder { Finder(found: found) }
    func updateUIView(_ view: Finder, context: Context) { view.found = found }

    final class Finder: UIView {
        var found: @MainActor (UIScrollView?) -> Void

        init(found: @escaping @MainActor (UIScrollView?) -> Void) {
            self.found = found
            super.init(frame: .zero)
            isUserInteractionEnabled = false
        }

        @available(*, unavailable) required init?(coder: NSCoder) { fatalError("made in code") }

        override func didMoveToWindow() {
            super.didMoveToWindow()
            guard window != nil else { return }
            found(sequence(first: superview, next: { $0?.superview }).lazy.compactMap { $0 as? UIScrollView }.first)
        }
    }
}
