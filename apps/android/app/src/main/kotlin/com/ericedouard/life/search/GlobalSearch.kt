package com.ericedouard.life.search

import com.ericedouard.life.answers.Party
import com.ericedouard.life.blocks.AnswerPart
import com.ericedouard.life.settings.hub.SettingsFind
import com.ericedouard.life.settings.SettingsView
import com.ericedouard.life.thread.ThreadEntry
import java.text.Normalizer
import java.util.Locale
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.withContext

object GlobalSearch {
    private val COMBINING_MARKS = Regex("\\p{Mn}+")
    private val WHITESPACE = Regex("\\s+")

    /** More than a row's two lines ever show: a whole answer laid out for them costs a frame. */
    private const val EXCERPT = 240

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

    /** True when every token in `queryTokens` appears in `haystack` (case + diacritic insensitive). */
    fun matches(haystack: String, tokens: List<String>): Boolean {
        return tokens.isNotEmpty() && matchesFolded(folded(haystack), tokens)
    }

    /** A text as [matchesFolded] compares it: folded once, looked through for every letter he types. */
    private fun folded(haystack: String) = " " + tokens(haystack).joinToString(" ")

    private fun matchesFolded(folded: String, tokens: List<String>) = tokens.all { (if (anywhere(it)) it else " $it") in folded }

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

    /** `text` on one line, from a few words before its first match when that match stands too deep for a row to show. */
    fun excerpt(text: String, tokens: List<String>, lead: Int = 24): String {
        val flat = text.trim().replace(WHITESPACE, " ")
        val first = matchRanges(flat, tokens).firstOrNull() ?: return flat.take(EXCERPT)
        if (first.first <= lead * 2) return flat.take(EXCERPT)
        val start = (first.first - lead).coerceAtLeast(0)
        val space = flat.indexOf(' ', start)
        return if (space in start until first.first) {
            "…" + flat.substring(space + 1).take(EXCERPT)
        } else {
            "…" + flat.substring(first.first).take(EXCERPT)
        }
    }

    /** Strips `chat-search.sqlite`'s `\u0002` / `\u0003` snippet highlight markers for plain display. */
    fun plainSnippet(raw: String): String = raw.replace("\u0002", "").replace("\u0003", "")

    /** One of Life's answers, read and folded: kept while [answer] is still what Life said. */
    internal class HeldTurn(entry: ThreadEntry) {
        val answer = entry.answer
        val plain = answer?.let { AnswerPart.plainText(AnswerPart.of(it)) }.orEmpty().trim().replace(WHITESPACE, " ")
        val folded = folded("${entry.words} $plain")
    }

    /** What this phone holds that matches `words`, looked through away from the main thread. `turns` keeps what it read. */
    internal suspend fun held(
        words: String,
        people: Collection<Party>,
        view: SettingsView?,
        entries: List<ThreadEntry>,
        turns: MutableMap<String, HeldTurn>,
        place: com.ericedouard.life.pendant.ReportedPendant.Place,
    ): List<Find> = withContext(Dispatchers.Default) {
        local(words, people, view, entries, place) { entry ->
            ensureActive()
            turns[entry.id]?.takeIf { it.answer == entry.answer } ?: HeldTurn(entry).also { turns[entry.id] = it }
        }.also {
            // Nothing of an answer that is gone stays.
            if (turns.size > entries.size) turns.keys.retainAll(entries.mapTo(HashSet()) { it.id })
        }
    }

    internal fun local(
        words: String,
        people: Collection<Party>,
        view: SettingsView?,
        entries: List<ThreadEntry>,
        place: com.ericedouard.life.pendant.ReportedPendant.Place,
        read: (ThreadEntry) -> HeldTurn = ::HeldTurn,
    ): List<Find> {
        val tokens = tokens(words)
        if (tokens.isEmpty()) return emptyList()
        return buildList {
            people.filter { matches("${it.name} ${it.line.orEmpty()}", tokens) }
                .sortedByDescending { matches(it.name, tokens) }.forEach {
                    add(Find(Kind.People, it.ref, it.name, it.line.orEmpty(), personRef = it.ref))
                }
            SettingsFind.matching(words, view, place).filter { it.isBuilt && it.openingIn(view) != null }
                .sortedByDescending { matches(it.title, tokens) }.forEach {
                    add(Find(Kind.Settings, it.searchID, it.title, it.detail.orEmpty().takeUnless { d -> d == it.title }.orEmpty()))
                }
            for (entry in entries.asReversed()) {
                val turn = read(entry)
                if (matchesFolded(turn.folded, tokens)) {
                    add(Find(Kind.AskedLife, entry.id, entry.words, excerpt(turn.plain, tokens), entry.at, entry = entry.entry))
                }
            }
        }
    }

    private fun fold(text: String): String = if (text.all { it.code < 128 }) text.lowercase(Locale.ROOT) else
        COMBINING_MARKS.replace(Normalizer.normalize(text, Normalizer.Form.NFD), "").lowercase(Locale.ROOT)
}
