package com.ericedouard.life.dictation

/** Dictated words put into a field's text where the caret is, as typing would (port of Swift `DictatedText.swift`, A069). */
object DictatedText {
    data class Caret(val text: String, val selectionStart: Int? = null, val selectionEnd: Int? = null)

    data class Insertion(val text: String, val caretOffset: Int)

    /**
     * Inserts trimmed `words` at `caret` when `text` still matches `caret.text` and the range fits; otherwise appends
     * at the end. Adds single spaces where words would touch, never before whitespace or punctuation. Null for blank.
     */
    fun inserting(words: String, into: String, caret: Caret? = null): Insertion? {
        val trimmed = words.trim()
        if (trimmed.isEmpty()) return null
        val (start, end) = resolvedRange(into, caret)
        val before = into.substring(0, start)
        val after = into.substring(end)
        val lead = before.lastOrNull()?.let { if (it.isWhitespace()) "" else " " }.orEmpty()
        val trail = after.firstOrNull()?.let { if (it.isWhitespace() || isPunctuation(it)) "" else " " }.orEmpty()
        val head = before + lead + trimmed
        return Insertion(text = head + trail + after, caretOffset = head.length)
    }

    private fun resolvedRange(text: String, caret: Caret?): Pair<Int, Int> {
        if (caret == null || caret.text != text) return text.length to text.length
        val s = caret.selectionStart ?: return text.length to text.length
        val e = caret.selectionEnd ?: s
        val low = minOf(s, e)
        val high = maxOf(s, e)
        if (low < 0 || high > text.length) return text.length to text.length
        return low to high
    }

    private fun isPunctuation(c: Char): Boolean = when (Character.getType(c)) {
        Character.CONNECTOR_PUNCTUATION.toInt(),
        Character.DASH_PUNCTUATION.toInt(),
        Character.START_PUNCTUATION.toInt(),
        Character.END_PUNCTUATION.toInt(),
        Character.INITIAL_QUOTE_PUNCTUATION.toInt(),
        Character.FINAL_QUOTE_PUNCTUATION.toInt(),
        Character.OTHER_PUNCTUATION.toInt(),
        -> true
        else -> false
    }
}
