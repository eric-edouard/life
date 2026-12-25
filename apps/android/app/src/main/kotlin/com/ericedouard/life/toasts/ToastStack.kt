package com.ericedouard.life.toasts

/**
 * The toasts over the app, newest first: which show, which wait, and which he put away (the iPhone's `ToastStack`). One
 * toast per subject: another about the same takes its place where it stands. Holds no clock and draws nothing.
 */
data class ToastStack<C>(
    private val entries: List<Entry<C>> = emptyList(),
    private val postings: Int = 0,
    /** Standing toasts he put away: quiet until what they say ends or turns into news. */
    private val putAway: Set<String> = emptySet(),
) {
    /** `id` is this landing of the toast; `posting` which posting it shows; `millis` how long it stays, null: until withdrawn. */
    data class Entry<C>(val id: Int, val subject: String, val content: C, val millis: Long?, val posting: Int) {
        val isTransient: Boolean get() = millis != null
    }

    /** Older ones wait for room, their time not started. */
    val shown: List<Entry<C>> get() = entries.take(MOST_SHOWN)

    /** Number of visible temporary toasts (`#5384`). */
    val transientCount: Int get() = shown.count { it.isTransient }

    /** From the top down: what stands first, over the room the page leaves it, then news over the page. */
    val drawn: List<Entry<C>> get() = shown.sortedBy { it.millis != null }

    fun holds(subject: String) = entries.any { it.subject == subject }

    /** Whether it stays until withdrawn. */
    fun stands(subject: String) = entries.any { it.subject == subject && it.millis == null }

    fun post(content: C, about: String, millis: Long?): ToastStack<C> {
        if (millis == null && about in putAway) return this
        val posting = postings + 1
        val next = if (holds(about)) {
            entries.map { if (it.subject == about) it.copy(content = content, millis = millis, posting = posting) else it }
        } else {
            listOf(Entry(posting, about, content, millis, posting)) + entries
        }
        return ToastStack(next, posting, if (millis == null) putAway else putAway - about)
    }

    /** What the toast says is over. */
    fun withdraw(subject: String) = copy(entries = entries.filter { it.subject != subject }, putAway = putAway - subject)

    /** Withdraws every toast whose subject matches `predicate` (`#5384`). */
    fun withdrawMatching(predicate: (String) -> Boolean): ToastStack<C> =
        copy(entries = entries.filterNot { predicate(it.subject) }, putAway = putAway.filterNotTo(mutableSetOf(), predicate))

    /** The time of one posting is up; posted again since, the toast stays. */
    fun expire(posting: Int) = copy(entries = entries.filterNot { it.posting == posting && it.millis != null })

    /** He put it away. */
    fun dismiss(subject: String): ToastStack<C> {
        val entry = entries.find { it.subject == subject } ?: return this
        return copy(entries = entries - entry, putAway = if (entry.millis == null) putAway + subject else putAway)
    }

    /** Swiping up clears every temporary toast together while keeping standing toasts untouched (`#5384`). */
    fun dismissAllTransient(): ToastStack<C> = copy(entries = entries.filterNot { it.isTransient })

    companion object {
        const val MOST_SHOWN = 3
    }
}
