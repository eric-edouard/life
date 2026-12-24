import LifeMessaging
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
    weak var scroll: UIScrollView?
    /// Each drawn message's frame in the content, as last laid out.
    var frames: [MessageRef: CGRect] = [:]

    /// Puts the foot right over the `field`'s room, at once. By the offset: `scrollTo` does nothing to a position already
    /// set to the bottom. Uses `ChatFootOffset` so a lagging UIKit keyboard inset never leaves excess bottom space.
    func moveToFoot(over field: CGFloat) {
        guard let scroll else { return }
        if let off = ChatFootOffset.delta(
            contentHeight: Double(scroll.contentSize.height),
            boundsHeight: Double(scroll.bounds.height),
            topInset: Double(scroll.adjustedContentInset.top),
            swiftUIBottomInset: Double(field),
            uiKitBottomInset: Double(scroll.adjustedContentInset.bottom),
            windowBottomSafeArea: Double(scroll.window?.safeAreaInsets.bottom ?? 0),
            contentOffsetY: Double(scroll.contentOffset.y)
        ) {
            scroll.contentOffset.y += CGFloat(off)
        }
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
