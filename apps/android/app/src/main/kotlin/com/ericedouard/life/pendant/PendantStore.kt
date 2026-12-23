package com.ericedouard.life.pendant

import android.content.SharedPreferences
import androidx.core.content.edit
import com.ericedouard.life.Band
import com.ericedouard.life.Bands
import com.ericedouard.life.RingOwners
import com.ericedouard.life.Waiting
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.serialization.json.Json

/**
 * The recorder's side of what the phone keeps: the paired Omi, the flash life, the last record stored and whether sync
 * is on. `status` is what the screens show, kept current by the service.
 */
class PendantStore(private val prefs: SharedPreferences) {
    /** Whether the owner turned sync on: a reboot starts it again only then (`BootReceiver`). Life keeps it too
     * (`phone.androidSyncOn`); this is its copy for a reboot, with no network yet. */
    var isSyncOn: Boolean
        get() = prefs.getBoolean("syncOn", false)
        set(value) = prefs.edit(commit = true) { putBoolean("syncOn", value) }

    /** Whether Life has this phone's sync switch: until then the phone's own goes up once, then Life's wins. */
    var isSyncOnKept: Boolean
        get() = prefs.getBoolean("syncOnKept", false)
        set(value) = prefs.edit(commit = true) { putBoolean("syncOnKept", value) }

    /** The Omi's Bluetooth address, confirmed in Recorder: later drains connect to it only. */
    var recorder: String?
        get() = prefs.getString("confirmedRecorder", null)
        set(value) = prefs.edit(commit = true) { putString("confirmedRecorder", value) }

    /** The ring number of the newest record stored in this flash life; -1 before the first. */
    var lastSeq: Long
        get() = prefs.getLong("lastSeq", -1)
        set(value) = prefs.edit(commit = true) { putLong("lastSeq", value) }

    /** Whose the records the Omi still holds are. A phone from before this has none: what it reads again is no one's. */
    var ringOwners: RingOwners
        get() = prefs.getString("ringOwners", null)?.let { Json.decodeFromString<RingOwners>(it) } ?: RingOwners()
        set(value) = prefs.edit(commit = true) { putString("ringOwners", Json.encodeToString(value)) }

    val lifeBase: Long get() = Band.base(bands.life)

    private var bands: Bands
        get() = prefs.getLong("life", 0).let { Bands(it, maxOf(it, prefs.getLong("bands", 0))) }
        set(value) = prefs.edit(commit = true) {
            putLong("life", value.life)
            putLong("bands", value.highest)
        }

    /** The ring id the flash life holds records of, on custody firmware (3.0.24); null before. */
    val ringId: Long? get() = if (prefs.contains("ringId")) prefs.getLong("ringId", 0) else null

    /** A cleared ring restarts its numbers at 0 (and, on custody firmware, takes a new `ringId`): its records go into
     * the next band, so no index is reused. */
    fun newLife(ringId: Long?) {
        val next = bands.newLife()
        prefs.edit(commit = true) {
            putLong("life", next.life)
            putLong("bands", next.highest)
            putLong("lastSeq", -1)
            remove("ringOwners")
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
    val waiting: Waiting = Waiting(),
    /** His tap to send records on waits for the cycle under way. */
    val claiming: Boolean = false,
)
