package com.ericedouard.life.toasts

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import kotlinx.coroutines.flow.first

/** What one toast says: a few words, a quieter detail beside them, more on a tap, one thing to do. */
data class Toast(
    val title: String,
    val detail: String? = null,
    val more: String? = null,
    val action: Action? = null,
    /** Something went through: its dot is `ok`; else it needs him or is wrong (`flag`), or neither. */
    val tone: Tone = Tone.Quiet,
) {
    enum class Tone { Quiet, Done, Problem }

    class Action(val label: String, val run: () -> Unit)
}

/** The app's toasts: any screen posts one, `ToastHost` alone draws them. */
class Toasts {
    var stack by mutableStateOf(ToastStack<Toast>())
        private set

    /** Each toast's height with the gap under it, in pixels, by its subject. */
    private val heights = mutableStateMapOf<String, Int>()

    /** What the pages leave free at their top, in pixels: a standing toast may last for hours, and hides nothing. */
    val room: Int get() = stack.shown.filter { it.millis == null }.sumOf { heights[it.subject] ?: 0 }

    fun drawn(subject: String, height: Int) {
        heights[subject] = height
    }

    /** Said for a few seconds. */
    fun post(toast: Toast, about: String = toast.title, millis: Long = 4_000) {
        stack = stack.post(toast, about, millis)
    }

    /** Stays while what it says is so: whoever posted it withdraws it. */
    fun stand(toast: Toast, about: String) {
        stack = stack.post(toast, about, null)
    }

    fun say(words: String) = post(Toast(words))

    fun withdraw(subject: String) {
        stack = stack.withdraw(subject)
    }

    /** Returns once no toast about `subject` is left. */
    suspend fun untilGone(subject: String) {
        snapshotFlow { stack.holds(subject) }.first { !it }
    }

    fun expire(posting: Int) {
        stack = stack.expire(posting)
    }

    fun dismiss(subject: String) {
        stack = stack.dismiss(subject)
    }

    /** Swiping up clears every temporary toast together while leaving standing toasts untouched (`#5384`). */
    fun dismissAllTransient() {
        stack = stack.dismissAllTransient()
    }

    /** Clears foreground notification toasts posted under the `notification:` prefix (`#5384`). */
    fun clearNotifications() {
        stack = stack.withdrawMatching { it.startsWith(NOTIFICATION_PREFIX) }
    }

    /** Another pairing: nothing said of the last one stays, nor what he put away. */
    fun clear() {
        stack = ToastStack()
    }

    companion object {
        const val NOTIFICATION_PREFIX = "notification:"
    }
}
