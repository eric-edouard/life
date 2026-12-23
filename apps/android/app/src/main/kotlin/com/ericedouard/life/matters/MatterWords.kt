package com.ericedouard.life.matters

import com.ericedouard.life.answers.HisClock
import com.ericedouard.life.connector.Matter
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

/** More about who moves next: how it ended, or what holds it up. */
fun Matter.moverDetail(clock: HisClock, now: Instant): String? = when {
    closed != null -> "${if (closed.ending == "dropped") "Dropped" else "Done"}${if (closed.proof == "owner") " on your word" else ""} · ${clock.nearMoment(closed.at, now)}"
    lifecycle != "closing" && status == "stuck" && requestsForOwner.isNotEmpty() && control == "life" -> "Life can continue once you answer."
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

/** A step's quote, when it says more than the step. */
val Matter.Step.said: String? get() = quote.trim().takeIf { it.isNotEmpty() && it != text.trim() }

val Matter.Step.about: String get() = listOfNotNull(day, with?.name, `when`).filter { it.isNotEmpty() }.joinToString(" · ")

fun Matter.Source.about(clock: HisClock, now: Instant): String =
    listOfNotNull(channel?.replaceFirstChar(Char::uppercase), clock.nearMoment(at, now)).joinToString(" · ")
