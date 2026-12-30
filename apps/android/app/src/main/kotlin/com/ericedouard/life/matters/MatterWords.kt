package com.ericedouard.life.matters

import com.ericedouard.life.answers.HisClock
import com.ericedouard.life.answers.NetworkName
import com.ericedouard.life.blocks.LifeBlock
import com.ericedouard.life.thread.ThreadEntry
import com.ericedouard.life.ui.RowDay
import com.ericedouard.life.ui.rowDayOf
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale

/** What a matter's page and History say of it. */

val Matter.isClosed: Boolean get() = lifecycle == "closed"

/** Scopes his instructions hold on for this matter (`InstructionSubject.swift`): its own scope (`matter:<id>`). */
data class MatterInstructionSubject(val own: List<String>)

val Matter.instructionSubject: MatterInstructionSubject?
    get() = id.trim().takeIf { it.isNotEmpty() }?.let { MatterInstructionSubject(own = listOf("matter:$it")) }

/** Matches iOS `MatterFullScreenView.moreMenuItems`: hidden when closed or without an own instruction target. */
val Matter.showsInstructionsInMenu: Boolean
    get() = !isClosed && instructionSubject?.own?.firstOrNull() != null

/** Model-written headline when open; absent when closed or omitted by Life. */
val Matter.headline: String? get() = if (isClosed) null else matterBriefing?.headline?.trim()?.ifEmpty { null }

/** Open pieces not covered by a request; absent when closed. */
val Matter.openParts: List<Matter.Part> get() = if (isClosed) emptyList() else matterBriefing?.parts.orEmpty()

/** Heading above open pieces: "Also open" when requests wait, "Still open" otherwise. */
val Matter.openPartsHeading: String get() = if (requestsForOwner.isEmpty()) "Still open" else "Also open"

/** True when Life thinks the matter is done and no open request asks him. */
val Matter.showsClosingMarkDone: Boolean get() = lifecycle == "closing" && requestsForOwner.isEmpty()

/** Active visual briefing for this matter; suppressed once closed or once the headline leaves. */
val Matter.activeVisual: LifeBlock.Visual?
    get() = if (isClosed) null else visual?.let { LifeBlock.Visual(it.html, it.fallback, it.title, it.refs, it.digest) }

data class QuietLine(val words: String, val isProblem: Boolean = false)

private val DAY_MONTH = DateTimeFormatter.ofPattern("d MMMM", Locale.ENGLISH)

/** The single quiet line under the headline, present only when it has something to say. */
fun Matter.quietLine(
    clock: HisClock,
    isHidden: Boolean = false,
    isChanging: Boolean = false,
    mayHaveGone: Boolean = false,
    isUnsettled: Boolean = false,
    problem: String? = null,
): QuietLine? = when {
    isChanging -> QuietLine("Saving…")
    mayHaveGone -> QuietLine(listOfNotNull(problem, "It may have gone through. This page says so once your computer answers.").joinToString(" "), isProblem = true)
    isUnsettled -> QuietLine(listOfNotNull(problem, "Life may still be at it.").joinToString(" "), isProblem = true)
    problem != null -> QuietLine(problem, isProblem = true)
    else -> buildList {
        if (isClosed) {
            val outcome = if (closed?.ending == "dropped") "Dropped" else "Done"
            val date = closed?.at?.let { DAY_MONTH.withZone(clock.zone).format(it) }
            add(listOfNotNull(outcome, date).joinToString(" · "))
        } else {
            if (lifecycle == "closing") add("Life thinks this is done")
            if (control == "owner") add("You’re handling this")
        }
        if (isHidden) add("Hidden in Life")
    }.joinToString(" · ").ifEmpty { null }?.let { QuietLine(it) }
}

/** TalkBack description combining the piece's day (if any) with its words. */
fun Matter.Part.spoken(): String =
    listOfNotNull(rowDayOf(date)?.spoken, title.ifBlank { null }, text.ifBlank { null }).joinToString(". ")

fun Matter.Watch.detail(clock: HisClock, now: Instant): String? =
    listOfNotNull(who?.let { "From $it" }, until?.let { "Life looks again ${clock.nearMoment(it, now)}" }).joinToString(" · ").ifEmpty { null }

/** The agent that works on it, if one does. */
val Matter.worker: Matter.Agent? get() = work.agent?.let { id -> agents.firstOrNull { it.id == id } }

/** The worker's label, as the agent list shows it (`title`): never its branch name or id. */
val Matter.Agent.shownName: String get() = name?.trim()?.ifEmpty { null } ?: title

val Matter.workerStands: String
    get() = when {
        control == "owner" -> "Paused while you’re handling it"
        work.lease == "running" -> "Working now"
        work.lease == "parked" -> "Stopped"
        else -> "Between turns"
    }

/** A web page only: an agent's link opens nothing else. */
val Matter.Agent.page: String? get() = link?.takeIf { it.startsWith("https://", ignoreCase = true) || it.startsWith("http://", ignoreCase = true) }

/** What an ask of his on it came to, until Life's record of the matter holds his words; `waitsFor` says why one has not gone. */
fun ThreadEntry.standing(waitsFor: (ThreadEntry) -> String): String = when (phase) {
    ThreadEntry.Phase.Sending -> "Not answered yet"
    ThreadEntry.Phase.Waiting -> waitsFor(this)
    ThreadEntry.Phase.Answered -> "Answered in your thread with Life"
    ThreadEntry.Phase.Failed -> failure
    ThreadEntry.Phase.Stopped -> "Stopped"
}

