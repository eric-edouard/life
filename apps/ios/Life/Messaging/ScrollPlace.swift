import LifeWire
import SwiftUI
import UIKit

/// Holds a chat's place as older messages go in above what he reads: nothing on screen moves and a fling keeps its
/// speed. SwiftUI's own anchors and `scrollTo` do nothing to a list that changes under a fling, and a lazy stack only
/// guesses how tall its undrawn rows are, so the offset steps, before the frame is drawn, until the message he reads
/// stands where it stood.
@MainActor final class ScrollPlace {
    /// The coordinate space its frames are in, the chat's content.
    nonisolated static let content = "chatContent"
    fileprivate weak var scroll: UIScrollView?
    /// Each drawn message's frame in the content, as last laid out.
    var frames: [MessageRef: CGRect] = [:]

    /// Puts the foot right over the `field`'s room, at once. By the offset: `scrollTo` does nothing to a position already
    /// set to the bottom. From UIKit's offset: SwiftUI's leaves out the room it keeps over a chat shorter than the
    /// screen. Over SwiftUI's `field`: UIKit's inset is a beat late when the field grows. Only on a chat shorter than the
    /// screen does SwiftUI's leave out the strip under the field, so there the taller of both.
    func moveToFoot(over field: CGFloat) {
        guard let scroll else { return }
        let isShort = scroll.contentSize.height < scroll.bounds.height - scroll.adjustedContentInset.top
        let room = isShort ? max(field, scroll.adjustedContentInset.bottom) : field
        let off = scroll.contentSize.height - (scroll.contentOffset.y + scroll.bounds.height - room)
        if abs(off) >= 1 { scroll.contentOffset.y += off }
    }

    /// `change` puts older messages in above; `order`: every message held, asked again once it has.
    func keep(through change: () async -> Void, order: () -> [MessageRef]) async {
        let oldest = order().first
        await change()
        // Nothing came in above (a read that failed): the frames stay, for a message that doesn't move never says its own again.
        guard let scroll, order().first != oldest else { return }
        let top = scroll.contentOffset.y + scroll.adjustedContentInset.top
        guard let (held, frame) = frames.filter({ $0.value.maxY > top }).min(by: { $0.value.minY < $1.value.minY })
        else { return }
        let place = frame.minY - scroll.contentOffset.y
        let ranks = Dictionary(order().enumerated().map { ($1, $0) }) { first, _ in first }
        guard let rank = ranks[held] else { return }
        let height = scroll.contentSize.height
        frames = [:]
        scroll.window?.layoutIfNeeded()
        scroll.contentOffset.y += max(0, scroll.contentSize.height - height)
        for _ in 0..<12 {
            scroll.window?.layoutIfNeeded()
            if let now = frames[held] {
                let off = now.minY - place - scroll.contentOffset.y
                if abs(off) < 0.5 { return }
                scroll.contentOffset.y += off
                continue
            }
            guard let near = frames.keys.compactMap({ ranks[$0] }).max() else { return }
            scroll.contentOffset.y += (near < rank ? 1 : -1) * scroll.bounds.height * 0.8
            frames = [:]
        }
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
