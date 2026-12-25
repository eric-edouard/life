import LifeMessaging
import LifeWire
import SwiftUI
import UIKit

/// Holds a chat's place as older messages go in above what he reads, or when media, keyboard, or merged arrivals
/// change heights above a manual reading position: nothing on screen moves and a fling keeps its speed.
/// Non-rendered scroll tracking (`phase`, `hasScrolled`, `isNearTop`) lives here so scroll transitions never
/// re-evaluate `ChatPage.body`.
@MainActor final class ScrollPlace {
    /// The coordinate space its frames are in, the chat's content.
    nonisolated static let content = "chatContent"
    weak var scroll: UIScrollView?
    /// Backing UIView of `ChatPage`'s coordinate space, used lazily on long-press instead of per-frame geometry reads.
    weak var pageView: UIView?
    /// Each drawn message's frame in the content, as last laid out.
    var frames: [MessageRef: CGRect] = [:]
    /// Topmost visible message held while reading above the foot (media load, keyboard change, incoming messages).
    var readingAnchor: ChatScrollAnchor.Anchor?
    /// How the page moves now (non-observed: never drives view construction).
    var phase = ScrollPhase.idle
    /// He scrolled since the page opened: before that no earlier page is read.
    var hasScrolled = false
    /// Within a screen of the oldest message held: the page before it is due.
    var isNearTop = false
    /// Set right after `readEarlier()` prepends messages, cleared as soon as the anchor lays out at its new Y.
    /// Blocks cascading earlier-page fetches until `contentOffset.y` has actually shifted down.
    private var pendingPrepend: (id: MessageRef, previousMinY: CGFloat)?

    var isWaitingForPrependLayout: Bool { pendingPrepend != nil }

    /// O(1) visibility check (>= 50% of the message's height inside the visible viewport) using cached layout frames.
    func isVisible(_ id: MessageRef) -> Bool {
        guard let scroll, let frame = frames[id], frame.height > 0 else { return false }
        let top = scroll.contentOffset.y + scroll.adjustedContentInset.top
        let bottom = scroll.contentOffset.y + scroll.bounds.height - scroll.adjustedContentInset.bottom
        let overlap = min(frame.maxY, bottom) - max(frame.minY, top)
        return overlap >= frame.height * 0.5
    }

    private var visibleTop: Double? {
        guard let scroll else { return nil }
        return Double(scroll.contentOffset.y + scroll.adjustedContentInset.top)
    }

    /// Captures the topmost visible message among `validIDs` for manual reading preservation.
    func captureAnchor(validIDs: Set<MessageRef>) {
        guard let top = visibleTop else { return }
        var items: [(id: MessageRef, minY: Double, maxY: Double)] = []
        items.reserveCapacity(frames.count)
        for (id, rect) in frames where validIDs.contains(id) {
            items.append((id, Double(rect.minY), Double(rect.maxY)))
        }
        readingAnchor = ChatScrollAnchor.capture(frames: items, visibleTop: top)
    }

    /// Clears held anchors when returning to the bottom or replacing the list.
    func clearAnchors() {
        readingAnchor = nil
        pendingPrepend = nil
    }

    /// Called when a message row lays out in `ScrollPlace.content`. Compensates prepends immediately (even while
    /// decelerating so a fling keeps its velocity and never teleports into newly loaded history), and preserves the
    /// idle reading anchor across keyboard/media/arrival shifts.
    func laidOut(_ id: MessageRef, at frame: CGRect, holds: Bool, validIDs: Set<MessageRef>) {
        frames[id] = frame
        if let pending = pendingPrepend, pending.id == id {
            pendingPrepend = nil
            if holds, let scroll {
                let moved = frame.minY - pending.previousMinY
                if abs(moved) > 0.5 {
                    let highest = min(scroll.contentOffset.y, -scroll.adjustedContentInset.top)
                    scroll.contentOffset.y = max(highest, scroll.contentOffset.y + moved)
                }
                if phase == .idle {
                    captureAnchor(validIDs: validIDs)
                }
            }
            return
        }
        if holds, phase == .idle, readingAnchor?.id == id {
            restoreAnchorIfNeeded(validIDs: validIDs)
        }
    }

    /// Compensates `contentOffset.y` so the anchored message stays at the same Y in the viewport after layout changes.
    func restoreAnchorIfNeeded(validIDs: Set<MessageRef>) {
        guard pendingPrepend == nil, let scroll, let top = visibleTop else { return }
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
        guard pendingPrepend == nil else { return }
        let before = order()
        await change()
        guard scroll != nil, order().first != before.first else { return }
        // The finger or a fling can move while history loads. Capture the topmost pre-insertion message at commit time;
        // `laidOut` shifts `contentOffset.y` by its exact Y delta in the same SwiftUI layout commit.
        captureAnchor(validIDs: Set(before))
        guard let anchor = readingAnchor, let beforeRect = frames[anchor.id] else { return }
        pendingPrepend = (anchor.id, beforeRect.minY)
    }
}

/// Captures a `UIView` reference once on mount without triggering any SwiftUI updates during scroll.
struct UIViewRefAnchor: UIViewRepresentable {
    let capture: @MainActor (UIView?) -> Void

    func makeUIView(context: Context) -> AnchorView { AnchorView(capture: capture) }
    func updateUIView(_ view: AnchorView, context: Context) { view.capture = capture }

    final class AnchorView: UIView {
        var capture: @MainActor (UIView?) -> Void

        init(capture: @escaping @MainActor (UIView?) -> Void) {
            self.capture = capture
            super.init(frame: .zero)
            isUserInteractionEnabled = false
        }

        @available(*, unavailable) required init?(coder: NSCoder) { fatalError("made in code") }

        override func didMoveToWindow() {
            super.didMoveToWindow()
            capture(window == nil ? nil : self)
        }
    }
}
