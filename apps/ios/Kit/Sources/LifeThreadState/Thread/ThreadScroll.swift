import Foundation

/// One explicit scroll jump on the thread (to the bottom on arrival/button tap, scrolling to a newly sent owner turn
/// and holding against streaming auto-follow, holding position for inline question replies, or revealing a historical
/// entry). Each jump carries a unique `token` so repeat jumps to the same target still land.
public struct ThreadScroll: Equatable, Sendable {
    public enum Target: Equatable, Sendable {
        case bottom
        /// Life's first message came in on opening while at the bottom.
        case firstMessage
        /// Newly sent owner turn: animate the bubble in, scroll to bottom (where answer room places its end at P),
        /// and hold against auto-following growth.
        case sent(UUID)
        /// Hold the current viewport position on size changes without scrolling (e.g. answering an inline question).
        case hold
        case entry(UUID)
        /// The first of Life's words he hasn't read, at the top.
        case unread(UUID)
    }

    public struct Jump: Equatable, Sendable {
        public let token: UUID
        public let target: Target

        public init(token: UUID = UUID(), target: Target) {
            self.token = token
            self.target = target
        }
    }

    public private(set) var jump: Jump?
    /// How many jumps and drags of his began.
    public private(set) var moves = 0

    public init() {}

    public mutating func go(_ target: Target) {
        jump = Jump(target: target)
        moves += 1
    }

    public mutating func dragged() {
        jump = nil
        moves += 1
    }

    public mutating func clear(_ token: UUID) {
        if jump?.token == token { jump = nil }
    }
}

/// Pure height rule for answer room: `max(naturalHeight, sentBubbleEnd + viewportHeight - sentEndInset)`.
/// At the thread's bottom, a short last exchange always places the last owner bubble's bottom edge `sentEndInset`
/// below the visible top, so thinking and streaming always start at the same y regardless of bubble length.
public enum ThreadAnswerRoom {
    public static let sentEndInset: Double = 68

    public static func contentHeight(
        naturalHeight: Double,
        sentBubbleEnd: Double?,
        viewportHeight: Double,
        sentEndInset: Double = ThreadAnswerRoom.sentEndInset
    ) -> Double {
        guard let sentBubbleEnd, viewportHeight > 0 else { return naturalHeight }
        return max(naturalHeight, sentBubbleEnd + viewportHeight - sentEndInset)
    }
}

/// Pure visibility rule for an unread turn's answer start (`top` and `startY` in scroll content coordinates).
public enum ThreadUnreadPosition {
    public static func isAbove(startY: Double, top: Double, slack: Double) -> Bool {
        startY < top - slack
    }

    public static func isOnScreen(startY: Double, top: Double, viewportHeight: Double, slack: Double) -> Bool {
        viewportHeight > 0 && !isAbove(startY: startY, top: top, slack: slack) && startY < top + viewportHeight
    }
}

/// Pure overlap rule for floating bottom pills (scroll-to-bottom and agent-work): when an open inline card's answer
/// band intersects the bottom strip where those pills float, both fade out and stop taking taps.
public enum ThreadPillOverlap {
    /// Bottom strip of the visible thread viewport occupied by the floating pills above the composer.
    public static let stripHeight: Double = 112
    /// Trailing band of an open inline card where its answer buttons sit.
    public static let answerBandHeight: Double = 120

    public static func overlaps(
        bandMinY: Double,
        bandMaxY: Double,
        viewportTop: Double,
        viewportHeight: Double,
        stripHeight: Double = ThreadPillOverlap.stripHeight
    ) -> Bool {
        guard viewportHeight > 0, bandMaxY > bandMinY, stripHeight > 0 else { return false }
        let viewportBottom = viewportTop + viewportHeight
        let stripTop = max(viewportTop, viewportBottom - stripHeight)
        return bandMaxY > stripTop && bandMinY < viewportBottom
    }
}

/// Single-owner scroll state machine for `ThreadView` (`docs/design/thread-scroll-acceptance.md` #1–#9).
public struct ThreadScrollState: Equatable, Sendable {
    public enum Mode: Equatable, Sendable {
        case bottom
        case reading
    }

    public private(set) var mode: Mode
    public private(set) var isAtBottom: Bool
    public private(set) var hasUserScrolled: Bool

    public init(mode: Mode = .bottom, isAtBottom: Bool = true, hasUserScrolled: Bool = false) {
        self.mode = mode
        self.isAtBottom = isAtBottom
        self.hasUserScrolled = hasUserScrolled
    }

    /// True only in `.bottom` mode — `.reading` anchors to `.top` on size changes (streaming text, rich visuals,
    /// or keyboard focus while scrolled up) so the viewport never jumps.
    public var anchorsBottomOnSizeChanges: Bool { mode == .bottom }

    /// Geometry reports facts only. While `holdsAnswerRoom` is true (a short answer is still streaming inside the
    /// room), returning to the bottom stays in `.reading` so growth past the fold never auto-follows (#6).
    public mutating func applyGeometry(
        isAtBottom: Bool, isHisScroll: Bool = false, holdsAnswerRoom: Bool = false
    ) {
        self.isAtBottom = isAtBottom
        if isAtBottom, mode == .reading, hasUserScrolled, !holdsAnswerRoom {
            mode = .bottom
        } else if !isAtBottom, isHisScroll, mode == .bottom {
            mode = .reading
        }
    }

    /// User began dragging the scroll view.
    public mutating func beginUserDrag() {
        hasUserScrolled = true
        if mode == .bottom, !isAtBottom {
            mode = .reading
        }
    }

    /// Scroll settled (`phase == .idle`): reconciles drags away from bottom.
    public mutating func settleScrollIdle() {
        if hasUserScrolled, !isAtBottom, mode != .reading {
            mode = .reading
        }
    }

    /// Applies an explicit `ThreadScroll.Target` jump.
    public mutating func applyJump(_ target: ThreadScroll.Target, holdsAnswerRoom: Bool = false) {
        switch target {
        case .bottom, .firstMessage:
            mode = holdsAnswerRoom ? .reading : .bottom
        case .sent:
            mode = .reading
            hasUserScrolled = false
        case .hold, .entry, .unread:
            mode = .reading
        }
    }
}

/// Computes the exact `UIScrollView` bottom offset for `ThreadView`'s explicit scroll-to-bottom jump so repeated taps
/// and taps during deceleration land reliably without relying on SwiftUI's `ScrollPosition.scrollTo(edge: .bottom)`.
public enum ThreadScrollBottom {
    public static func offsetY(
        contentHeight: Double,
        boundsHeight: Double,
        topInset: Double,
        bottomInset: Double
    ) -> Double {
        max(-topInset, contentHeight - boundsHeight + bottomInset)
    }
}
