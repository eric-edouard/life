import Foundation

/// Waiting outgoing-draft reveal and `NewMessagesPill(.draft)` decision for `PageShell`
/// (single-column and iPhone Duo split actions pane).
public struct PageDraftReveal: Equatable, Sendable {
    public struct Geometry: Equatable, Sendable {
        public let offsetY: Double
        public let contentHeight: Double
        public let containerHeight: Double
        public let draftMinY: Double
        public let draftMaxY: Double

        public init(
            offsetY: Double,
            contentHeight: Double,
            containerHeight: Double,
            draftMinY: Double,
            draftMaxY: Double
        ) {
            self.offsetY = offsetY
            self.contentHeight = contentHeight
            self.containerHeight = containerHeight
            self.draftMinY = draftMinY
            self.draftMaxY = draftMaxY
        }
    }

    /// True until the owner scrolls manually (or taps the jump pill).
    public private(set) var isPending: Bool
    /// True while our own programmatic reveal/jump scroll is animating (suppresses pill flash).
    public private(set) var isAnimatingReveal = false
    /// The last programmatic target offset we scrolled to (avoids re-firing identical jumps mid-flight).
    private var lastTargetY: Double?

    public init(revealsDraft: Bool) {
        self.isPending = revealsDraft
    }

    /// True only for an open, unqueued, unsent, undiscarded outgoing send draft that is not currently
    /// being answered or edited.
    public static func isWaitingOutgoingDraft(
        hasDraft: Bool,
        hasOutgoingOption: Bool,
        isAnswerable: Bool,
        isClosed: Bool,
        isSent: Bool,
        isQueued: Bool,
        isDiscarded: Bool,
        isAnswering: Bool,
        isEditing: Bool
    ) -> Bool {
        hasDraft && hasOutgoingOption && isAnswerable && !isClosed && !isSent && !isQueued && !isDiscarded
            && !isAnswering && !isEditing
    }

    /// Computes the scroll `y` offset that brings the waiting draft cleanly into view without jumping to
    /// unrelated bottom content below it. Returns `nil` when geometry is not ready.
    public static func targetOffset(
        for geometry: Geometry,
        topMargin: Double = 16,
        bottomMargin: Double = 16
    ) -> Double? {
        guard geometry.containerHeight > 0, geometry.contentHeight > 0,
            geometry.draftMaxY > geometry.draftMinY
        else { return nil }
        let maxOffset = max(0, geometry.contentHeight - geometry.containerHeight)
        // Normal draft: seat its bottom + margin inside the viewport, keeping context above it visible.
        // Multi-screen draft: align its top + margin so the owner starts at the beginning of the draft.
        let rawTarget = min(
            geometry.draftMaxY + bottomMargin - geometry.containerHeight,
            max(0, geometry.draftMinY - topMargin)
        )
        return min(maxOffset, max(0, rawTarget))
    }

    /// The owner manually scrolled: cancel auto-reveal permanently so manual reading position always wins.
    public mutating func noteUserScroll() {
        isPending = false
        isAnimatingReveal = false
        lastTargetY = nil
    }

    /// The owner tapped the `Draft ready` pill: animate to the draft without re-enabling automatic future jumps.
    public mutating func notePillJump(targetY: Double) {
        isPending = false
        isAnimatingReveal = true
        lastTargetY = targetY
    }

    /// Programmatic scroll finished or scroll phase returned to idle.
    public mutating func noteScrollIdle() {
        isAnimatingReveal = false
        lastTargetY = nil
    }

    /// Returns the target `y` offset to reveal the waiting draft on arrival or late layout, or `nil` when no
    /// scroll should happen (short page already showing draft, manual scroll happened, rotation restoring, etc.).
    public mutating func revealTarget(
        hasWaitingDraft: Bool,
        isTopLayer: Bool,
        isRestoringRotation: Bool,
        isUserScrolling: Bool,
        geometry: Geometry?,
        topMargin: Double = 16,
        bottomMargin: Double = 16,
        tolerance: Double = 12
    ) -> Double? {
        if isUserScrolling {
            noteUserScroll()
            return nil
        }
        guard isPending, hasWaitingDraft, isTopLayer, !isRestoringRotation, let geometry,
            let target = Self.targetOffset(for: geometry, topMargin: topMargin, bottomMargin: bottomMargin)
        else { return nil }
        // Already showing the draft (within tolerance): clear any in-flight animation flag while keeping
        // `isPending = true` so late content growth above the draft before any manual scroll still reveals it.
        guard target - geometry.offsetY > tolerance else {
            isAnimatingReveal = false
            lastTargetY = nil
            return nil
        }
        if let lastTargetY, isAnimatingReveal, abs(lastTargetY - target) <= tolerance {
            return nil
        }
        isAnimatingReveal = true
        lastTargetY = target
        return target
    }

    /// Returns `true` when `NewMessagesPill(.draft)` should float at the bottom of the active scroll pane
    /// so the owner can jump directly to the waiting outgoing draft.
    public static func showsDraftPill(
        hasWaitingDraft: Bool,
        isRestoringRotation: Bool,
        isAnimatingReveal: Bool,
        geometry: Geometry?,
        topMargin: Double = 16,
        bottomMargin: Double = 16,
        tolerance: Double = 12
    ) -> Bool {
        guard hasWaitingDraft, !isRestoringRotation, !isAnimatingReveal, let geometry,
            let target = targetOffset(for: geometry, topMargin: topMargin, bottomMargin: bottomMargin)
        else { return false }
        return target - geometry.offsetY > tolerance
    }
}