/** His words on it, as far as there are any: an ask of files alone is recorded with none. */
val Matter.said: List<Matter.Told> get() = told.filter { it.words.isNotBlank() }

/** His asks on this matter that its record does not hold yet, oldest first. */
fun Matter.newAsks(entries: List<ThreadEntry>): List<ThreadEntry> = entries.filter { ask ->
    // The same words told days ago are not this ask; the phone's clock may be minutes off Life's.
    ask.matter == id && said.none { it.words.trim() == ask.words.trim() && it.at > ask.at.minusSeconds(300) }
}

/** A step's quote, when it says more than the step. */
val Matter.Step.said: String? get() = quote.trim().takeIf { it.isNotEmpty() && it != text.trim() }

/** Step metadata besides its day (which stands on the left). */
val Matter.Step.detail: String? get() = listOfNotNull(with?.name, `when`).filter { it.isNotEmpty() }.joinToString(" · ").ifEmpty { null }

/** Source metadata in History: proper network name ("WhatsApp", "Gmail") + time only (day is on the left). */
fun Matter.Source.about(clock: HisClock): String =
    listOfNotNull(channel?.let(NetworkName::of), clock.time(at)).joinToString(" · ")

/** One row in a matter's unified newest-first History list. */
sealed interface MatterHistoryEntry {
    val sortAt: Instant
    val date: LocalDate?
    val day: RowDay?

    data class ClosedEntry(val closed: Matter.Closed, val time: String, override val sortAt: Instant, override val date: LocalDate?, override val day: RowDay?) : MatterHistoryEntry
    data class WatchEntry(val watch: Matter.Watch, val detail: String?, override val sortAt: Instant, override val date: LocalDate?, override val day: RowDay?) : MatterHistoryEntry
    data class WorkerEntry(
        val name: String,
        val stands: String,
        val link: String?,
        override val sortAt: Instant,
        override val date: LocalDate? = null,
        override val day: RowDay? = null,
    ) : MatterHistoryEntry
    data class AskEntry(val entry: ThreadEntry, val title: String, override val sortAt: Instant, override val date: LocalDate?, override val day: RowDay?) : MatterHistoryEntry
    data class ToldEntry(val told: Matter.Told, val detail: String, override val sortAt: Instant, override val date: LocalDate?, override val day: RowDay?) : MatterHistoryEntry
    data class StepEntry(val step: Matter.Step, override val sortAt: Instant, override val date: LocalDate?, override val day: RowDay?) : MatterHistoryEntry
    data class SourceEntry(val source: Matter.Source, val about: String, override val sortAt: Instant, override val date: LocalDate?, override val day: RowDay?) : MatterHistoryEntry
}

/** Builds the unified newest-first History list for this matter. */
fun Matter.historyEntries(asks: List<ThreadEntry>, clock: HisClock, now: Instant): List<MatterHistoryEntry> = buildList {
    closed?.let { c ->
        val d = c.at.atZone(clock.zone).toLocalDate()
        add(MatterHistoryEntry.ClosedEntry(c, clock.time(c.at), c.at, d, rowDayOf(d)))
    }
    watch?.let { w ->
        val at = w.until ?: now
        val d = w.until?.atZone(clock.zone)?.toLocalDate()
        add(MatterHistoryEntry.WatchEntry(w, w.detail(clock, now), at, d, d?.let { rowDayOf(it) }))
    }
    worker?.let { agent ->
        val at = agent.statusSince ?: now
        val d = agent.statusSince?.atZone(clock.zone)?.toLocalDate()
        add(MatterHistoryEntry.WorkerEntry(agent.shownName, workerStands, agent.page, at, d, d?.let { rowDayOf(it) }))
    }
    newAsks(asks).forEach { ask ->
        val d = ask.at.atZone(clock.zone).toLocalDate()
        val words = ask.words.ifEmpty { ask.files.joinToString { it.name } }
        add(MatterHistoryEntry.AskEntry(ask, words, ask.at, d, rowDayOf(d)))
    }
    said.forEach { t ->
        val d = t.at.atZone(clock.zone).toLocalDate()
        val detail = listOfNotNull("Redraft".takeIf { t.kind == "redraft" }, clock.time(t.at)).joinToString(" · ")
        add(MatterHistoryEntry.ToldEntry(t, detail, t.at, d, rowDayOf(d)))
    }
    steps.forEach { s ->
        val parsed = runCatching { LocalDate.parse(s.day) }.getOrNull()
        val at = s.ending?.at ?: parsed?.atStartOfDay(clock.zone)?.toInstant() ?: Instant.EPOCH
        val d = s.ending?.at?.atZone(clock.zone)?.toLocalDate() ?: parsed
        add(MatterHistoryEntry.StepEntry(s, at, d, d?.let { rowDayOf(it) }))
    }
    sources.forEach { src ->
        val d = src.at.atZone(clock.zone).toLocalDate()
        add(MatterHistoryEntry.SourceEntry(src, src.about(clock), src.at, d, rowDayOf(d)))
    }
}.sortedByDescending { it.sortAt }

/** Formats a deadline day for a request row's left column. */
fun requestDeadlineDay(instant: Instant?, zone: ZoneId): RowDay? = rowDayOf(instant, zone)
