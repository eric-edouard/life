package com.ericedouard.life.messaging

import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min

/**
 * Waiting outgoing-draft reveal and `Draft ready` pill decision (`PageDraftReveal.swift`, `#5352`).
 * Ensures an arriving draft reveals cleanly without fighting manual scroll position.
 */
data class PageDraftReveal(
    /** True until the owner scrolls manually or taps the jump pill. */
    val isPending: Boolean,
    /** True while our own programmatic reveal/jump scroll is animating (suppresses pill flash). */
    val isAnimatingReveal: Boolean = false,
    /** Last programmatic target offset we scrolled to (avoids re-firing identical jumps mid-flight). */
    private val lastTargetY: Double? = null,
) {
    data class Geometry(
        val offsetY: Double,
        val contentHeight: Double,
        val containerHeight: Double,
        val draftMinY: Double,
        val draftMaxY: Double,
    )

    /** The owner manually scrolled: cancel auto-reveal permanently so manual reading position always wins. */
    fun noteUserScroll(): PageDraftReveal = copy(isPending = false, isAnimatingReveal = false, lastTargetY = null)

    /** The owner tapped the `Draft ready` pill: animate to the draft without re-enabling automatic future jumps. */
    fun notePillJump(targetY: Double): PageDraftReveal = copy(isPending = false, isAnimatingReveal = true, lastTargetY = targetY)

    /** Programmatic scroll finished or scroll phase returned to idle. */
    fun noteScrollIdle(): PageDraftReveal = copy(isAnimatingReveal = false, lastTargetY = null)

    /**
     * Evaluates the target `y` offset to reveal the waiting draft on arrival or late layout, paired with updated state.
     * Returns `null` target when no scroll should happen (already showing draft, manual scroll happened, etc.).
     */
    fun revealTarget(
        hasWaitingDraft: Boolean,
        isTopLayer: Boolean,
        isRestoringRotation: Boolean,
        isUserScrolling: Boolean,
        geometry: Geometry?,
        topMargin: Double = 16.0,
        bottomMargin: Double = 16.0,
        tolerance: Double = 12.0,
    ): Pair<PageDraftReveal, Double?> {
        if (isUserScrolling) return noteUserScroll() to null
        if (!isPending || !hasWaitingDraft || !isTopLayer || isRestoringRotation || geometry == null) return this to null
        val target = targetOffset(geometry, topMargin, bottomMargin) ?: return this to null
        // Already showing the draft (within tolerance): keep `isPending` true so late growth above still reveals it.
        if (target - geometry.offsetY <= tolerance) {
            return copy(isAnimatingReveal = false, lastTargetY = null) to null
        }
        if (lastTargetY != null && isAnimatingReveal && abs(lastTargetY - target) <= tolerance) {
            return this to null
        }
        return copy(isAnimatingReveal = true, lastTargetY = target) to target
    }

    companion object {
        /** True only for an open, unqueued, unsent, undiscarded outgoing send draft not currently being answered or edited. */
        fun isWaitingOutgoingDraft(
            hasDraft: Boolean,
            hasOutgoingOption: Boolean,
            isAnswerable: Boolean,
            isClosed: Boolean,
            isSent: Boolean,
            isQueued: Boolean,
            isDiscarded: Boolean,
            isAnswering: Boolean,
            isEditing: Boolean,
        ): Boolean =
            hasDraft && hasOutgoingOption && isAnswerable && !isClosed && !isSent &&
                !isQueued && !isDiscarded && !isAnswering && !isEditing

        /**
         * Computes the scroll `y` offset that brings the waiting draft cleanly into view without jumping to
         * unrelated bottom content below it. Returns `null` when geometry is not ready.
         */
        fun targetOffset(
            geometry: Geometry,
            topMargin: Double = 16.0,
            bottomMargin: Double = 16.0,
        ): Double? {
            if (geometry.containerHeight <= 0.0 || geometry.contentHeight <= 0.0 || geometry.draftMaxY <= geometry.draftMinY) {
                return null
            }
            val maxOffset = max(0.0, geometry.contentHeight - geometry.containerHeight)
            val rawTarget = min(
                geometry.draftMaxY + bottomMargin - geometry.containerHeight,
                max(0.0, geometry.draftMinY - topMargin),
            )
            return min(maxOffset, max(0.0, rawTarget))
        }

        /** True when the `Draft ready` pill should float so the owner can jump directly to the waiting draft. */
        fun showsDraftPill(
            hasWaitingDraft: Boolean,
            isRestoringRotation: Boolean,
            isAnimatingReveal: Boolean,
            geometry: Geometry?,
            topMargin: Double = 16.0,
            bottomMargin: Double = 16.0,
            tolerance: Double = 12.0,
        ): Boolean {
            if (!hasWaitingDraft || isRestoringRotation || isAnimatingReveal || geometry == null) return false
            val target = targetOffset(geometry, topMargin, bottomMargin) ?: return false
            return target - geometry.offsetY > tolerance
        }
    }
}
