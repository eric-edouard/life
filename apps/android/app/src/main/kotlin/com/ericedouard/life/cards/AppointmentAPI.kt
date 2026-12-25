package com.ericedouard.life.cards

import com.ericedouard.life.answers.Party
import com.ericedouard.life.answers.WireInstant
import com.ericedouard.life.answers.WireWord
import com.ericedouard.life.answers.WireWordReader
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter
import java.util.Locale
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.connector.failingAsLifeError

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

/** Result of `remove_or_restore_life_appointment` (`AppointmentChange` in `Appointment.swift`). */
@Serializable data class AppointmentChange(
    val result: Result = Result.UNKNOWN,
    val reason: String? = null,
) {
    @Serializable(with = Result.Reader::class)
    enum class Result(override val wire: String) : WireWord {
        REMOVED("removed"), RESTORED("restored"), FAILED("failed"), UNKNOWN("unknown");

        object Reader : WireWordReader<Result>("AppointmentChange.Result", entries, UNKNOWN)
    }

    companion object {
        /** Verifies Life confirmed the exact requested act (`restore` or `remove`); else throws `LifeError.Failed`. */
        fun checked(text: String, isOn: Boolean): AppointmentChange {
            val change = runCatching { LifeAPI.json.decodeFromString<AppointmentChange>(text) }.getOrNull()
            val expected = if (isOn) Result.RESTORED else Result.REMOVED
            if (change?.result != expected) {
                throw LifeError.Failed(change?.reason ?: "Life did not say it was done.")
            }
            return change
        }
    }
}

/** Reads one appointment Life added by its `appointment` id or `pushId`. */
suspend fun LifeAPI.readAppointment(appointment: String? = null, pushId: String? = null): Appointment {
    val reply = call(
        "read_life_calendar_appointment",
        buildJsonObject {
            appointment?.let { put("appointment", it) }
            pushId?.let { put("pushId", it) }
        },
    )
    return withContext(Dispatchers.Default) {
        failingAsLifeError { LifeAPI.json.decodeFromString<Appointment>(reply) }
    }
}

/** Removes (`isOn = false`) or restores (`isOn = true`) a calendar appointment Life added. */
suspend fun LifeAPI.setAppointmentKept(appointment: String, isOn: Boolean): AppointmentChange {
    val reply = call(
        "remove_or_restore_life_appointment",
        buildJsonObject {
            put("action", if (isOn) "restore" else "remove")
            put("appointment", appointment)
        },
        isChange = true,
    )
    return AppointmentChange.checked(reply, isOn)
}
