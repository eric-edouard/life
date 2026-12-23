package com.ericedouard.life.dictation

/** Dictated words put into a field's text where the caret is, as typing would: the iPhone's `DictatedText`. */
object DictatedText {
    /** A field's text and what was selected in it, as the run started. */
    data class Caret(val text: String, val start: Int, val end: Int = start)

    /** The field's text with the words, and the caret after them. */
    data class Landing(val text: String, val caret: Int)

    /**
     * `words` in place of the caret's selection, with a space where a word would otherwise touch; null for none. At the end
     * when there is no caret, the text changed since, or the caret no longer fits it.
     */
    fun inserting(words: String, text: String, at: Caret?): Landing? {
        val said = words.trim()
        if (said.isEmpty()) return null
        val kept = at?.takeIf { it.text == text && it.start <= it.end && isPlace(text, it.start) && isPlace(text, it.end) }
        val before = text.substring(0, kept?.start ?: text.length)
        val after = text.substring(kept?.end ?: text.length)
        val lead = if (before.isEmpty() || before.last().isWhitespace()) "" else " "
        val trail = if (after.isEmpty() || after.first().isWhitespace() || isPunctuation(after.first())) "" else " "
        val head = before + lead + said
        return Landing(head + trail + after, head.length)
    }

    /** Inside the text, and not in the middle of a character. */
    private fun isPlace(text: String, index: Int) =
        index in 0..text.length && !(index in 1..<text.length && text[index].isLowSurrogate() && text[index - 1].isHighSurrogate())

    private fun isPunctuation(char: Char) = char.category in PUNCTUATION

    private val PUNCTUATION = setOf(
        CharCategory.DASH_PUNCTUATION, CharCategory.START_PUNCTUATION, CharCategory.END_PUNCTUATION,
        CharCategory.CONNECTOR_PUNCTUATION, CharCategory.OTHER_PUNCTUATION, CharCategory.INITIAL_QUOTE_PUNCTUATION,
        CharCategory.FINAL_QUOTE_PUNCTUATION,
    )
}
