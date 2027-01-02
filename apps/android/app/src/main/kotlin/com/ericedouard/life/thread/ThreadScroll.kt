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

    /** How much lower a last bubble with a reply header rests, so its header shows whole too. */
    const val REPLY_HEADER_ROOM_DP: Float = 56f

    /** The same for "Pendant button pressed" above it: its line and the gap under it. */
    const val PRESS_LINE_ROOM_DP: Float = 28f

    /** The same for "From the pendant" under it. */
    const val PENDANT_LINE_ROOM_DP: Float = 26f

    /** The same for "Waiting for a connection" and "Don’t send" under it, so the words they are about show too. */
    const val WAITING_ROOM_DP: Float = 76f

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

/** Hide the floating jump button when an open inline card’s answer
 * band intersects the strip above the composer. */
object ThreadPillOverlap {
    const val STRIP_HEIGHT_DP: Float = 112f
    const val ANSWER_BAND_DP: Float = 120f

    fun overlaps(
        bandTopPx: Int,
        bandBottomPx: Int,
        viewportBottomPx: Int,
        stripHeightPx: Int,
    ): Boolean {
        if (viewportBottomPx <= 0 || stripHeightPx <= 0 || bandBottomPx <= bandTopPx) return false
        val stripTop = (viewportBottomPx - stripHeightPx).coerceAtLeast(0)
        return bandBottomPx > stripTop && bandTopPx < viewportBottomPx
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

    /** What is on screen: a fact. When [holdsAnswerRoom] is true (answer still short and growing), returning to the
     * bottom stays in [Mode.Reading] so streaming growth never auto-follows (#6). */
    fun seen(isAtBottom: Boolean, holdsAnswerRoom: Boolean = false) =
        copy(
            isAtBottom = isAtBottom,
            mode = if (isAtBottom && mode == Mode.Reading && hasScrolled && !holdsAnswerRoom) Mode.Bottom else mode,
        )

    fun dragged() = copy(hasScrolled = true, mode = if (mode == Mode.Bottom && !isAtBottom) Mode.Reading else mode)

    /** The scroll came to rest: a drag away from the bottom stays in [Mode.Reading]. */
    fun rested() = if (hasScrolled && !isAtBottom) copy(mode = Mode.Reading) else this

    fun jumped(to: Jump.Target, holdsAnswerRoom: Boolean = false) = when (to) {
        Jump.Target.Bottom -> copy(mode = if (holdsAnswerRoom) Mode.Reading else Mode.Bottom)
        Jump.Target.Sent -> copy(mode = Mode.Reading, hasScrolled = false)
        is Jump.Target.Row -> copy(mode = Mode.Reading)
    }
}
