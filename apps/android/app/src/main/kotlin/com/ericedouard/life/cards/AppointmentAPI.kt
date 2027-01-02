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
import com.ericedouard.life.answers.Appointment
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.connector.failingAsLifeError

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
