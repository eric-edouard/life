import LifeThreadState
import LifeUI
import SwiftUI
import UIKit

/// Holds the thread where he reads while what stands above changes height (older turns drawn, a long answer that takes
/// its real height): the offset moves by as much in the same layout, so nothing on screen moves and a fling keeps its
/// speed. Non-rendered scroll tracking (`screensAbove`, `phase`, `isPlacedByHim`) also lives here so scroll events
/// never invalidate `ThreadView.body`.
@MainActor final class ThreadPlace {
    weak var scroll: UIScrollView?
    /// Each drawn turn's frame in the content, as last laid out. A tab or page over the thread leaves them: coming back
    /// lays nothing out anew.
    private var frames: [UUID: CGRect] = [:]
    /// Where each drawn line stands in the content, the requests' rows too.
    private var rows: [UUID: CGRect] = [:]
    /// Where Life's answer starts inside an unread turn holding his bubble (so a tall bubble above the viewport never
    /// falsely counts its visible answer as unread above).
    private var answerStarts: [UUID: CGFloat] = [:]
    /// Open inline request cards currently drawn in the thread (whose answers must never be covered by floating pills).
    private var openInlineCards: Set<UUID> = []
    /// Every line drawn, the requests' rows too.
    private var drawn: Set<UUID> = []
    /// The turn that stands still: the topmost on the screen, so what grows inside it opens downwards.
    private var held: UUID?
    private(set) var top: CGFloat = 0
    /// Whole screens of turns drawn above the ones he sees.
    var screensAbove = 0
    /// Live visible height of the scroll viewport, kept non-observed so keyboard/composer motion never rebuilds
    /// `ThreadView.body` when no turn is pinned.
    var viewportHeight: CGFloat = 0
    var phase = ScrollPhase.idle
    /// His finger moved the thread since the last jump: after one, `isPositionedByUser` stays false under his flings.
    var isPlacedByHim = false
    /// The question last kept in view: again once the keyboard rose for his own words.
    var question = CGRect.zero

    /// He is at `top` now, in the content's own space.
    func reads(at top: CGFloat) {
        guard abs(top - self.top) >= 1 || held == nil else { return }
        self.top = top
        var bestID: UUID?
        var bestMinY = CGFloat.greatestFiniteMagnitude
        for (id, rect) in frames where rect.maxY > top && rect.minY < bestMinY {
            bestID = id
            bestMinY = rect.minY
        }
        held = bestID
    }

    /// `turn` was laid out at `frame`. `holds`: he reads up the thread; at its bottom the scroll view keeps the bottom,
    /// and a jump finds its own way.
    func laidOut(_ turn: UUID, at frame: CGRect, holds: Bool) {
        let before = frames.updateValue(frame, forKey: turn)
        guard holds, turn == held, let before, let scroll else { return }
        let moved = frame.minY - before.minY
        guard abs(moved) > 0.5 else { return }
        // Never past the top, unless his finger pulled it there.
        let highest = min(scroll.contentOffset.y, -scroll.adjustedContentInset.top)
        scroll.contentOffset.y = max(highest, scroll.contentOffset.y + moved)
    }

    func placed(_ line: UUID, at frame: CGRect) { rows[line] = frame }

    func setOpenInlineCards(_ ids: Set<UUID>) { openInlineCards = ids }

    /// True while any open inline card's answer band sits in the floating pills' bottom strip.
    func hasOpenCardAnswersInBottomStrip(top: CGFloat? = nil, viewportHeight: CGFloat? = nil) -> Bool {
        let viewportTop = Double(top ?? self.top)
        let height = Double(viewportHeight ?? self.viewportHeight)
        return openInlineCards.contains { id in
            guard let frame = rows[id], frame.height > 0 else { return false }
            let bandMinY = max(frame.minY, frame.maxY - CGFloat(ThreadPillOverlap.answerBandHeight))
            return ThreadPillOverlap.overlaps(
                bandMinY: Double(bandMinY),
                bandMaxY: Double(frame.maxY),
                viewportTop: viewportTop,
                viewportHeight: height
            )
        }
    }

    func answerStartsAt(_ line: UUID, y: CGFloat) { answerStarts[line] = y }

    private func unreadStartY(of line: UUID) -> CGFloat? { answerStarts[line] ?? rows[line]?.minY }

    /// Whether `line`'s unread start is above what he sees; nil until it is laid out.
    func isAbove(_ line: UUID) -> Bool? {
        unreadStartY(of: line).map {
            ThreadUnreadPosition.isAbove(startY: Double($0), top: Double(top), slack: Double(Metrics.tapTarget))
        }
    }

    /// Whether he sees where `line`'s unread content starts.
    func isOnScreen(_ line: UUID) -> Bool {
        guard let start = unreadStartY(of: line) else { return false }
        return ThreadUnreadPosition.isOnScreen(
            startY: Double(start), top: Double(top), viewportHeight: Double(viewportHeight),
            slack: Double(Metrics.tapTarget))
    }

    /// The lines any part of which he sees, top to bottom.
    var inView: [UUID] {
        rows.filter { $0.value.height > 0 && $0.value.maxY > top && $0.value.minY < top + viewportHeight }
            .sorted { $0.value.minY < $1.value.minY }.map(\.key)
    }

    func isDrawn(_ turn: UUID) -> Bool { drawn.contains(turn) }

    /// Only these lines are drawn now.
    func draws(_ lines: [UUID]) {
        drawn = Set(lines)
        frames = frames.filter { drawn.contains($0.key) }
        rows = rows.filter { drawn.contains($0.key) }
        answerStarts = answerStarts.filter { drawn.contains($0.key) }
        openInlineCards = openInlineCards.intersection(drawn)
    }

    /// Scrolls directly to the real bottom of the underlying `UIScrollView`, cancelling any active deceleration and
    /// bypassing SwiftUI `ScrollPosition` no-ops when `.bottom` is already stored.
    @discardableResult
    func scrollToBottom(animated: Bool) -> Bool {
        guard let scroll else { return false }
        let targetY = CGFloat(
            ThreadScrollBottom.offsetY(
                contentHeight: Double(scroll.contentSize.height),
                boundsHeight: Double(scroll.bounds.height),
                topInset: Double(scroll.adjustedContentInset.top),
                bottomInset: Double(scroll.adjustedContentInset.bottom)
            )
        )
        if scroll.isDecelerating {
            scroll.setContentOffset(scroll.contentOffset, animated: false)
        }
        if abs(scroll.contentOffset.y - targetY) > 0.5 {
            scroll.setContentOffset(CGPoint(x: scroll.contentOffset.x, y: targetY), animated: animated)
        }
        return true
    }
}
