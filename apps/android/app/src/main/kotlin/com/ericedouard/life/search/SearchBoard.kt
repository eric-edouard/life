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

    fun holds(tokens: List<String>) = GlobalSearch.matches("$title $detail", tokens)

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
    /** His words as Life's memory spells them, when it holds none typed so ("leese" is "lease"). */
    val spelled: List<String> = emptyList(),
    /** Rows up from the last letter that hold only the words as they were spelled then: the next answer says if they stay. */
    private val isCarrying: Boolean = false,
    /** Those rows: each gives way once its kind has one as he typed it. */
    private val carried: Set<String> = emptySet(),
    /** What this phone holds of the words as spelled. */
    private val meant: List<Find> = emptyList(),
) {
    /** What a row draws in full ink. */
    val ink get() = tokens + spelled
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
        // One letter more or less of a misspelt word: its rows wait for the next answer, never blinking out under his typing.
        val same = if (!away && (words.startsWith(this.words) || this.words.startsWith(words))) spelled else emptyList()
        val kept = if (away) emptyList() else finds.filter {
            it.holds(same) && local.none { typed -> typed.kind == it.kind } || it.kind != Kind.People && it.kind != Kind.Settings && it.holds(tokens)
        }
        return SearchBoard(words, tokens, pending = if (away) emptySet() else tiers,
            failed = if (away) tiers else emptySet(), held = later, local = local, directory = directory,
            spelled = same, isCarrying = same.isNotEmpty(),
            carried = kept.filterNot { it.holds(tokens) }.mapTo(hashSetOf()) { it.id }).add(now + kept)
    }

    /** [meant]: what this phone holds of the words as [reply] spells them. */
    fun receive(tier: Tier, reply: PhoneSearchReply, meant: List<Find> = emptyList()): SearchBoard {
        if (tier !in pending && tier !in failed) return this
        val said = GlobalSearch.tokens(reply.spelled.orEmpty())
        val next = copy(pending = pending - tier, failed = failed - tier, notices = (notices + reply.notices.orEmpty()).distinct(),
            spelled = if (isCarrying || said.isNotEmpty()) said else spelled,
            meant = meant.ifEmpty { this.meant }).run { dropCarried(reply.hits.mapNotNull { it.find(ink) }) }
        val found = reply.hits.mapNotNull { it.find(next.ink) }
        return next.add(found + next.meantNow(found), tier == Tier.FAST)
    }

    /**
     * People and settings are this phone's alone. Of Life's answers the computer knows more: those as spelled wait for its
     * first read, and show only when neither holds one as typed.
     */
    private fun meantNow(found: List<Find> = emptyList()) = besideTyped(meant).filter { find ->
        find.kind == Kind.People || find.kind == Kind.Settings ||
            Tier.FAST !in pending && sections.none { it.kind == find.kind } && found.none { it.kind == find.kind }
    }

    private fun dropCarried(found: List<Find>): SearchBoard {
        val typed = found.filter { it.holds(tokens) }.mapTo(hashSetOf()) { it.kind }
        val kept = finds.filter { it.id !in carried || it.holds(spelled) && it.kind !in typed }
        return if (kept.size == finds.size) copy(isCarrying = false)
        else copy(isCarrying = false, sections = emptyList()).add(kept)
    }

    /** What this phone holds of the words as spelled, in the kinds where it holds none as typed. */
    private fun besideTyped(finds: List<Find>) = finds.filter { find -> local.none { it.kind == find.kind } }

    fun fail(tier: Tier): SearchBoard {
        if (tier !in pending) return this
        val next = copy(pending = pending - tier, failed = failed + tier)
        if (next.isPhoneOnly) return next.copy(sections = emptyList(), held = emptyList()).add(local)
        return if (tier == Tier.FAST) next.add(next.meantNow(), true) else next
    }

    /** A directory or settings read can finish after the computer. Append without moving earlier rows. */
    fun addLocal(finds: List<Find>, directory: Directory = this.directory, meant: List<Find> = emptyList()): SearchBoard =
        copy(local = finds, directory = directory, meant = meant.ifEmpty { this.meant }).run { add(finds + meantNow(finds)) }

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
