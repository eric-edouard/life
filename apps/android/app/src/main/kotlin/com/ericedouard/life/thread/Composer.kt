package com.ericedouard.life.thread

import com.ericedouard.life.connector.AskedFrom


/** Ask Life's field, its rules (`AskField` draws them). */
object Composer {
    /** What Life thinks he may say next, in an empty field. */
    fun offered(suggestion: String?, text: CharSequence): String? =
        suggestion?.trim()?.takeIf { it.isNotEmpty() && text.isEmpty() }

    /** `screen` naming the answer of `entry` his words reply to: context, never his words. 500 characters at most. */
    fun replying(screen: AskedFrom, entry: Int, words: String, answer: String): AskedFrom {
        val context = listOfNotNull(
            words.trim().ifEmpty { null }?.let { "Ask: ${it.take(EXCERPT)}" }, answer.trim().ifEmpty { null }?.let { "Life: ${it.take(EXCERPT)}" },
        ).joinToString(" · ")
        return screen.copy(title = "Reply to #$entry · $context")
    }

    private const val EXCERPT = 220
}
