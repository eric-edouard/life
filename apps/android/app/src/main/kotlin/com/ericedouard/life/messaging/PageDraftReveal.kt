package com.ericedouard.life.messaging

/**
 * One-shot arrival reveal state for waiting drafts on an open chat page (`#5352`).
 * Cancels permanently on manual user scroll and suppresses `Draft ready` pill flashes while animating.
 */
data class PageDraftReveal(
    /** True until the owner manually scrolls or a reveal/jump starts. */
    val isPending: Boolean = true,
    /** True while a programmatic reveal/jump scroll is animating (suppresses pill flash). */
    val isAnimatingReveal: Boolean = false,
) {
    /** The owner manually scrolled: cancel auto-reveal permanently so manual reading position always wins. */
    fun noteUserScroll(): PageDraftReveal = copy(isPending = false, isAnimatingReveal = false)

    /** Starts a one-shot programmatic reveal/jump scroll without re-enabling future automatic jumps. */
    fun notePillJump(): PageDraftReveal = copy(isPending = false, isAnimatingReveal = true)

    /** Programmatic scroll finished or returned to idle. */
    fun noteScrollIdle(): PageDraftReveal = copy(isAnimatingReveal = false)
}
