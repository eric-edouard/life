package com.ericedouard.life.search

import com.ericedouard.life.answers.Party
import com.ericedouard.life.answers.wireInstant
import com.ericedouard.life.blocks.AnswerPart
import com.ericedouard.life.messaging.ChatRow
import com.ericedouard.life.settings.SettingsFind
import com.ericedouard.life.settings.SettingsView
import com.ericedouard.life.shell.Tab
import com.ericedouard.life.thread.ThreadEntry
import java.text.Normalizer
import java.time.Instant
import java.util.Locale

/** One of Life's answers, once, whether this phone holds it or his computer found it. */
data class SearchTurn(
    val id: String,
    val entry: Int?,
    val localId: String?,
    val title: String,
    val detail: String,
    val at: Instant?,
)

/** On-device matches computed when the query changes, never during scroll or animation frames. */
data class LocalFound(
    val tokens: List<String> = emptyList(),
    val people: List<Party> = emptyList(),
    val chats: List<ChatRow> = emptyList(),
    val heldTurns: List<SearchTurn> = emptyList(),
    val settings: List<SettingsFind> = emptyList(),
) {
    companion object {
        val EMPTY = LocalFound()
    }
}

/**
 * Pure logic for context-biased global search across Life (ported from iOS `GlobalSearch.swift`):
 * section ordering by origin tab, case/diacritic-folded substring matching, highlight ranges,
 * deep-match excerpts, and snippet cleanup (`\u0002`/`\u0003` markers from `chat-search.sqlite`).
 */
object GlobalSearch {
    enum class SectionKind { People, Chats, Messages, Life, Screen, Transcripts, Settings }

    private val COMBINING_MARKS = Regex("\\p{Mn}+")
    private val WHITESPACE = Regex("\\s+")

    /** Context-biased section order: from Messaging, Chats & Messages come first (Settings omitted unless on Life). */
    fun sectionOrder(origin: Tab): List<SectionKind> = when (origin) {
        Tab.Messaging -> listOf(SectionKind.Chats, SectionKind.Messages, SectionKind.People, SectionKind.Life, SectionKind.Screen, SectionKind.Transcripts)
        Tab.Life -> listOf(SectionKind.People, SectionKind.Chats, SectionKind.Messages, SectionKind.Life, SectionKind.Screen, SectionKind.Transcripts, SectionKind.Settings)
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
        if (tokens.isEmpty()) return false
        val folded = fold(haystack)
        return tokens.all { it in folded }
    }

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
            val piece = fold(text.substring(i, charEnd))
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
                if (last < starts.size) {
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
        val first = matchRanges(flat, tokens).firstOrNull() ?: return flat
        if (first.first <= lead * 2) return flat
        val start = (first.first - lead).coerceAtLeast(0)
        val space = flat.indexOf(' ', start)
        return if (space in start until first.first) {
            "…" + flat.substring(space + 1)
        } else {
            "…" + flat.substring(first.first)
        }
    }

    /** Strips `chat-search.sqlite`'s `\u0002` / `\u0003` snippet highlight markers for plain display. */
    fun plainSnippet(raw: String): String = raw.replace("\u0002", "").replace("\u0003", "")

    /** On-device search across people, chats, settings (Life tab only), and held thread turns. */
    fun searchLocal(
        words: String,
        origin: Tab,
        people: List<Party>,
        chats: List<ChatRow>,
        settingsView: SettingsView?,
        threadEntries: List<ThreadEntry>,
    ): LocalFound {
        val tokens = tokens(words)
        if (tokens.isEmpty()) return LocalFound.EMPTY
        // Someone he names comes before someone whose line mentions the word.
        val named = people.filter { matches(it.name, tokens) }
        val namedRefs = named.mapTo(mutableSetOf()) { it.ref }
        val mentioned = people.filter { party ->
            party.ref !in namedRefs && matches("${party.name} ${party.line.orEmpty()}", tokens)
        }
        val matchedPeople = (named + mentioned).take(5)
        val matchedChats = chats.filter { matches("${it.name} ${it.last.preview}", tokens) }.take(5)
        val matchedSettings = if (origin == Tab.Life) {
            val matches = SettingsFind.matching(words, settingsView).filter { it.isBuilt }
            val (byTitle, rest) = matches.partition { matches(it.title, tokens) }
            (byTitle + rest).take(4)
        } else {
            emptyList()
        }
        val matchedTurns = threadEntries.asReversed().asSequence().mapNotNull { entry ->
            val answer = entry.answer?.let { AnswerPart.plainText(AnswerPart.of(it)) }.orEmpty()
            if (!matches("${entry.words} $answer", tokens)) return@mapNotNull null
            SearchTurn(
                id = entry.entry?.toString() ?: entry.id,
                entry = entry.entry,
                localId = entry.id,
                title = entry.words,
                detail = excerpt(answer, tokens),
                at = entry.at,
            )
        }.take(4).toList()
        return LocalFound(
            tokens = tokens,
            people = matchedPeople,
            chats = matchedChats,
            heldTurns = matchedTurns,
            settings = matchedSettings,
        )
    }

    /** Joins held local turns with remote computer turns, deduplicating by server turn id. */
    fun mergeTurns(heldTurns: List<SearchTurn>, remoteTurns: List<PhoneSearchHit>): List<SearchTurn> {
        val shown = heldTurns.mapNotNullTo(mutableSetOf()) { it.entry }
        val remote = remoteTurns.mapNotNull { hit ->
            val turnId = hit.turnId ?: return@mapNotNull null
            if (turnId in shown) return@mapNotNull null
            SearchTurn(
                id = turnId.toString(),
                entry = turnId,
                localId = null,
                title = hit.title,
                detail = hit.snippet,
                at = wireInstant(hit.at),
            )
        }
        return heldTurns + remote
    }

    private const val SCREEN_STINT_WINDOW_SECONDS = 10L * 60L

    /**
     * Merges deep semantic screen hits into fast lexical hits, skipping duplicates by id, ref, or same
     * `(appName, title)` within a 10-minute stint window.
     */
    fun mergeScreenHits(fast: List<PhoneSearchHit>, deep: List<PhoneSearchHit>): List<PhoneSearchHit> {
        val merged = fast.toMutableList()
        for (hit in deep) {
            if (merged.none { isSameScreenStint(it, hit) }) {
                merged += hit
            }
        }
        return merged
    }

    private fun isSameScreenStint(a: PhoneSearchHit, b: PhoneSearchHit): Boolean {
        if (a.id == b.id) return true
        if (a.screenRef != null && a.screenRef == b.screenRef) return true
        val titleA = a.title.trim().lowercase(Locale.ROOT)
        val titleB = b.title.trim().lowercase(Locale.ROOT)
        if (titleA.isEmpty() || titleA != titleB) return false
        val appA = a.appName.orEmpty().trim().lowercase(Locale.ROOT)
        val appB = b.appName.orEmpty().trim().lowercase(Locale.ROOT)
        if (appA != appB) return false
        val timeA = wireInstant(a.at)
        val timeB = wireInstant(b.at)
        if (timeA == null || timeB == null) return a.at.isNotEmpty() && a.at == b.at
        return kotlin.math.abs(timeA.epochSecond - timeB.epochSecond) <= SCREEN_STINT_WINDOW_SECONDS
    }

    private fun fold(text: String): String =
        COMBINING_MARKS.replace(Normalizer.normalize(text, Normalizer.Form.NFD), "").lowercase(Locale.ROOT)
}
