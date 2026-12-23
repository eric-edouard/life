package com.ericedouard.life.pendant

import android.content.SharedPreferences
import androidx.core.content.edit
import com.ericedouard.life.settings.PhoneSettings

/** What he is told about his Omi when the app isn't open, in the iPhone's words (`PhoneCopy.IncidentNotification`). An Omi
 * never says it paused or stopped, so those alerts of the iPhone's are the Limitless Pendant's alone. */
enum class PendantAlert(val title: String, val body: String) {
    CantSave("Can’t save recordings on this phone", "Free some space on this phone, then open Life."),
    PendantStorageLow("Pendant storage almost full", "Keep it near your phone so it can sync."),
    PhoneStorageLow("Phone storage almost full", "Life needs space to save new recordings."),
    NoContact("No sync with your Pendant for a day", "Recordings stay on the Pendant until it syncs. Open Life near your Pendant."),
    BatteryLow("Pendant battery low", "Charge it soon. It stops recording when the battery runs out."),
    Disconnected("Pendant not answering", "Away from your phone, it keeps recording. With you, turn it off and on. It keeps every recording."),
    Reconnected("Pendant reconnected", "Everything it recorded is already on this phone."),
}

interface PendantNotices {
    fun post(alert: PendantAlert, body: String = alert.body)

    fun clear(alert: PendantAlert)

    /** Calls `PendantAlerts.due` in `delayMillis`, whether or not the app still runs then. Replaces an earlier one. */
    fun schedule(alert: PendantAlert, delayMillis: Long)

    fun unschedule(alert: PendantAlert)
}

/**
 * Decides which alerts to post and clear, as the iPhone's `IncidentReducer` and `PendantChangeReducer` do: each once, gone
 * only on proof that its problem is over or was the phone's, never because nothing is known. What was told is kept, so a restart tells
 * nothing twice.
 */
