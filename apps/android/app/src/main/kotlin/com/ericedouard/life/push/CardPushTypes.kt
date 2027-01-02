package com.ericedouard.life.push

import android.app.NotificationChannel
import android.app.NotificationManager
import com.ericedouard.life.answers.DraftReadyNotification
import com.ericedouard.life.answers.Party
import com.ericedouard.life.answers.PushLevel
import com.ericedouard.life.answers.RequestThreadItem
import com.ericedouard.life.answers.SaidOutcome
import com.ericedouard.life.answers.WireInstant
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter
import java.util.Locale
import kotlinx.serialization.Serializable

/** The cards' notifications on this phone (`SystemCardNotices`), one per card. */
interface CardNotices {
    /** The card as it is now, in its own place. `alerts`: it makes its sound, or pops up. */
    fun post(ask: RequestThreadItem, alerts: Boolean)

    /** What his answer from it did, quietly in its place: it answers nothing more. `isUnderWay`: it says only that the answer left. */
    fun say(ref: String, outcome: SaidOutcome, isUnderWay: Boolean = false)

    /** The version of each card a notification still asks, by the card's ref, or `UNDER_WAY`: never one that says an outcome. */
    fun asking(): Map<String, String>

    /** The draft-ready digest kept on the active notification for `ref`, if it was posted as a draft-ready notice. */
    fun draftReadyKept(ref: String): DraftReadyNotification.Kept? = null

    /** Takes down those of `refs`, together: what heads their stack goes with the last of it. */
    fun remove(refs: Set<String>)

    /** A push says the cards of these push ids are answered or withdrawn: those that still ask go. */
    fun removePushed(pushIds: Set<String>)

    /** Takes all of them down. */
    fun clear()

    companion object {
        /** In a version's place: his answer left, and the phone ended the app before it heard how it went. */
        const val UNDER_WAY = ""
    }
}

/** One per loudness, so each is his to change in Android's settings, Do Not Disturb included. */
internal fun cardChannel(manager: NotificationManager, level: PushLevel): String {
    val (name, importance) = when (level) {
        PushLevel.NONE, PushLevel.PASSIVE -> "Needs you, quietly" to NotificationManager.IMPORTANCE_LOW
        PushLevel.ACTIVE -> "Needs you" to NotificationManager.IMPORTANCE_DEFAULT
        PushLevel.TIME_SENSITIVE -> "Needs you now" to NotificationManager.IMPORTANCE_HIGH
    }
    return "card-${level.wire}".also { manager.createNotificationChannel(NotificationChannel(it, name, importance)) }
}

/**
 * An appointment Life added to the owner's calendar (`read_life_calendar_appointment`, `Appointment.swift`).
 * Row A146: open it in Calendar, remove it, or put it back.
 */
@Serializable data class Appointment(
    val appointment: String,
    val pushId: String,
    val title: String,
    /** Instants, or ISO days (`2026-11-21`) when `allDay`; end is exclusive. */
    val startsAt: String,
    val endsAt: String,
    val allDay: Boolean = false,
    val where: String? = null,
    val link: String? = null,
    val from: Source? = null,
    val matterId: String? = null,
    val addedAt: WireInstant? = null,
    val removedAt: WireInstant? = null,
) {
    @Serializable data class Source(
        val at: WireInstant? = null,
        val chat: String,
        val message: String,
        val sender: Party? = null,
        val text: String,
    )

    val isRemoved: Boolean get() = removedAt != null

    /** Start as a UTC instant (all-day uses start of its ISO day in UTC). Null when unparseable. */
    val startInstant: Instant?
        get() = if (allDay) {
            runCatching { LocalDate.parse(startsAt).atStartOfDay(ZoneOffset.UTC).toInstant() }.getOrNull()
        } else {
            runCatching { Instant.parse(startsAt) }.getOrNull()
                ?: runCatching { java.time.OffsetDateTime.parse(startsAt).toInstant() }.getOrNull()
        }

    /** "Dinner with Camille, Fri 20:00", or "Dinner with Camille, Fri" when all day. */
    fun line(zone: ZoneId = ZoneId.systemDefault()): String {
        val start = startInstant ?: return title
        val fmt = DateTimeFormatter.ofPattern(if (allDay) "EEE" else "EEE HH:mm", Locale.ENGLISH)
            .withZone(if (allDay) ZoneOffset.UTC else zone)
        return "$title, ${fmt.format(start)}"
    }

    /** "Fri 20 Nov, 20:00", or "All day, Fri 20 Nov" when all day. */
    fun whenText(zone: ZoneId = ZoneId.systemDefault()): String {
        val start = startInstant ?: return startsAt
        return if (allDay) {
            val fmt = DateTimeFormatter.ofPattern("EEE d MMM", Locale.ENGLISH).withZone(ZoneOffset.UTC)
            "All day, ${fmt.format(start)}"
        } else {
            val fmt = DateTimeFormatter.ofPattern("EEE d MMM, HH:mm", Locale.ENGLISH).withZone(zone)
            fmt.format(start)
        }
    }

    /**
     * Epoch millis to open in the phone's Calendar app. An all-day event opens on its own date's midnight in `zone`
     * (never UTC midnight, which opens the previous day west of UTC).
     */
    fun calendarStartMillis(zone: ZoneId = ZoneId.systemDefault()): Long? {
        if (allDay) {
            val day = runCatching { LocalDate.parse(startsAt) }.getOrNull() ?: return null
            return day.atStartOfDay(zone).toInstant().toEpochMilli()
        }
        return startInstant?.toEpochMilli()
    }
}
