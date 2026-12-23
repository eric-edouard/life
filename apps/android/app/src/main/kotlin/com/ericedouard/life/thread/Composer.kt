package com.ericedouard.life.thread

import com.ericedouard.life.connector.AskedFrom

/** Ask Life's field, its rules (`AskField` draws them). */
object Composer {
    enum class Key { Stop, Send, SendOff }

    /** Stop while Life answers and nothing is written, else Send, lit by words: they steer the answer under way. */
    fun key(isWorking: Boolean, text: CharSequence): Key = when {
        isWorking && text.isEmpty() -> Key.Stop
        text.isBlank() -> Key.SendOff
        else -> Key.Send
    }

    /** What Life thinks he may say next, in an empty field. */
    fun offered(suggestion: String?, text: CharSequence): String? =
        suggestion?.trim()?.takeIf { it.isNotEmpty() && text.isEmpty() }

    /** A space typed first takes the words offered; `old` is the field before it. */
    fun accepted(old: CharSequence, new: CharSequence, suggestion: String?): String? =
        if (new.toString() == " ") offered(suggestion, old) else null

    /** `screen` naming the answer of `entry` his words reply to: context, never his words. 500 characters at most. */
    fun replying(screen: AskedFrom, entry: Int, words: String, answer: String): AskedFrom {
        val context = listOfNotNull(
            words.trim().ifEmpty { null }?.let { "Ask: ${it.take(EXCERPT)}" }, answer.trim().ifEmpty { null }?.let { "Life: ${it.take(EXCERPT)}" },
        ).joinToString(" · ")
        return screen.copy(title = "Reply to #$entry · $context")
    }

    private const val EXCERPT = 220
}
