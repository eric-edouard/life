package com.ericedouard.life.thread

/** An entry a link asked for, and how many pages Life had answered with by then. */
data class EntryToShow(val id: Int, val pagesRead: Int)

/** Where the thread is asked to go. Each has its own `token`, so the same place asked twice moves twice. */
data class Jump(val token: Long, val target: Target) {
    sealed interface Target {
        data object Bottom : Target
        /** His words just sent: scroll to the bottom where the answer room places the bubble's end at [ThreadAnswerRoom.SENT_END_INSET_DP], then hold without auto-following growth. */
        data object Sent : Target
        data class Row(val row: String) : Target
    }
}

/** Pure height rule for answer room: the last owner bubble's bottom edge rests [SENT_END_INSET_DP] below the visible
 * top while the answer fits, so thinking and streaming always start at the same y. */
object ThreadAnswerRoom {
    /** Distance below the visible top where the last owner bubble's bottom edge rests (one-line bubble + top gap). */
    const val SENT_END_INSET_DP: Float = 68f

    /** Trailing-item form for `LazyColumn`: returns `naturalItemHeight` plus any remaining room needed below the last
     * owner bubble so its bottom sits [sentEndInset] below the visible top when scrolled to the bottom. */
    fun itemHeight(
        naturalItemHeight: Int,
        belowBubbleInLastItem: Int,
        belowBubbleBeforeLast: Int,
        viewportHeight: Int,
        sentEndInset: Int,
        bottomEdge: Int = 0,
    ): Int {
        if (viewportHeight <= 0) return naturalItemHeight
        val roomNeeded = viewportHeight - bottomEdge - sentEndInset - belowBubbleBeforeLast - belowBubbleInLastItem
        return if (roomNeeded > 0) naturalItemHeight + roomNeeded else naturalItemHeight
    }
}

/** Where the oldest unread answer starts, against what he sees. */
internal enum class UnreadStart { Above, OnScreen, Elsewhere }

/** Visibility of an unread row, counting from Life's answer start ([answerOffsetInRow]) when the row holds his bubble. */
internal fun unreadStartOf(
    rowOffset: Int,
    answerOffsetInRow: Int,
    viewportBottom: Int,
    slack: Int,
): UnreadStart {
    val answerTop = rowOffset + answerOffsetInRow
    return when {
        answerTop < -slack -> UnreadStart.Above
        answerTop < viewportBottom -> UnreadStart.OnScreen
        else -> UnreadStart.Elsewhere
    }
}

/** The one owner of how the thread scrolls (`docs/design/thread-scroll-acceptance.md`, #1 to #9): at the bottom and
 * following size changes, or holding position while reading or while an answer grows. */
data class ThreadScrollState(
    val mode: Mode = Mode.Bottom,
    val isAtBottom: Boolean = true,
    /** He moved it himself since it was last asked to go somewhere. */
    val hasScrolled: Boolean = false,
) {
    sealed interface Mode {
        data object Bottom : Mode
        data object Reading : Mode
    }

    /** Only at the bottom does what grows (the keyboard, an answer) keep the bottom in place. */
    val keepsBottom: Boolean get() = mode == Mode.Bottom

    /** What is on screen: a fact. While [isWorking] is true, returning to the bottom requires a drag and no remaining
     * room so streaming never auto-follows (#6). Once settled ([isWorking] = false), being at the bottom returns to
     * [Mode.Bottom] without needing a drag so keyboard/composer growth never covers the answer (#2, #7). */
    fun seen(isAtBottom: Boolean, holdsAnswerRoom: Boolean = false, isWorking: Boolean = false) =
        copy(
            isAtBottom = isAtBottom,
            mode = if (isAtBottom && mode == Mode.Reading && !holdsAnswerRoom && (!isWorking || hasScrolled)) Mode.Bottom else mode,
        )

    /** Life finished working: if already at the bottom, return to [Mode.Bottom] without needing a drag or geometry change. */
    fun settled() = if (isAtBottom && mode == Mode.Reading) copy(mode = Mode.Bottom) else this

    fun dragged() = copy(hasScrolled = true, mode = if (mode == Mode.Bottom && !isAtBottom) Mode.Reading else mode)

    /** The scroll came to rest: a drag away from the bottom stays in [Mode.Reading]. */
    fun rested() = if (hasScrolled && !isAtBottom) copy(mode = Mode.Reading) else this

    fun jumped(to: Jump.Target, holdsAnswerRoom: Boolean = false) = when (to) {
        Jump.Target.Bottom -> copy(mode = if (holdsAnswerRoom) Mode.Reading else Mode.Bottom)
        Jump.Target.Sent -> copy(mode = Mode.Reading, hasScrolled = false)
        is Jump.Target.Row -> copy(mode = Mode.Reading)
    }
}
