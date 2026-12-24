import Foundation

/// Pure geometry and reading-anchor rules for the iPhone Duo card contract (SHARED-RULES §9):
/// - Folded and open portrait: one column filling the available width inside safe-area and gutter margins.
/// - Open landscape (wide and tall enough not to be a folded phone held sideways): two panes side by side — left pane
///   for question, context and proof; right pane for outgoing words or decision and all answers together.
/// - Rotation between single-column and split layout maps the active scroll position so the owner keeps their place.
public enum DuoCardLayout {
    public enum Pane: Equatable, Sendable {
        case context
        case actions
    }

    public struct SplitOffsets: Equatable, Sendable {
        public let context: Double
        public let actions: Double

        public init(context: Double, actions: Double) {
            self.context = context
            self.actions = actions
        }
    }

    /// True only when the container is wide and tall enough for side-by-side panes (iPhone Duo open landscape).
    public static func isSplit(width: Double, height: Double, minWidth: Double, minHeight: Double) -> Bool {
        width >= minWidth && height >= minHeight && width > height
    }

    /// Full available width inside the page's safe-area and gutter margins for single-column layouts (compact phone
    /// and unfolded iPhone Duo portrait).
    public static func singleColumnWidth(availableWidth: Double) -> Double {
        max(0, availableWidth)
    }

    /// Maps a single-column scroll offset into split-pane offsets when rotating from portrait/folded into open landscape.
    public static func splitOffsets(fromSingleOffset offset: Double, contextHeight: Double, spacing: Double)
        -> SplitOffsets
    {
        let clamped = max(0, offset)
        let threshold = contextHeight + spacing * 0.5
        if contextHeight > 0, clamped > threshold {
            return SplitOffsets(context: contextHeight, actions: max(0, clamped - contextHeight - spacing))
        }
        return SplitOffsets(context: clamped, actions: 0)
    }

    /// Maps the split-pane offsets back into a single-column offset when rotating from open landscape to portrait/folded.
    public static func singleOffset(
        contextOffset: Double, actionsOffset: Double, lastPane: Pane, contextHeight: Double, spacing: Double
    ) -> Double {
        if lastPane == .actions, actionsOffset > 0 {
            return max(0, contextHeight + spacing + actionsOffset)
        }
        return max(0, contextOffset)
    }

    /// Stateful scroll anchor that survives portrait ↔ split landscape round trips even when a split pane fits without
    /// scrolling (clamping the restored split offset to 0) while still honoring intentional scrolling inside split mode.
    public struct ScrollState: Equatable, Sendable {
        public private(set) var singleOffset: Double = 0
        public private(set) var splitContextOffset: Double = 0
        public private(set) var splitActionsOffset: Double = 0
        public private(set) var lastScrolledPane: Pane = .context
        private var portraitAnchorBeforeSplit: Double?
        private var didUserScrollInSplit = false

        public init() {}

        public mutating func recordSingleScroll(_ offset: Double) {
            singleOffset = max(0, offset)
        }

        public mutating func recordSplitScroll(pane: Pane, offset: Double) {
            let clamped = max(0, offset)
            let previous = pane == .context ? splitContextOffset : splitActionsOffset
            guard abs(clamped - previous) > 1 else { return }
            if pane == .context {
                splitContextOffset = clamped
            } else {
                splitActionsOffset = clamped
            }
            lastScrolledPane = pane
            didUserScrollInSplit = true
        }

        /// Updates the split-pane baseline after layout clamping without counting clamp adjustment as user scrolling.
        public mutating func settleSplitScroll(context: Double, actions: Double) {
            splitContextOffset = max(0, context)
            splitActionsOffset = max(0, actions)
        }

        public mutating func enterSplit(contextHeight: Double, spacing: Double) -> SplitOffsets {
            portraitAnchorBeforeSplit = singleOffset
            didUserScrollInSplit = false
            let target = DuoCardLayout.splitOffsets(
                fromSingleOffset: singleOffset, contextHeight: contextHeight, spacing: spacing)
            splitContextOffset = target.context
            splitActionsOffset = target.actions
            lastScrolledPane = target.actions > 0 ? .actions : .context
            return target
        }

        public mutating func leaveSplit(contextHeight: Double, spacing: Double) -> Double {
            let targetY: Double
            if !didUserScrollInSplit, let anchor = portraitAnchorBeforeSplit {
                targetY = anchor
            } else {
                targetY = DuoCardLayout.singleOffset(
                    contextOffset: splitContextOffset, actionsOffset: splitActionsOffset,
                    lastPane: lastScrolledPane, contextHeight: contextHeight, spacing: spacing)
            }
            singleOffset = max(0, targetY)
            portraitAnchorBeforeSplit = nil
            didUserScrollInSplit = false
            return singleOffset
        }

        /// Recomputes the target single-column offset once `contextHeight` is first measured after a landscape-first open.
        public mutating func recomputeSingleOffset(contextHeight: Double, spacing: Double) -> Double {
            let targetY = DuoCardLayout.singleOffset(
                contextOffset: splitContextOffset, actionsOffset: splitActionsOffset,
                lastPane: lastScrolledPane, contextHeight: contextHeight, spacing: spacing)
            singleOffset = max(0, targetY)
            return singleOffset
        }
    }
}
