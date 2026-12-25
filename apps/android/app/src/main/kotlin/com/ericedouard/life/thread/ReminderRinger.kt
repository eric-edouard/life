package com.ericedouard.life.thread

import android.content.SharedPreferences
import androidx.core.content.edit
import com.ericedouard.life.connector.HeldRing
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.connector.PhoneRing
import com.ericedouard.life.connector.PhoneRinging
import com.ericedouard.life.connector.PhoneRings
import com.ericedouard.life.connector.Reminder
import com.ericedouard.life.connector.ReminderAnswer
import com.ericedouard.life.connector.ReminderAnswered
import java.time.Duration
import java.time.Instant
import java.time.ZoneId
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json

/** Scheduler seam (`AlarmManager` in production, fake in unit tests). */
interface RingAlarmScheduler {
    /** Whether `SCHEDULE_EXACT_ALARM` is currently granted (`AlarmManager.canScheduleExactAlarms()`). */
    fun canScheduleExact(): Boolean

    /** Schedules `ring` at `at`. When `exact == false`, falls back to `setAndAllowWhileIdle` and MUST NOT be reported held. */
    fun schedule(ring: LocalRing, at: Instant, exact: Boolean): Boolean

    /** Cancels pending alarms by their `LocalRing.identifier` (or `alarmId` tracked inside the scheduler). */
    fun cancel(identifiers: Set<String>)

    /** Stops the audio/vibration of currently sounding alarms without removing a repeating schedule. */
    fun silence(identifiers: Set<String>)

    /** Clears delivered notifications for `reminders`. */
    fun removeDelivered(reminders: Set<String>)

    /** Clears every delivered reminder notification made by this phone. */
    fun removeAllDelivered()
}

/** Notification/exact-alarm permission seam. */
interface RingPermission {
    fun isNotificationsAllowed(): Boolean
}

/** Connector seam used by `ReminderRinger`. */
interface ReminderRingingAPI {
    suspend fun ringing(request: PhoneRinging): PhoneRings
    suspend fun answerReminder(answer: ReminderAnswer): ReminderAnswered
}

/**
 * Credential-encrypted persistence for `ReminderRinger`.
 * Private reminder words NEVER enter device-protected storage; due rings after reboot wait for `ACTION_USER_UNLOCKED`.
 * `plan`, `past`, `held` and `warnedInexact` are listed in `PairingStore.OF_PAIRING`.
 * `queue` is deliberately NOT in `OF_PAIRING`, so unsent Done/Later survive re-pairing and reach the next computer.
 */
class ReminderRingerStore(private val prefs: SharedPreferences) {
    @Serializable
    data class HeldMeta(
        val reminderId: String,
        val identifier: String,
        val alarmId: String,
        val atMillis: Long,
        val exact: Boolean,
        val isAlarm: Boolean,
        val isSounding: Boolean = false,
    )

    var plan: List<PhoneRing>
        get() = decodeList(PLAN_KEY)
        set(value) = encode(PLAN_KEY, value)

    var past: List<PhoneRing>
        get() = decodeList(PAST_KEY)
        set(value) = encode(PAST_KEY, value)

    /** Kept in memory too so `forget()` still cancels scheduled alarms after `PairingStore.OF_PAIRING` wiped `prefs`. */
    @Volatile var knownAlarmIds: Set<String> = held.keys
        private set

    var held: Map<String, HeldMeta>
        get() = prefs.getString(ALARMS_KEY, null)?.let { runCatching { Json.decodeFromString<Map<String, HeldMeta>>(it) }.getOrNull() }.orEmpty()
        set(value) {
            prefs.edit(commit = true) {
                if (value.isEmpty()) remove(ALARMS_KEY) else putString(ALARMS_KEY, Json.encodeToString(value))
            }
            knownAlarmIds = value.keys
        }

    var queue: List<ReminderAnswer>
        get() = decodeList(QUEUE_KEY)
        set(value) = encode(QUEUE_KEY, value)

    var warnedInexact: Boolean
        get() = prefs.getBoolean(WARNED_INEXACT_KEY, false)
        set(value) = prefs.edit(commit = true) { putBoolean(WARNED_INEXACT_KEY, value) }

