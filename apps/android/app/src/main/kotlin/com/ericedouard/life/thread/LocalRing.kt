package com.ericedouard.life.thread

import com.ericedouard.life.connector.PhoneRing
import com.ericedouard.life.connector.Reminder
import java.security.MessageDigest
import java.time.Duration
import java.time.Instant
import java.time.LocalDate
import java.time.LocalDateTime
import java.time.LocalTime
import java.time.OffsetDateTime
import java.time.ZoneId
import kotlinx.serialization.Serializable

/** Pairing stamp attached to a locally scheduled ring so stale alarms never fire after unpair or re-pair. */
data class RingPairing(val pairingId: String, val origin: String, val clientId: String?)

/**
 * Pure local representation of one scheduled reminder alarm/notification (exact port of Swift `LocalRing`).
 * All wall-clock strings are strictly Gregorian (`YYYY-MM-DDTHH:MM`), never affected by device calendar settings.
 */
@Serializable
data class LocalRing(
    val identifier: String,
    val reminderId: String,
    val pushId: String,
    val title: String,
    val body: String,
    val revision: Int,
    val ring: Int,
    val trigger: Trigger,
    val isAlarm: Boolean,
    val afterMillis: Long,
    val dueIso: String,
    val alarmId: String,
    val pairingId: String,
    val origin: String,
    val clientId: String?,
) {
    @Serializable
    sealed interface Trigger {
        @Serializable data object EveryMinute : Trigger
        @Serializable data class Daily(val hour: Int, val minute: Int) : Trigger
        @Serializable data class Wall(val year: Int, val month: Int, val day: Int, val hour: Int, val minute: Int) : Trigger
        @Serializable data class At(val epochMillis: Long) : Trigger
    }

    val isRepeating: Boolean get() = trigger is Trigger.EveryMinute || trigger is Trigger.Daily

    /** Stable Android `PendingIntent` request code derived from `alarmId`. */
    val requestCode: Int get() = alarmId.take(8).toLong(16).toInt()

    /** The instant this ring sounds in `zone` as of `now` (null only for malformed values). */
    fun fireAt(now: Instant, zone: ZoneId): Instant? = when (val t = trigger) {
        Trigger.EveryMinute -> now.plusSeconds(60)
        is Trigger.Daily -> nextDaily(t.hour, t.minute, now, zone)
        is Trigger.Wall -> LocalDateTime.of(t.year, t.month, t.day, t.hour, t.minute).atZone(zone).toInstant()
        is Trigger.At -> Instant.ofEpochMilli(t.epochMillis)
    }

    /** Instant for one-shot rings only; null for repeating rings (`LocalRing.date` parity). */
    fun oneShotInstant(zone: ZoneId): Instant? = when (val t = trigger) {
        Trigger.EveryMinute, is Trigger.Daily -> null
        is Trigger.Wall -> LocalDateTime.of(t.year, t.month, t.day, t.hour, t.minute).atZone(zone).toInstant()
        is Trigger.At -> Instant.ofEpochMilli(t.epochMillis)
    }

    fun toReminder(): Reminder = Reminder(id = reminderId, revision = revision, ring = ring, state = Reminder.State.WAITING, title = title)

    /** The instant the reminder was originally due, computed from when the alarm actually sounded. */
    fun dueAt(delivered: Instant): Instant = delivered.minusMillis(afterMillis)

    companion object {
        const val PREFIX = "reminder."

        fun of(ring: PhoneRing, pairing: RingPairing, now: Instant, zone: ZoneId = ZoneId.systemDefault()): LocalRing? {
            val at = parseInstant(ring.at) ?: return null
            val due = parseInstant(ring.due) ?: return null
            val wall = ring.wall?.let(::parseWall)
            val trigger: Trigger = when (ring.repeat) {
                PhoneRing.Repeat.MINUTE -> Trigger.EveryMinute
                PhoneRing.Repeat.DAY -> {
                    if (wall == null) return null
                    Trigger.Daily(wall.hour, wall.minute)
                }
                null -> wall ?: Trigger.At(at.toEpochMilli())
            }
            val identifier = PREFIX + ring.id + "." + (if (ring.repeat == null) ring.at else "repeat")
            val oneShot = when (trigger) {
                is Trigger.Wall -> LocalDateTime.of(trigger.year, trigger.month, trigger.day, trigger.hour, trigger.minute)
                    .atZone(zone).toInstant()
                is Trigger.At -> Instant.ofEpochMilli(trigger.epochMillis)
                Trigger.EveryMinute, is Trigger.Daily -> null
            }
            val whenKey = when {
                ring.repeat == null -> {
                    val epochSec = oneShot?.epochSecond ?: 0L
                    val isWallClock = trigger is Trigger.Wall && isNextWallTime(trigger, oneShot, now, zone)
                    "${ring.wall ?: ring.at} $epochSec ${!isWallClock}"
                }
                ring.repeat == PhoneRing.Repeat.DAY -> "${ring.wall?.takeLast(5).orEmpty()} ${zone.id}"
                else -> ring.wall?.takeLast(5).orEmpty()
            }
            // Exclude `ring` count so daily alarms keep the same identity across days; include zone-resolved instant
            // so moving timezones (e.g. Paris -> New York) produces a new alarm identity and moves the ring.
            val name = listOf(
                pairing.origin,
                pairing.clientId.orEmpty(),
                identifier,
                ring.title,
                ring.revision.toString(),
                whenKey,
            ).joinToString("\n")
            val digest = MessageDigest.getInstance("SHA-256").digest(name.encodeToByteArray())
            val alarmId = digest.take(16).joinToString("") { "%02x".format(it) }
            return LocalRing(
                identifier = identifier,
                reminderId = ring.id,
                pushId = ring.pushId,
                title = ring.title,
                body = ring.line.orEmpty(),
                revision = ring.revision,
                ring = ring.ring,
                trigger = trigger,
                isAlarm = ring.alarm == true,
                afterMillis = Duration.between(due, at).toMillis(),
                dueIso = ring.due,
                alarmId = alarmId,
                pairingId = pairing.pairingId,
                origin = pairing.origin,
                clientId = pairing.clientId,
            )
        }

        internal fun parseInstant(raw: String): Instant? =
            runCatching { Instant.parse(raw) }.getOrNull()
                ?: runCatching { OffsetDateTime.parse(raw).toInstant() }.getOrNull()

        /** Parses strict Gregorian `YYYY-MM-DDTHH:MM` with zero timezone so it always moves with the device zone. */
        internal fun parseWall(raw: String): Trigger.Wall? {
            val parts = raw.split('-', 'T', ':').mapNotNull { it.toIntOrNull() }
            if (parts.size != 5) return null
            val (y, m, d, h, min) = parts
            return runCatching {
                LocalDate.of(y, m, d)
                LocalTime.of(h, min)
                Trigger.Wall(y, m, d, h, min)
            }.getOrNull()
        }

        private fun isNextWallTime(wall: Trigger.Wall, resolved: Instant?, now: Instant, zone: ZoneId): Boolean {
            if (resolved == null) return false
            if (!resolved.isAfter(now)) return true
            return nextDaily(wall.hour, wall.minute, now, zone) == resolved
        }

        private fun nextDaily(hour: Int, minute: Int, now: Instant, zone: ZoneId): Instant {
            val localNow = now.atZone(zone)
            val today = localNow.toLocalDate().atTime(hour, minute).atZone(zone).toInstant()
            return if (today.isAfter(now)) today else localNow.toLocalDate().plusDays(1).atTime(hour, minute).atZone(zone).toInstant()
        }
    }
}
