import LifeMessaging
import LifeWire
import SwiftUI
import UIKit

/// Holds a chat's place as older messages go in above what he reads, or when media, keyboard, or merged arrivals
/// change heights above a manual reading position: nothing on screen moves and a fling keeps its speed.
@MainActor final class ScrollPlace {
    /// The coordinate space its frames are in, the chat's content.
    nonisolated static let content = "chatContent"
    weak var scroll: UIScrollView?
    /// Each drawn message's frame in the content, as last laid out.
    var frames: [MessageRef: CGRect] = [:]
    /// Topmost visible message held while reading above the foot (media load, keyboard change, incoming messages).
    var readingAnchor: ChatScrollAnchor.Anchor?
    private var visibleTop: Double? {
        guard let scroll else { return nil }
        return Double(scroll.contentOffset.y + scroll.adjustedContentInset.top)
    }

    /// Captures the topmost visible message among `validIDs` for manual reading preservation.
    func captureAnchor(validIDs: Set<MessageRef>) {
        guard let top = visibleTop else { return }
        let items = frames.compactMap { id, rect -> (id: MessageRef, minY: Double, maxY: Double)? in
            guard validIDs.contains(id) else { return nil }
            return (id, Double(rect.minY), Double(rect.maxY))
        }
        readingAnchor = ChatScrollAnchor.capture(frames: items, visibleTop: top)
    }

    /// Clears held anchors when returning to the bottom or replacing the list.
    func clearAnchors() {
        readingAnchor = nil
    }

    /// Compensates `contentOffset.y` so the anchored message stays at the same Y in the viewport after layout changes.
    func restoreAnchorIfNeeded(validIDs: Set<MessageRef>) {
        guard let scroll, let top = visibleTop else { return }
        guard let anchor = readingAnchor else { return }
        guard validIDs.contains(anchor.id) else {
            captureAnchor(validIDs: validIDs)
            return
        }
        guard let rect = frames[anchor.id],
            let delta = ChatScrollAnchor.compensationDelta(
                anchor: anchor, currentMinY: Double(rect.minY), visibleTop: top)
        else { return }
        scroll.contentOffset.y += CGFloat(delta)
    }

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
        let before = order()
        await change()
        guard let scroll, order().first != before.first else { return }
        // The finger or a fling can move while history loads. Use the viewport at commit time.
        captureAnchor(validIDs: Set(before))
        guard let anchor = readingAnchor else { return }
        // Never undo the estimated height adjustment with the pre-insertion frame.
        frames[anchor.id] = nil
        let height = scroll.contentSize.height
        scroll.window?.layoutIfNeeded()
        if frames[anchor.id] == nil {
            scroll.contentOffset.y += max(0, scroll.contentSize.height - height)
        }
    }
}
