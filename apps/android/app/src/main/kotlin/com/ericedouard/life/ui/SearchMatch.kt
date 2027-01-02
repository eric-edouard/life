package com.ericedouard.life.ui

import java.text.Normalizer
import java.util.Locale

/** Case- and diacritic-insensitive token search helpers shared by Settings and global search. */
object SearchMatch {
    private val COMBINING_MARKS = Regex("\\p{Mn}+")

    private fun anywhere(token: String) = token.any {
        it.code in 0x0E00..0x0E7F || it.code in 0x3040..0x30FF ||
            it.code in 0x3400..0x9FFF || it.code in 0xAC00..0xD7AF
    }

    /** Lowercased, diacritic-folded query tokens. Empty when the query has no searchable words. */
    fun tokens(query: String): List<String> {
        val folded = fold(query)
        val out = mutableListOf<String>()
        val word = StringBuilder()
        for (ch in folded) {
            if (ch.isLetterOrDigit()) {
                word.append(ch)
            } else if (word.isNotEmpty()) {
                out += word.toString()
                word.setLength(0)
            }
        }
        if (word.isNotEmpty()) out += word.toString()
        return out
    }

    /** True when every token in `tokens` appears in `haystack` (case + diacritic insensitive). */
    fun matches(haystack: String, tokens: List<String>): Boolean =
        tokens.isNotEmpty() && matchesFolded(folded(haystack), tokens)

    /** A text as [matchesFolded] compares it: folded once, looked through for every letter he types. */
    fun folded(haystack: String): String = " " + tokens(haystack).joinToString(" ")

    fun matchesFolded(folded: String, tokens: List<String>): Boolean =
        tokens.all { (if (anywhere(it)) it else " $it") in folded }

    /** Where the tokens stand in `text`, in order and never overlapping: what a result draws in full ink. */
    fun matchRanges(text: String, tokens: List<String>): List<IntRange> {
        if (text.isEmpty() || tokens.isEmpty()) return emptyList()
        val folded = StringBuilder(text.length)
        val starts = IntArray(text.length * 2 + 1)
        val ends = IntArray(text.length * 2 + 1)
        var outIndex = 0
        var i = 0
        while (i < text.length) {
            val charEnd = i + 1
            val piece = if (text[i].code < 128) text[i].lowercase() else fold(text.substring(i, charEnd))
            for (ch in piece) {
                if (outIndex < starts.size) {
                    starts[outIndex] = i
                    ends[outIndex] = charEnd
                }
                folded.append(ch)
                outIndex++
            }
            i = charEnd
        }
        val hay = folded.toString()
        val found = mutableListOf<IntRange>()
        for (token in tokens) {
            if (token.isEmpty()) continue
            var from = 0
            while (from <= hay.length - token.length) {
                val hit = hay.indexOf(token, from)
                if (hit < 0) break
                val last = hit + token.length - 1
                if (last < starts.size && (anywhere(token) || hit == 0 || !hay[hit - 1].isLetterOrDigit())) {
                    found += starts[hit] until ends[last]
                }
                from = hit + token.length
            }
        }
        if (found.isEmpty()) return emptyList()
        found.sortBy { it.first }
        val merged = mutableListOf<IntRange>()
        for (range in found) {
            val prev = merged.lastOrNull()
            if (prev == null || range.first > prev.last + 1) {
                merged += range
            } else {
                merged[merged.lastIndex] = prev.first..maxOf(prev.last, range.last)
            }
        }
        return merged
    }

    private fun fold(text: String): String = if (text.all { it.code < 128 }) text.lowercase(Locale.ROOT) else
        COMBINING_MARKS.replace(Normalizer.normalize(text, Normalizer.Form.NFD), "").lowercase(Locale.ROOT)
}