    fun clearPairingData() {
        prefs.edit(commit = true) {
            remove(PLAN_KEY)
            remove(PAST_KEY)
            remove(ALARMS_KEY)
            remove(WARNED_INEXACT_KEY)
        }
        knownAlarmIds = emptySet()
    }

    private inline fun <reified T> decodeList(key: String): List<T> =
        prefs.getString(key, null)?.let { runCatching { Json.decodeFromString<List<T>>(it) }.getOrNull() }.orEmpty()

    private inline fun <reified T> encode(key: String, value: List<T>) = prefs.edit(commit = true) {
        if (value.isEmpty()) remove(key) else putString(key, Json.encodeToString(value))
    }

    companion object {
        const val PLAN_KEY = "reminderPlanToSet"
        const val PAST_KEY = "reminderPlan"
        const val ALARMS_KEY = "reminderAlarms"
        const val WARNED_INEXACT_KEY = "reminderWarnedInexact"
        /** Deliberately excluded from `PairingStore.OF_PAIRING`: unsent answers outlive the pairing. */
        const val QUEUE_KEY = "reminderAnswers"
    }
}

/**
 * Self-ringing reminder engine for Android (port of Swift `ReminderRinger.swift`, Order T3a).
 *
 * Invariants:
 * - Only rings scheduled with `exact == true` (`SCHEDULE_EXACT_ALARM` granted) are reported in `PhoneRinging.held`.
 * - Missing `SCHEDULE_EXACT_ALARM` falls back to inexact `setAndAllowWhileIdle`, warns once, and reports `isAlarmRefused = true`.
 * - Done and Later are persisted in `store.queue` before network calls and survive re-pairing until Life hears each once.
 * - `forget()` and `NotPaired` cancel every alarm and clear `plan`/`past`/`held`, never dropping `queue`.
 * - A ring sounded locally calls `markTold(reminder)` **before** sounding so `Told.ringsOf` never posts a duplicate.
 */
