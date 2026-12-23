import SwiftUI
import UIKit

/// Holds the thread where he reads while what stands above changes height (older turns drawn, a long answer that takes
/// its real height): the offset moves by as much in the same layout, so nothing on screen moves and a fling keeps its
/// speed.
@MainActor final class ThreadPlace {
    weak var scroll: UIScrollView?
    /// Each drawn turn's frame in the content, as last laid out. A tab or page over the thread leaves them: coming back
    /// lays nothing out anew.
    private var frames: [UUID: CGRect] = [:]
    /// Every line drawn, the requests' rows too.
    private var drawn: Set<UUID> = []
    /// The turn that stands still: the topmost on the screen, so what grows inside it opens downwards.
    private var held: UUID?
    private(set) var top: CGFloat = 0
    /// The question last kept in view: again once the keyboard rose for his own words.
    var question = CGRect.zero

    /// He is at `top` now, in the content's own space.
    func reads(at top: CGFloat) {
        self.top = top
        held = frames.filter { $0.value.maxY > top }.min { $0.value.minY < $1.value.minY }?.key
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

    func isDrawn(_ turn: UUID) -> Bool { drawn.contains(turn) }

    /// Only these lines are drawn now.
    func draws(_ lines: [UUID]) {
        drawn = Set(lines)
        frames = frames.filter { drawn.contains($0.key) }
    }
}