class PendantAlerts(
    private val prefs: SharedPreferences,
    private val notices: PendantNotices,
    private val isSyncOn: () -> Boolean,
    private val now: () -> Long = System::currentTimeMillis,
    private val settings: () -> PhoneSettings,
) {
    /** Asked under the lock by all that can tell him something: what was under way when he turned sync off says nothing after
     * `forget`. A pendant he paused (C32) will be asked about here too. */
    private fun mayTell() = isSyncOn()

    private var told: Set<String>
        get() = prefs.getStringSet("pendantTold", null).orEmpty()
        set(value) = prefs.edit(commit = true) { putStringSet("pendantTold", value) }

    /** The contact the day without one counts from; 0 before any. */
    private var contactAt: Long
        get() = prefs.getLong("pendantContactAt", 0)
        set(value) = prefs.edit(commit = true) { putLong("pendantContactAt", value) }

    /** Whether it answered since Bluetooth or sync was last on: one never met isn't missed. */
    private var isMet: Boolean
        get() = prefs.getBoolean("pendantMet", false)
        set(value) = prefs.edit(commit = true) { putBoolean("pendantMet", value) }

    /** Whether the phone waits for it to connect right now. Never kept: a phone that restarted isn't looking yet. */
    private var isLooking = false

    /** The pendant answers, with `left` records still on it. */
    @Synchronized fun answered(left: Long) {
        if (!mayTell()) return
        val sinceContact = now() - contactAt
        if (sinceContact >= CONTACT_STEP_MILLIS || sinceContact < 0) {
            contactAt = now()
            clear(PendantAlert.NoContact)
            notices.schedule(PendantAlert.NoContact, NO_CONTACT_MILLIS)
        }
        if (!isMet) isMet = true
        if (PendantAlert.Disconnected.name !in told) return
        clear(PendantAlert.Disconnected)
        // News, not a problem: nothing clears it but the next loss.
        if (left > 0) notices.post(PendantAlert.Reconnected, "Copying $left records from it now.") else notices.post(PendantAlert.Reconnected)
    }

    /** `connect` waits for the pendant: 10 minutes of that is a pendant that doesn't answer. The phone's own pauses, a
     * failed copy or a full phone never count. */
    suspend fun <T> whileLooking(connect: suspend () -> T): T {
        look()
        try {
            return connect()
        } finally {
            stopLooking()
        }
    }

    @Synchronized private fun look() {
        if (!mayTell() || !isMet || PendantAlert.Disconnected.name in told) return
        isLooking = true
        notices.schedule(PendantAlert.Disconnected, DISCONNECTED_MILLIS)
    }

    @Synchronized private fun stopLooking() {
        if (!isLooking) return
        isLooking = false
        notices.unschedule(PendantAlert.Disconnected)
    }

    /** Bluetooth is off, or Nearby devices was taken back: the phone's side, which the screen says. */
    @Synchronized fun phoneLetGo() {
        if (isMet) isMet = false
        stopLooking()
        if (PendantAlert.Disconnected.name in told) clear(PendantAlert.Disconnected)
    }

    /** He turned sync off: nothing here is his to fix any more. */
    @Synchronized fun forget() {
        PendantAlert.entries.forEach {
            notices.unschedule(it)
            notices.clear(it)
        }
        told = emptySet()
        contactAt = 0
        isMet = false
        isLooking = false
    }

    /** A copy ended with `free` of the pendant's storage (0 to 1) left. Said after the copy: a full one just emptied is no problem. */
    @Synchronized fun pendantStorage(free: Double) {
        // His setting is the percentage used; 0 is off.
        val used = settings().pendantStorageWarning ?: STORAGE_WARNING
        val low = 100 - used
        settle(PendantAlert.PendantStorageLow, isActive = used > 0 && free * 100 < low, isOver = used == 0 || free * 100 >= low + REARM_MARGIN)
    }

    @Synchronized fun phoneStorage(freeBytes: Long) =
        settle(PendantAlert.PhoneStorageLow, isActive = freeBytes < 1L shl 30, isOver = freeBytes >= 2L shl 30)

    /** `isCharging` null: the pendant didn't say. */
    @Synchronized fun battery(percent: Int, isCharging: Boolean?) {
        val low = settings().pendantBatteryWarning ?: BATTERY_WARNING
        val isOver = low == 0 || isCharging == true || percent >= low + REARM_MARGIN
        settle(PendantAlert.BatteryLow, isActive = !isOver && percent <= low, isOver)
    }

    /** A copy was stored whole, or the phone couldn't store it. */
    @Synchronized fun saved(worked: Boolean) = settle(PendantAlert.CantSave, isActive = !worked, isOver = worked)

    /** A scheduled alert's time came: said only if it is still true. */
    @Synchronized fun due(alert: PendantAlert) {
        val isTrue = when (alert) {
            PendantAlert.NoContact -> contactAt > 0 && now() - contactAt >= NO_CONTACT_MILLIS - CONTACT_STEP_MILLIS
            PendantAlert.Disconnected -> isLooking
            else -> false
        }
        if (isTrue) settle(alert, isActive = true, isOver = false)
    }

    private fun settle(alert: PendantAlert, isActive: Boolean, isOver: Boolean) {
        if (!mayTell()) return
        if (isActive && alert.name !in told) {
            told += alert.name
            if (alert == PendantAlert.Disconnected) notices.clear(PendantAlert.Reconnected)
            notices.post(alert)
        } else if (isOver && alert.name in told) clear(alert)
    }

    private fun clear(alert: PendantAlert) {
        told -= alert.name
        notices.clear(alert)
    }

    companion object {
        /** The levels until he picks his own in Settings, as on the iPhone. */
        private const val BATTERY_WARNING = 20
        private const val STORAGE_WARNING = 90

        /** Points above a level that count as recovered, so a reading hovering on it warns once. */
        private const val REARM_MARGIN = 10

        const val DISCONNECTED_MILLIS = 10 * 60_000L
        const val NO_CONTACT_MILLIS = 24 * 3_600_000L

        /** The day without contact is counted anew at most this often, so it may end this much early. */
        const val CONTACT_STEP_MILLIS = 15 * 60_000L
    }
}
