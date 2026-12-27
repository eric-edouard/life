import Foundation

/// One explicit scroll jump on the thread (to the bottom on arrival/button tap, pinning a newly sent owner turn to the
/// top, or revealing a specific historical entry on a quote/notification tap). Each jump carries a unique `token` so
/// repeat jumps to the same target still land.
public struct ThreadScroll: Equatable, Sendable {
    public enum Target: Equatable, Sendable {
        case bottom
        /// Life's first message came in under a pinned turn, which keeps its room until this jump takes it.
        case firstMessage
        case pin(UUID)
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

/// Single-owner scroll state machine for `ThreadView` (`docs/design/thread-scroll-acceptance.md` #1–#9).
public struct ThreadScrollState: Equatable, Sendable {
    public enum Mode: Equatable, Sendable {
        case bottom
        case reading
        case pinned(UUID)
    }

    public private(set) var mode: Mode
    public private(set) var isAtBottom: Bool
    public private(set) var hasUserScrolled: Bool

    public init(mode: Mode = .bottom, isAtBottom: Bool = true, hasUserScrolled: Bool = false) {
        self.mode = mode
        self.isAtBottom = isAtBottom
        self.hasUserScrolled = hasUserScrolled
    }

    /// True only in `.bottom` mode — `.pinned` and `.reading` anchor to `.top` on size changes (keyboard open,
    /// streaming text, late-rendering rich visuals) so the viewport never jumps.
    public var anchorsBottomOnSizeChanges: Bool { mode == .bottom }

    /// The pinned turn of `timeline` (`pinnedTurnID(lastTurnID:jump:)`). A spoken wake at its end draws nothing, so it
    /// is no turn: his new words leave the pin (#6, #7).
    public func pinnedTurnID(in timeline: ThreadTimeline, jump: ThreadScroll.Target? = nil) -> UUID? {
        pinnedTurnID(lastTurnID: timeline.lastRead.map { timeline.lines[$0].turnID }, jump: jump)
    }

    /// The pinned turn ID while it is the last turn, or until `jump` to Life's first message under it begins.
    func pinnedTurnID(lastTurnID: UUID?, jump: ThreadScroll.Target? = nil) -> UUID? {
        guard case .pinned(let id) = mode, lastTurnID == id || jump == .firstMessage else { return nil }
        return id
    }

    /// Geometry reports facts only; it never breaks an active `.pinned(id)`. `isHisScroll`: his finger or its fling took
    /// him there, so he reads from the moment he leaves the bottom: still held to it, older turns drawn above a fling
    /// would throw him to their top.
    public mutating func applyGeometry(isAtBottom: Bool, isHisScroll: Bool = false) {
        self.isAtBottom = isAtBottom
        if isAtBottom, mode == .reading {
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

    /// Scroll settled (`phase == .idle`): reconciles drags away from bottom and releases `.pinned` once the user
    /// scrolled away, without collapsing trailing minHeight underneath an active finger.
    public mutating func settleScrollIdle() {
        if hasUserScrolled, !isAtBottom, mode != .reading {
            mode = .reading
        }
    }

    /// Applies an explicit `ThreadScroll.Target` jump.
    public mutating func applyJump(_ target: ThreadScroll.Target) {
        switch target {
        case .bottom, .firstMessage:
            mode = .bottom
        case .pin(let id):
            mode = .pinned(id)
            hasUserScrolled = false
        case .entry, .unread:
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
