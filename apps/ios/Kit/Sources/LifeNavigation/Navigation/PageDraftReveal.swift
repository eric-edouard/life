import Foundation

/// Pure `NewMessagesPill(.draft)` visibility and tap-jump target for `PageShell`
/// (single-column, iPhone Duo split actions pane, and Mac).
public enum PageDraftReveal {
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

    /// Computes the scroll `y` offset when the owner taps `Draft ready`, bringing the waiting draft into view
    /// without jumping to unrelated bottom content below it. Returns `nil` when geometry is not ready.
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

    /// Returns `true` only when no part of the waiting draft is visible and it lies below the viewport.
    /// Clears as soon as the draft's first line enters view.
    public static func showsDraftPill(
        hasWaitingDraft: Bool,
        isRestoringRotation: Bool,
        geometry: Geometry?
    ) -> Bool {
        guard hasWaitingDraft, !isRestoringRotation, let geometry,
            geometry.containerHeight > 0, geometry.draftMaxY > geometry.draftMinY
        else { return false }
        return geometry.draftMinY >= geometry.offsetY + geometry.containerHeight
    }
}
