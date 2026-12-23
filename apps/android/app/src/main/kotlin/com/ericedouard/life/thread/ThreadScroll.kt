package com.ericedouard.life.thread

/** An entry a link asked for, and how many pages Life had answered with by then. */
data class EntryToShow(val id: Int, val pagesRead: Int)

/** Where the thread is asked to go. Each has its own `token`, so the same place asked twice moves twice. */
data class Jump(val token: Long, val target: Target) {
    sealed interface Target {
        data object Bottom : Target
        /** His words just sent, at the top, their answer growing under them. */
        data class Pin(val row: String) : Target
        data class Row(val row: String) : Target
    }
}

/** The one owner of how the thread scrolls (`docs/design/thread-scroll-acceptance.md`, #1 to #9): at the bottom and
 * kept there, pinned on an ask, or left where he reads. */
data class ThreadScrollState(
    val mode: Mode = Mode.Bottom,
    val isAtBottom: Boolean = true,
    /** He moved it himself since it was last asked to go somewhere. */
    val hasScrolled: Boolean = false,
) {
    sealed interface Mode {
        data object Bottom : Mode
        data object Reading : Mode
        data class Pinned(val row: String) : Mode
    }

    /** Only at the bottom does what grows (the keyboard, an answer) keep the bottom in place. */
    val keepsBottom: Boolean get() = mode == Mode.Bottom

    /** The pinned row while it is still the last turn. */
    fun pinned(last: String?): String? = (mode as? Mode.Pinned)?.row?.takeIf { it == last }

    /** What is on screen: a fact, which never lets go of a pin. */
    fun seen(isAtBottom: Boolean) =
        copy(isAtBottom = isAtBottom, mode = if (isAtBottom && mode == Mode.Reading) Mode.Bottom else mode)

    fun dragged() = copy(hasScrolled = true, mode = if (mode == Mode.Bottom && !isAtBottom) Mode.Reading else mode)

    /** The scroll came to rest: a pin he moved away from lets go only now, never under his finger. */
    fun rested() = if (hasScrolled && !isAtBottom) copy(mode = Mode.Reading) else this

    fun jumped(to: Jump.Target) = when (to) {
        Jump.Target.Bottom -> copy(mode = Mode.Bottom)
        is Jump.Target.Pin -> copy(mode = Mode.Pinned(to.row), hasScrolled = false)
        is Jump.Target.Row -> copy(mode = Mode.Reading)
    }
}
