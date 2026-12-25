package com.ericedouard.life.matters

import com.ericedouard.life.answers.HisClock
import com.ericedouard.life.blocks.LifeBlock
import com.ericedouard.life.connector.Matter
import com.ericedouard.life.thread.ThreadEntry
import java.time.Instant

/** What a matter's page says of it (the iPhone's `MatterFullScreenView` and its rows). */

enum class MatterTone { Quiet, Good, Flag }

/** Where it stands, over its name. */
val Matter.badge: Pair<String, MatterTone>
    get() = when {
        lifecycle == "closed" -> if (closed?.ending == "dropped") "Dropped" to MatterTone.Quiet else "Done" to MatterTone.Good
        lifecycle == "closing" -> "Looks done" to MatterTone.Flag
        status == "stuck" -> "Stuck" to MatterTone.Flag
        status == "moving" -> "Moving" to MatterTone.Good
        status == "waiting_on_someone" -> "Waiting" to MatterTone.Quiet
        status == "dormant" -> "Quiet" to MatterTone.Quiet
        else -> "Matter" to MatterTone.Quiet
    }

/** Who moves next. */
val Matter.mover: String
    get() = when {
        lifecycle == "closed" -> "Closed"
        control == "owner" -> "You’re handling it"
        watch != null -> "Waiting on ${watch.who ?: "someone"}"
        else -> "Life moves next"
    }

val Matter.isClosed: Boolean get() = lifecycle == "closed"

/** More about who moves next: how it ended, or what holds it up. `hasDraft`: a draft is among what waits on him. */
fun Matter.moverDetail(clock: HisClock, now: Instant, hasDraft: Boolean = false): String? = when {
    closed != null -> "${if (closed.ending == "dropped") "Dropped" else "Done"}${if (closed.proof == "owner") " on your word" else ""} · ${clock.nearMoment(closed.at, now)}"
    lifecycle == "closing" -> when {
        requestsForOwner.size > 1 -> "${requestsForOwner.size} items still wait on you below. Review them, or mark done to close."
        hasDraft -> "Review the final draft below, or mark done to close."
        requestsForOwner.size == 1 -> "Answer what’s waiting below, or mark done to close."
        else -> "All steps look complete. Mark done to close."
    }
    status == "stuck" && requestsForOwner.isNotEmpty() && control == "life" -> "Life can continue once you answer."
    else -> null
}

/** Its project and its due date. */
fun Matter.about(clock: HisClock, now: Instant): String? =
    listOfNotNull(project?.name, deadline?.let { "Due ${clock.nearDay(it, now)}" }).joinToString(" · ").ifEmpty { null }

fun Matter.Watch.detail(clock: HisClock, now: Instant): String? =
    listOfNotNull(who?.let { "From $it" }, until?.let { "Life looks again ${clock.nearMoment(it, now)}" }).joinToString(" · ").ifEmpty { null }

/** The agent that works on it, if one does. */
val Matter.worker: Matter.Agent? get() = work.agent?.let { id -> agents.firstOrNull { it.id == id } }

val Matter.workerStands: String
    get() = when {
        control == "owner" -> "Paused while you’re handling it"
        work.lease == "running" -> "Working now"
        work.lease == "parked" -> "Stopped"
        else -> "Between turns"
    }

/** What its worker last came to, else its notes. */
val Matter.workerSays: String?
    get() = worker?.let { listOf(work.lastResult ?: it.outcome, it.notes).firstNotNullOfOrNull { words -> words?.trim()?.ifEmpty { null } } }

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

val Matter.Step.about: String get() = listOfNotNull(day, with?.name, `when`).filter { it.isNotEmpty() }.joinToString(" · ")

fun Matter.Source.about(clock: HisClock, now: Instant): String =
    listOfNotNull(channel?.replaceFirstChar(Char::uppercase), clock.nearMoment(at, now)).joinToString(" · ")

/** Active visual briefing for this matter; suppressed once closed (matches Swift `Matter.activeVisual`, A177). */
val Matter.activeVisual: LifeBlock.Visual?
    get() = if (isClosed) null else visual?.let { LifeBlock.Visual(it.html, it.fallback, it.title, it.refs, it.digest) }

/** Top 2 quoted sources sorted newest-first, shown directly under an active visual briefing (`MatterFullScreenView`). */
val Matter.featuredSources: List<Matter.Source>
    get() = if (activeVisual == null) emptyList()
    else sources.filter { !it.quote.isNullOrBlank() }.sortedByDescending { it.at }.take(2)

/** Remaining sources not already surfaced under "Sources" when a visual briefing is active. */
val Matter.remainingSources: List<Matter.Source>
    get() {
        if (activeVisual == null) return sources
        val featuredRefs = featuredSources.mapTo(mutableSetOf()) { it.ref }
        return sources.filter { it.ref !in featuredRefs }
    }