class ReminderRinger(
    private val api: ReminderRingingAPI,
    private val scheduler: RingAlarmScheduler,
    private val permission: RingPermission,
    private val store: ReminderRingerStore,
    private val markTold: (pairingId: String, reminder: Reminder) -> Unit = { _, _ -> },
    private val onInexactFallbackOnce: () -> Unit = {},
    private val onPromptExactAlarm: () -> Unit = {},
) {
    private val lock = Mutex()
    private var lastAnswered = mutableMapOf<String, Result<ReminderAnswered>>()
    private var promptedExactAlarm = false

    /** Full sync with Life: flushes queued answers, fetches plan, schedules rings, and reports exact held rings. */
    suspend fun sync(
        pairing: RingPairing?,
        pushToken: String? = null,
        now: Instant = Instant.now(),
        zone: ZoneId = ZoneId.systemDefault(),
    ) {
        if (pairing == null) return
        lock.withLock {
            try {
                replan(pairing, pushToken, now, zone)
            } catch (e: LifeError) {
                if (e is LifeError.NotPaired) clearLocked() else resetKeptLocked(pairing, now, zone)
            }
        }
    }

    /** Re-evaluates `canScheduleExact()` and timezone from kept plan (start, restart, update, time/zone change, grant). */
    suspend fun onEnvironmentChanged(
        pairing: RingPairing?,
        pushToken: String? = null,
        now: Instant = Instant.now(),
        zone: ZoneId = ZoneId.systemDefault(),
    ) {
        if (pairing == null) return
        if (scheduler.canScheduleExact() && store.warnedInexact) {
            store.warnedInexact = false
        }
        sync(pairing, pushToken, now, zone)
    }

    /** Pairing ended: cancels all rings and drops pairing plan data; preserves unsent Done/Later queue. */
    suspend fun forget() = lock.withLock { clearLocked() }

    /**
     * Marks a locally fired ring told under `(id, revision, ring)` **before** sounding.
     * Returns false if `pairingId` does not match the ring's issuing pairing (unpaired phone rings nothing).
     */
    fun onRingFired(
        ring: LocalRing,
        currentPairingId: String?,
        now: Instant = Instant.now(),
        zone: ZoneId = ZoneId.systemDefault(),
    ): Boolean {
        if (currentPairingId == null || currentPairingId != ring.pairingId) return false
        markTold(ring.pairingId, ring.toReminder())
        val current = store.held.toMutableMap()
        val meta = current[ring.identifier]
        if (meta != null) {
            var nextAtMillis = meta.atMillis
            if (ring.isRepeating) {
                val nextFireAt = ring.fireAt(now, zone)
                val exact = scheduler.canScheduleExact()
                if (nextFireAt != null && scheduler.schedule(ring, nextFireAt, exact)) {
                    nextAtMillis = nextFireAt.toEpochMilli()
                    current[ring.identifier] = meta.copy(atMillis = nextAtMillis, exact = exact, isSounding = true)
                } else {
                    current[ring.identifier] = meta.copy(isSounding = true)
                }
            } else {
                current[ring.identifier] = meta.copy(isSounding = true)
            }
            store.held = current
        }
        return true
    }

    /** Records Done/Later durably at once, updates local alarms immediately, and flushes to Life if reachable. */
    suspend fun answer(
        answer: ReminderAnswer,
        pairing: RingPairing?,
        now: Instant = Instant.now(),
        zone: ZoneId = ZoneId.systemDefault(),
    ): ReminderAnswered? {
        val result: Result<ReminderAnswered>? = lock.withLock {
            lastAnswered.remove(answer.id)
            store.queue = store.queue + answer
            if (pairing != null) {
                applyLocked(answer, pairing, now, zone)
                flushLocked(pairing)
            }
            lastAnswered.remove(answer.id)
        }
        return result?.getOrThrow()
    }

    private fun clearLocked() {
        val ids = store.held.keys + store.knownAlarmIds
        if (ids.isNotEmpty()) {
            scheduler.silence(ids)
            scheduler.cancel(ids)
        }
        scheduler.removeAllDelivered()
        store.clearPairingData()
        lastAnswered.clear()
        promptedExactAlarm = false
    }

    private fun resetKeptLocked(pairing: RingPairing, now: Instant, zone: ZoneId) {
        val kept = store.plan
        if (kept.isEmpty()) return
        val locals = kept.mapNotNull { ring -> LocalRing.of(ring, pairing, now, zone)?.let { ring to it } }
        applyPlanLocked(locals, gone = emptyList(), pairing = pairing, now = now, zone = zone, askExactIfNeeded = false)
    }

    private suspend fun replan(pairing: RingPairing, pushToken: String?, now: Instant, zone: ZoneId) {
        flushLocked(pairing)
        val isAllowed = permission.isNotificationsAllowed()
        val exactAllowed = scheduler.canScheduleExact()
        val reply = api.ringing(
            PhoneRinging(
                isAllowed = isAllowed,
                pushToken = pushToken,
                isAlarmRefused = !exactAllowed,
            ),
        )
        // New local answer arrived while talking to Life: keep it authoritative until next sync.
        if (store.queue.isNotEmpty()) return
        val locals = reply.plan.mapNotNull { ring -> LocalRing.of(ring, pairing, now, zone)?.let { ring to it } }
        val held = applyPlanLocked(
            locals = locals,
            gone = reply.gone,
            pairing = pairing,
            now = now,
            zone = zone,
            askExactIfNeeded = locals.isNotEmpty(),
        )
        scheduler.removeDelivered(reply.gone.toSet())
        val plannedIds = reply.plan.map { it.id }.toSet()
        val left = (store.past + store.plan).filter { it.id !in plannedIds && it.id !in reply.gone }
        store.past = left.associateBy { it.id }.values.toList()
        store.plan = reply.plan
        api.ringing(
            PhoneRinging(
                isAllowed = isAllowed,
                held = held,
                pushToken = pushToken,
                isAlarmRefused = !scheduler.canScheduleExact(),
            ),
        )
    }

    private fun applyPlanLocked(
        locals: List<Pair<PhoneRing, LocalRing>>,
        gone: List<String>,
        pairing: RingPairing,
        now: Instant,
        zone: ZoneId,
        askExactIfNeeded: Boolean,
    ): List<HeldRing> {
        val exact = scheduler.canScheduleExact()
        if (!exact && askExactIfNeeded && !promptedExactAlarm) {
            promptedExactAlarm = true
            onPromptExactAlarm()
        }
        val oldPlan = store.plan
        val oldHeld = store.held
        val goneSet = gone.toSet()

        // Keep rings due within 60 seconds unless replaced by a future ring for the same reminder/time.
        val imminent = oldPlan.filter { old ->
            if (old.repeat != null || old.id in goneSet) return@filter false
            val oldAt = LocalRing.parseInstant(old.at) ?: return@filter false
            if (kotlin.math.abs(Duration.between(oldAt, now).seconds) >= IMMINENT_SECONDS) return@filter false
            locals.none { (next, local) ->
                next.id == old.id && next.at == old.at && local.oneShotInstant(zone)?.isAfter(now) == true
            }
        }.mapNotNull { LocalRing.of(it, pairing, now, zone) }
        val imminentIds = imminent.map { it.identifier }.toSet()

        // Keep sounding alarms unless their reminder was deleted (`gone`).
        val soundingIds = oldHeld.filterValues { it.isSounding && it.reminderId !in goneSet }.keys
        val wantedIds = locals.map { it.second.identifier }.toSet()
        val wantedReminderIds = locals.map { it.second.reminderId }.toSet()
        val stayingIds = wantedIds + imminentIds + soundingIds

        // Cancel stale rings that are NOT moving to a new time for the same reminder.
        val stale = oldHeld.keys - stayingIds
        val moved = stale.filter { id ->
            val meta = oldHeld[id] ?: return@filter false
            meta.reminderId in wantedReminderIds && meta.identifier !in wantedIds
        }.toSet()
        val cancelNow = stale - moved
        if (cancelNow.isNotEmpty()) {
            scheduler.silence(cancelNow.filter { oldHeld[it]?.reminderId in goneSet }.toSet())
            scheduler.cancel(cancelNow)
        }

        val newHeld = linkedMapOf<String, ReminderRingerStore.HeldMeta>()
        val heldForServer = mutableListOf<HeldRing>()
        var usedInexact = false

        // Keep preserved sounding/imminent metadata.
        for (id in soundingIds + imminentIds) {
            oldHeld[id]?.let { newHeld[id] = it }
        }

        for ((planned, ring) in locals) {
            val fireAt = ring.fireAt(now, zone) ?: continue
            val existing = oldHeld[ring.identifier]
            val oneShot = ring.oneShotInstant(zone)

            // Same daily/minute repeat still pending in the future at the expected instant: leave it untouched.
            val isSamePendingRepeat = ring.isRepeating && existing != null &&
                existing.alarmId == ring.alarmId && existing.exact == exact &&
                when (ring.trigger) {
                    is LocalRing.Trigger.Daily -> existing.atMillis == fireAt.toEpochMilli() && existing.atMillis > now.toEpochMilli()
                    LocalRing.Trigger.EveryMinute -> existing.atMillis > now.toEpochMilli()
                    else -> false
                }
            if (isSamePendingRepeat) {
                newHeld[ring.identifier] = existing
                if (exact) heldForServer += HeldRing(planned, asAlarm = ring.isAlarm)
                continue
            }

            // One-shot ring already sounding or passed within last minute: never re-set (would sound twice).
            if (oneShot != null && !oneShot.isAfter(now)) {
                if (ring.identifier in imminentIds && existing != null) {
                    newHeld[ring.identifier] = existing
                    if (existing.exact) heldForServer += HeldRing(planned, asAlarm = ring.isAlarm)
                }
                continue
            }

            // Same non-repeating alarm already scheduled identically: keep it without resetting.
            if (!ring.isRepeating && existing != null && existing.alarmId == ring.alarmId && existing.exact == exact) {
                newHeld[ring.identifier] = existing
                if (exact) heldForServer += HeldRing(planned, asAlarm = ring.isAlarm)
                continue
            }

            if (scheduler.schedule(ring, fireAt, exact)) {
                newHeld[ring.identifier] = ReminderRingerStore.HeldMeta(
                    reminderId = ring.reminderId,
                    identifier = ring.identifier,
                    alarmId = ring.alarmId,
                    atMillis = fireAt.toEpochMilli(),
                    exact = exact,
                    isAlarm = ring.isAlarm,
                    isSounding = existing?.isSounding == true,
                )
                // Only exact alarms are reported held; inexact fallback is NEVER reported held.
                if (exact) {
                    heldForServer += HeldRing(planned, asAlarm = ring.isAlarm)
                } else {
                    usedInexact = true
                }
            }
        }

        // Remove moved old alarms ONLY after replacements were scheduled (never leave the user with neither).
        if (moved.isNotEmpty()) {
            scheduler.cancel(moved)
        }

        if (usedInexact && !store.warnedInexact) {
            store.warnedInexact = true
            onInexactFallbackOnce()
        }

        store.held = newHeld
        return heldForServer
    }

    private fun applyLocked(answer: ReminderAnswer, pairing: RingPairing, now: Instant, zone: ZoneId) {
        val targetDue = answer.due?.let(LocalRing::parseInstant)
        val answered = (store.plan + store.past).filter { ring ->
            if (ring.id != answer.id || ring.repeat != null) return@filter false
            val ringDue = LocalRing.parseInstant(ring.due) ?: return@filter false
            if (targetDue != null) {
                kotlin.math.abs(Duration.between(ringDue, targetDue).seconds) < IMMINENT_SECONDS
            } else {
                Duration.between(now, ringDue).seconds < IMMINENT_SECONDS
            }
        }
        val goneIdentifiers = answered.mapNotNull { LocalRing.of(it, pairing, now, zone)?.identifier }.toSet()
        if (goneIdentifiers.isNotEmpty()) {
            scheduler.silence(goneIdentifiers)
            scheduler.cancel(goneIdentifiers)
        }
        val held = store.held.toMutableMap()
        goneIdentifiers.forEach { held.remove(it) }
        // Daily repeating alarm sounding now: silence it, keep tomorrow's schedule intact.
        val dailySounding = held.filterValues { it.reminderId == answer.id && it.isSounding }.keys
        if (dailySounding.isNotEmpty()) {
            scheduler.silence(dailySounding)
            dailySounding.forEach { id -> held[id]?.let { held[id] = it.copy(isSounding = false) } }
        }
        store.held = held

        val last = (store.plan + store.past).firstOrNull { it.id == answer.id }
        store.plan = store.plan.filterNot { it in answered }
        val answeredIds = answered.map { it.id }.toSet()
        store.past = store.past.filterNot { it.id in answeredIds } + answered

        if (answer.answer != ReminderAnswer.Word.LATER || answer.at == null || last == null) return
        val snoozed = last.later(answer.at)
        val local = LocalRing.of(snoozed, pairing, now, zone) ?: return
        val fireAt = local.fireAt(now, zone) ?: return
        store.plan = store.plan + snoozed
        val exact = scheduler.canScheduleExact()
        if (scheduler.schedule(local, fireAt, exact)) {
            val updated = store.held.toMutableMap()
            updated[local.identifier] = ReminderRingerStore.HeldMeta(
                reminderId = local.reminderId,
                identifier = local.identifier,
                alarmId = local.alarmId,
                atMillis = fireAt.toEpochMilli(),
                exact = exact,
                isAlarm = local.isAlarm,
            )
            store.held = updated
        }
    }

    private suspend fun flushLocked(pairing: RingPairing) {
        while (true) {
            val next = store.queue.firstOrNull() ?: return
            try {
                lastAnswered[next.id] = Result.success(api.answerReminder(next))
            } catch (e: LifeError) {
                if (e is LifeError.Refused) {
                    lastAnswered[next.id] = Result.failure(e)
                } else {
                    return
                }
            }
            store.queue = store.queue.dropWhile { it == next }
        }
    }

    companion object {
        private const val IMMINENT_SECONDS = 60L
        const val LOCKED_BOOT_NOTICE = "Reminders due while your phone was locked sound once you unlock."
        const val INEXACT_FALLBACK_NOTICE = "Without exact alarm access, reminders may ring late."
    }
}
