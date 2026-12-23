import SwiftUI
import UIKit

/// Holds the thread where he reads while what stands above changes height (older turns drawn, a long answer that takes
/// its real height): the offset moves by as much in the same layout, so nothing on screen moves and a fling keeps its
/// speed.
@MainActor final class ThreadPlace {
    weak var scroll: UIScrollView?
    /// Each drawn turn's frame in the content, as last laid out.
    private var frames: [UUID: CGRect] = [:]
    /// The turn that stands still: the first that begins on the screen, else the one that fills it.
    private var held: UUID?

    /// He is at `top` now, in the content's own space.
    func reads(at top: CGFloat, height: CGFloat) {
        let onScreen = frames.filter { $0.value.maxY > top && $0.value.minY < top + height }
        // Half a point: a turn scrolled to the very top can be laid out a hair above it.
        let begins = onScreen.filter { $0.value.minY >= top - 0.5 }
        held = (begins.isEmpty ? onScreen : begins).min { $0.value.minY < $1.value.minY }?.key ?? held
    }

    /// `turn` was laid out at `frame`. `holds`: he reads up the thread; at its bottom the scroll view keeps the bottom.
    func laidOut(_ turn: UUID, at frame: CGRect, holds: Bool) {
        let before = frames.updateValue(frame, forKey: turn)
        guard holds, turn == held, let before, let scroll else { return }
        let moved = frame.minY - before.minY
        if abs(moved) > 0.5 { scroll.contentOffset.y += moved }
    }

    func leaves(_ turn: UUID) { frames[turn] = nil }
}
