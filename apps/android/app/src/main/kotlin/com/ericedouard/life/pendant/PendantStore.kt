package com.ericedouard.life.pendant

import android.content.SharedPreferences
import androidx.core.content.edit
import kotlinx.coroutines.flow.MutableStateFlow

/**
 * The recorder's side of what the phone keeps: the paired Omi, the flash life, the last record stored and whether sync
 * is on. `status` is what the screens show, kept current by the service.
 */
class PendantStore(private val prefs: SharedPreferences) {
    /** Whether the owner turned sync on: a reboot starts it again only then (`BootReceiver`). Life keeps it too
     * (`phone.androidSyncOn`); this is its copy for a reboot, with no network yet. */
    val isSyncOn: Boolean get() = prefs.getBoolean("syncOn", false)

    /** His switch as he last set it here, until Life has it; null when nothing is owed. */
    val syncOwed: Boolean? get() = if (prefs.contains("syncOwed")) prefs.getBoolean("syncOwed", false) else null

    /** Whether Life ever had this phone's sync switch: until then the phone's own goes up, then Life's wins. */
    val isSyncOnKept: Boolean get() = prefs.getBoolean("syncOnKept", false)

    /** The switch and what Life is owed of it, in one write; `owed` null leaves what is owed as it is. */
    fun setSync(isOn: Boolean, owed: Boolean?) = prefs.edit(commit = true) {
        putBoolean("syncOn", isOn)
        owed?.let { putBoolean("syncOwed", it) }
    }

    /** Life has the switch at `isOn`: that is no longer owed, unless he set it otherwise since. */
    fun syncKept(isOn: Boolean) = prefs.edit(commit = true) {
        if (syncOwed == isOn) remove("syncOwed")
        putBoolean("syncOnKept", true)
    }

    /** The Omi's Bluetooth address, confirmed in Recorder: the service connects to it only. */
    var recorder: String?
        get() = prefs.getString("confirmedRecorder", null)
        set(value) {
            prefs.edit(commit = true) { putString("confirmedRecorder", value) }
            chosen.value = value
        }

    /** `recorder`, as it changes. */
    val chosen = MutableStateFlow(recorder)

    /** When a copy last brought something new: connected alone doesn't mean the Omi records. 0 before the first. */
    var lastRecordAt: Long
        get() = prefs.getLong("lastRecordAt", 0)
        set(value) = prefs.edit(commit = true) { putLong("lastRecordAt", value) }

    /** The ring number of the newest record stored in this flash life; -1 before the first. */
    var lastSeq: Long
        get() = prefs.getLong("lastSeq", -1)
        set(value) = prefs.edit(commit = true) { putLong("lastSeq", value) }

    val lifeBase: Long get() = Band.base(bands.life)

    private var bands: Bands
        get() = prefs.getLong("life", 0).let { Bands(it, maxOf(it, prefs.getLong("bands", 0))) }
        set(value) = prefs.edit(commit = true) {
            putLong("life", value.life)
            putLong("bands", value.highest)
        }

    /** The address of the Omi whose ring the flash life holds; null before the first copy. */
    var lifeOmi: String?
        get() = prefs.getString("lifeOmi", null)
        set(value) = prefs.edit(commit = true) { putString("lifeOmi", value) }

    /** The newest record of the flash life that went to the one source every Omi shared: that source keeps it, also when it is
     * copied again, and what follows goes to the Omi's own. -1 in a life begun since; null until the first copy of this app. */
    var sharedThrough: Long?
        get() = if (prefs.contains("sharedThrough")) prefs.getLong("sharedThrough", -1) else null
        set(value) = prefs.edit(commit = true) { if (value != null) putLong("sharedThrough", value) else remove("sharedThrough") }

    /** The ring id the flash life holds records of, on custody firmware (3.0.24); null before. */
    val ringId: Long? get() = if (prefs.contains("ringId")) prefs.getLong("ringId", 0) else null

    /** A cleared ring restarts its numbers at 0 (and, on custody firmware, takes a new `ringId`): its records go into
     * the next band, so no index is reused. Another Omi's do too: `omi` is the ring's. */
    fun newLife(omi: String, ringId: Long?) {
        val next = bands.newLife()
        prefs.edit(commit = true) {
            putLong("life", next.life)
            putLong("bands", next.highest)
            putLong("lastSeq", -1)
            putString("lifeOmi", omi)
            putLong("sharedThrough", -1)
            if (ringId != null) putLong("ringId", ringId) else remove("ringId")
        }
    }

    /** A fresh band for the pages from a 409 at `conflict` on, and its base (`Bands.rebanded`). */
    fun rebandFrom(conflict: Long): Long = bands.rebanded(conflict).let { (next, base) ->
        bands = next
        base
    }

    var lastUpload: Long
        get() = prefs.getLong("lastUpload", 0)
        set(value) = prefs.edit(commit = true) { putLong("lastUpload", value) }

    val status = MutableStateFlow(PendantStatus(lastUpload = lastUpload.takeIf { it > 0 }))
}

/** What the screens show of the recorder: its state, the last upload, the queue. */
data class PendantStatus(
    val syncing: Boolean = false,
    val recorder: String = "Not seen yet",
    val recorderConnected: Boolean = false,
    val lastUpload: Long? = null,
    val uploadError: String? = null,
    val queued: Long = 0,
)
