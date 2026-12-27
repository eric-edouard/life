package com.ericedouard.life.search

import com.ericedouard.life.answers.wireInstant
import com.ericedouard.life.search.PhoneSearchReply.Tier
import kotlinx.serialization.Serializable
import java.time.Instant
import kotlin.math.abs

@Serializable
internal enum class Kind(val heading: String) {
    People("People"), Matters("Matters"), Projects("Projects"), Settings("Settings"),
    AskedLife("Asked Life"), Screen("On your screen"), Mail("Mail"), Notes("Notes"),
    Photos("Photos"), SaidAloud("Said aloud"),
}

/** A group's first hit owns the row. Its ref still opens just that piece of evidence. */
internal data class Find(
    val kind: Kind, val ref: String, val title: String, val detail: String = "", val at: Instant? = null,
    val entry: Int? = null, val personRef: String? = null, val group: String? = null, val who: String? = null,
) {
    val id = entry?.let { "turn $it" } ?: group ?: ref

    fun nearbyScreen(other: Find) = title == other.title && at != null && other.at != null &&
        abs(at.epochSecond - other.at.epochSecond) <= 600
}

private fun PhoneSearchHit.find(tokens: List<String>): Find? {
    val (section, ref) = when (kind) {
        PhoneSearchHit.Kind.MATTER -> Kind.Matters to id
        PhoneSearchHit.Kind.PROJECT -> Kind.Projects to id.removePrefix("project:")
        PhoneSearchHit.Kind.LIFE_TURN -> Kind.AskedLife to (turnId ?: return null).toString()
        PhoneSearchHit.Kind.SCREEN -> Kind.Screen to (screenRef ?: id)
        PhoneSearchHit.Kind.MAIL -> Kind.Mail to id
        PhoneSearchHit.Kind.NOTE -> Kind.Notes to id
        PhoneSearchHit.Kind.PHOTO -> Kind.Photos to id
        PhoneSearchHit.Kind.TRANSCRIPT -> Kind.SaidAloud to (conversationId ?: return null)
        PhoneSearchHit.Kind.UNKNOWN -> return null
    }
    if (ref.isBlank()) return null
    val proof = GlobalSearch.excerpt(snippet, tokens).ifEmpty { if (isClosed == true) "Closed" else "" }
    val detail = listOfNotNull(who?.takeIf { section == Kind.Mail }, proof.takeIf { it.isNotBlank() }).joinToString(": ")
    return Find(section, ref, title.replace(" · Pendant", ""), detail, wireInstant(at),
        turnId.takeIf { section == Kind.AskedLife }, personRef, group ?: id, who)
}

internal data class Section(val kind: Kind, val finds: List<Find>, val shown: Int = minOf(3, finds.size))

/** The phone's own read of everyone in his life: here, still being read, or without an answer. */
internal enum class Directory { Here, Awaited, Missing }

internal data class SearchBoard(
    val words: String = "",
    val tokens: List<String> = emptyList(),
    val sections: List<Section> = emptyList(),
    val pending: Set<Tier> = emptySet(),
    val failed: Set<Tier> = emptySet(),
    val notices: List<String> = emptyList(),
    private val held: List<Find> = emptyList(),
    private val local: List<Find> = emptyList(),
    val directory: Directory = Directory.Here,
) {
    val isSettled get() = pending.isEmpty() && directory != Directory.Awaited
    val isWhole get() = isSettled && failed.isEmpty() && notices.isEmpty() && directory == Directory.Here
    val isPhoneOnly get() = failed == tiers
    val nothingFound get() = tokens.isNotEmpty() && isWhole && sections.isEmpty()
    val finds get() = sections.flatMap { it.finds }

    fun ask(words: String, local: List<Find>, away: Boolean, directory: Directory = Directory.Here): SearchBoard {
        val tokens = GlobalSearch.tokens(words)
        if (tokens.isEmpty()) return SearchBoard(words)
        val up = sections.map { it.kind } + Kind.People
        val (now, later) = local.partition { away || it.kind in up }
        val kept = if (away) emptyList() else finds.filter {
            it.kind != Kind.People && it.kind != Kind.Settings && GlobalSearch.matches("${it.title} ${it.detail}", tokens)
        }
        return SearchBoard(words, tokens, pending = if (away) emptySet() else tiers,
            failed = if (away) tiers else emptySet(), held = later, local = local, directory = directory).add(now + kept)
    }

    fun receive(tier: Tier, reply: PhoneSearchReply): SearchBoard {
        if (tier !in pending && tier !in failed) return this
        return copy(pending = pending - tier, failed = failed - tier, notices = (notices + reply.notices.orEmpty()).distinct())
            .add(reply.hits.mapNotNull { it.find(tokens) }, tier == Tier.FAST)
    }

    fun fail(tier: Tier): SearchBoard {
        if (tier !in pending) return this
        val next = copy(pending = pending - tier, failed = failed + tier)
        if (next.isPhoneOnly) return next.copy(sections = emptyList(), held = emptyList()).add(local)
        return if (tier == Tier.FAST) next.showHeld() else next
    }

    /** A directory or settings read can finish after the computer. Append without moving earlier rows. */
    fun addLocal(finds: List<Find>, directory: Directory = this.directory): SearchBoard =
        copy(local = finds, directory = directory).add(finds)

    /** The directory gave no answer: that is said, never "Nothing found". */
    fun missDirectory() = if (directory == Directory.Awaited) copy(directory = Directory.Missing) else this

    fun showHeld() = add(emptyList(), true)

    /** Only the last section can grow in place. Earlier ones count new finds behind All N. */
    private fun add(found: List<Find>, release: Boolean = false): SearchBoard {
        val rows = if (release) held + found else found
        val next = sections.toMutableList()
        val byKind = rows.groupBy { it.kind }
        for (kind in Kind.entries) {
            val incoming = byKind[kind] ?: continue
            val index = next.indexOfFirst { it.kind == kind }
            val old = next.getOrNull(index)
            val all = old?.finds.orEmpty().toMutableList()
            val seen = all.mapTo(hashSetOf()) { it.id }
            for (row in incoming) {
                if (!seen.add(row.id)) continue
                if (kind == Kind.Screen && all.any(row::nearbyScreen)) continue
                all += row
            }
            if (old == null && all.isNotEmpty()) next += Section(kind, all)
            else if (old != null) next[index] = if (index == next.lastIndex) Section(kind, all) else old.copy(finds = all)
        }
        return copy(sections = next, held = if (release) emptyList() else held)
    }

    companion object {
        val tiers = setOf(Tier.FAST, Tier.MEMORY, Tier.MEANING, Tier.DEEP)
    }
}
