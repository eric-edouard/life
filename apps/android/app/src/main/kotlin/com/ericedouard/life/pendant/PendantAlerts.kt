package com.ericedouard.life.pendant

import com.ericedouard.life.connector.PendantThresholds

import android.content.SharedPreferences
import androidx.core.content.edit

/** What he is told about his pendant when the app isn't open, in the iPhone's words (`PhoneCopy.IncidentNotification`). An Omi
 * never says it paused or stopped: the last four are the Limitless Pendant's alone. */
enum class PendantAlert(val title: String, val body: String) {
    CantSave("Can’t save recordings on this phone", "Free some space on this phone, then open Life."),
    PendantStorageLow("Pendant storage is low", "Keep it near your phone so it can sync."),
    PhoneStorageLow("Phone storage almost full", "Life needs space to save new recordings."),
    StorageNotReady("Your Omi may not be recording", "Its storage didn’t answer. Turn the Omi off and on."),
    NoContact("No sync with your Pendant for a day", "Open Life near your Pendant so it can sync."),
    BatteryLow("Pendant battery low", "Charge it soon. It stops recording when the battery runs out."),
    Disconnected("Pendant not answering", "Bring it near your phone."),
    Reconnected("Pendant reconnected", "It had nothing new to copy."),
    RecordingStopped("Pendant stopped recording", "It reported it isn’t recording, and you didn’t pause it."),
    RecordingUnconfirmed("Pause or resume not confirmed", "Your Pendant never said it did it. Open Life to try again."),
    RecordingPaused("Recording paused on your Pendant", "It reported it isn’t recording. Hold its button about 2 s to resume."),
    RecordingResumed("Recording resumed on your Pendant", "It reported it’s recording again."),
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
    /** Sync is on, for a pendant he has. */
    private val isFollowed: () -> Boolean,
    private val kind: () -> PendantKind,
    private val now: () -> Long = System::currentTimeMillis,
    private val settings: () -> PendantThresholds,
) {
    /** Asked under the lock by all that can tell him something: what was under way when he turned sync off, or forgot the pendant, says nothing after
     * `forget`. */
    private fun mayTell() = isFollowed()

    private var told: Set<String>
        get() = prefs.getStringSet("pendantTold", null).orEmpty()
        set(value) = prefs.edit(commit = true) { putStringSet("pendantTold", value) }

    /** What the day without a copy counts from: the last one, or its first answer; 0 before any. */
    private var contactAt: Long
        get() = prefs.getLong("pendantContactAt", 0)
        set(value) = prefs.edit(commit = true) { putLong("pendantContactAt", value) }

    /** Whether it answered since Bluetooth or sync was last on: one never met isn't missed. */
    private var isMet: Boolean
        get() = prefs.getBoolean("pendantMet", false)
        set(value) = prefs.edit(commit = true) { putBoolean("pendantMet", value) }

    /** Whether it recorded, as it last said; null before it did. */
    private var wasRecording: Boolean?
        get() = if (prefs.contains("pendantRecording")) prefs.getBoolean("pendantRecording", false) else null
        set(value) = prefs.edit(commit = true) { if (value != null) putBoolean("pendantRecording", value) else remove("pendantRecording") }

    /** Whether the pendant stopped by itself and hasn't resumed or been paused by the owner since: kept across `syncOff()`
     * so turning sync off and on never turns a self-stop into a quiet owner pause. */
    private var stoppedByItself: Boolean
        get() = prefs.getBoolean("pendantStoppedByItself", false)
        set(value) = prefs.edit(commit = true) { putBoolean("pendantStoppedByItself", value) }

    /** Recording is off, and not because it stopped by itself: his choice. Nothing it could lose or miss is news, however long. */
    private val isPaused get() = wasRecording == false && !stoppedByItself && PendantAlert.RecordingStopped.name !in told

    /** Whether the pendant's recording is off, as it last said, however it went off. An Omi never says. */
    val saysPaused get() = wasRecording == false

    /** `isHis`: he asked for it in the app, where he sees it. `hasStopped`: it stopped and nobody asked it to. */
    @Synchronized fun recording(state: RecordingState, isHis: Boolean, hasStopped: Boolean) {
        if (!mayTell()) return
        val isOn = when (state) { is RecordingState.Recording -> true; is RecordingState.Paused -> false; else -> null }
        if (hasStopped) stoppedByItself = true
        else if (isOn == true || isHis) stoppedByItself = false
        settle(PendantAlert.RecordingStopped, isActive = hasStopped, isOver = isOn == true)
        settle(PendantAlert.RecordingUnconfirmed, isActive = state is RecordingState.Failed, isOver = isOn != null)
        if (isOn == null || isOn == wasRecording) return
        val isNews = wasRecording != null && !isHis && !hasStopped
        wasRecording = isOn
        clearIfTold(if (isOn) PendantAlert.RecordingPaused else PendantAlert.RecordingResumed)
        if (isNews) settle(if (isOn) PendantAlert.RecordingResumed else PendantAlert.RecordingPaused, isActive = true, isOver = false)
    }

    /** Since when the phone waits for it to connect; null when it doesn't. Never kept: a phone that restarted isn't looking yet. */
    private var lookingSince: Long? = null

    /** Links whose storage didn't answer, since the last time anything was copied. */
    private var storageFailures = 0

    /** The pendant answers, with `left` records still on it. That says nothing yet of whether they can be read (`copied`): it only
     * begins the first day. */
    @Synchronized fun answered(left: Long) {
        if (!mayTell()) return
        if (contactAt == 0L) beginDay()
        if (!isMet) isMet = true
        if (PendantAlert.Disconnected.name !in told) return
        clear(PendantAlert.Disconnected)
        // News, not a problem: nothing clears it but the next loss, or the end of the copy it speaks of.
        if (left > 0) {
            told += PendantAlert.Reconnected.name
            notices.post(PendantAlert.Reconnected, "Copying what it recorded meanwhile.")
        } else notices.post(PendantAlert.Reconnected)
    }

    /** Some of its records were stored here and freed there, or it has none left: it can be read. */
    @Synchronized fun copied() {
        if (!mayTell()) return
        if (now() - contactAt !in 0 until CONTACT_STEP_MILLIS) beginDay()
        storageFailures = 0
        clearIfTold(PendantAlert.StorageNotReady)
    }

    private fun beginDay() {
        contactAt = now()
        clear(PendantAlert.NoContact)
        notices.schedule(PendantAlert.NoContact, NO_CONTACT_MILLIS)
    }

    /** A copy ended, whole or not. */
    @Synchronized fun copyEnded() {
        clearIfTold(PendantAlert.Reconnected)
    }

    /** It connected, and its storage didn't answer: just after a start its card may still be mounting, so said when it lasts. */
    @Synchronized fun storageNotReady() {
        if (++storageFailures < STORAGE_FAILURES) return
        // It is here, and this is what is wrong with it. A day without a copy that ends after this was said is said too, and stays.
        clearIfTold(PendantAlert.Disconnected)
        if (PendantAlert.StorageNotReady.name !in told) clearIfTold(PendantAlert.NoContact)
        settle(PendantAlert.StorageNotReady, isActive = true, isOver = false)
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
        if (!mayTell() || !isMet || isPaused || PendantAlert.Disconnected.name in told) return
        lookingSince = now()
        notices.schedule(PendantAlert.Disconnected, DISCONNECTED_MILLIS)
    }

    @Synchronized private fun stopLooking() {
        if (lookingSince == null) return
        lookingSince = null
        notices.unschedule(PendantAlert.Disconnected)
    }

    /** Bluetooth is off, or Nearby devices was taken back: the phone's side, which the screen says. */
    @Synchronized fun phoneLetGo() {
        if (isMet) isMet = false
        stopLooking()
        clearIfTold(PendantAlert.Disconnected)
    }

    /** He turned sync off: nothing here is his to fix any more, but whether it was paused still holds for the next start,
     * so no place is taken before it answers. */
    @Synchronized fun syncOff() = clearAlerts(forgetRecording = false)

    /** He forgot the pendant, or paired another: nothing here is his to fix any more. */
    @Synchronized fun forget() = clearAlerts(forgetRecording = true)

    private fun clearAlerts(forgetRecording: Boolean) {
        PendantAlert.entries.forEach {
            notices.unschedule(it)
            notices.clear(it)
        }
        // Only a pause of his is kept: a stop by itself would look like one once `told` is empty.
        if (forgetRecording || PendantAlert.RecordingStopped.name in told) wasRecording = null
        if (forgetRecording) stoppedByItself = false
        told = emptySet()
        contactAt = 0
        isMet = false
        lookingSince = null
        storageFailures = 0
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
            // A job left by a process that died may run late, into a look that just began.
            PendantAlert.Disconnected -> lookingSince?.let { now() - it >= DISCONNECTED_MILLIS - EARLY_MILLIS } == true
            else -> false
        }
        // Its storage answers nothing: what it recorded since may not be on it.
        val body = when {
            PendantAlert.StorageNotReady.name in told -> PendantAlert.StorageNotReady.body
            alert == PendantAlert.Disconnected -> "${alert.body} If it’s with you already: ${kind().restart}"
            else -> alert.body
        }
        if (isTrue) settle(alert, isActive = true, isOver = false, body)
    }

    /** He turned a level off: its alert goes now. */
    @Synchronized fun levelsChanged() {
        val off = settings()
        if (off.pendantBatteryWarning == 0) clearIfTold(PendantAlert.BatteryLow)
        if (off.pendantStorageWarning == 0) clearIfTold(PendantAlert.PendantStorageLow)
    }

    private fun clearIfTold(alert: PendantAlert) {
        if (alert.name in told) clear(alert)
    }

    private fun settle(alert: PendantAlert, isActive: Boolean, isOver: Boolean, body: String = alert.body) {
        if (!mayTell()) return
        if (isActive && alert.name !in told && !(isPaused && alert in NOT_WHILE_PAUSED)) {
            told += alert.name
            if (alert in ENDS_RETURN) clear(PendantAlert.Reconnected)
            notices.post(alert, body)
        } else if (isOver && alert.name in told) clear(alert)
    }

    private fun clear(alert: PendantAlert) {
        told -= alert.name
        notices.clear(alert)
    }

    companion object {
        /** The levels until he picks his own in Settings, as on the iPhone. */
        private const val BATTERY_WARNING = 20
        const val STORAGE_WARNING = 90

        /** Points above a level that count as recovered, so a reading hovering on it warns once. */
        private const val REARM_MARGIN = 10

        private val NOT_WHILE_PAUSED = setOf(PendantAlert.NoContact, PendantAlert.Disconnected, PendantAlert.BatteryLow, PendantAlert.PendantStorageLow)

        /** Once one is said, its return is old news. */
        private val ENDS_RETURN = setOf(PendantAlert.Disconnected, PendantAlert.NoContact, PendantAlert.StorageNotReady)

        /** Its card mounts within a few seconds of a start. */
        private const val STORAGE_FAILURES = 3

        /** How much before its time an alert's job may count as on time. */
        private const val EARLY_MILLIS = 60_000L

        const val DISCONNECTED_MILLIS = 10 * 60_000L
        const val NO_CONTACT_MILLIS = 24 * 3_600_000L

        /** The day without a copy is counted anew at most this often, so it may end this much early. */
        const val CONTACT_STEP_MILLIS = 15 * 60_000L
    }
}
