package com.ericedouard.life.connection

import android.content.SharedPreferences
import androidx.core.content.edit
import com.ericedouard.life.connector.ComputerReach
import com.ericedouard.life.pairing.PairingStore
import kotlinx.serialization.json.Json

/** The one notification about his computer answering or not (`SystemComputerNotice`): back takes down's place. */
interface ComputerNotice {
    /** Whether the phone shows it: he may have turned notifications off, or these alone. */
    fun post(change: ComputerReach.Change): Boolean

    fun clear()
}

/** `ComputerReach` on disk, among what belongs to the pairing (`PairingStore.OF_PAIRING`), under the pairing's lock:
 * what one computer did says nothing of the next. Kept only while the service may run, as nothing watches after. */
class ReachStore(
    private val prefs: SharedPreferences, private val pairing: PairingStore, private val notice: ComputerNotice,
    private val isSyncOn: () -> Boolean,
    private val isUpdatingComputer: () -> Boolean = { false },
    private val onReachChange: (ComputerReach.Change, Long?) -> Unit = { _, _ -> },
) {
    /** The service's read under `pairingId` ended with `error`, or none. True on a first silence: worth another look in
     * `ComputerReach.DOWN_AFTER_MILLIS`, not at the next turn. */
    fun heard(pairingId: String, error: Throwable?, hasNetwork: Boolean, at: Long): Boolean {
        if (error != null && isUpdatingComputer()) return false
        var reportedChange: ComputerReach.Change? = null
        var reportedDownMs: Long? = null
        val firstSilence = synchronized(prefs) {
            // A read under way as he turned sync off writes nothing after `forget`.
            if (!isSyncOn() || pairing.load()?.pairingId != pairingId) return false
            val before = prefs.getString(NAME, null)?.let { runCatching { Json.decodeFromString<ComputerReach>(it) }.getOrNull() } ?: ComputerReach()
            val (reach, change) = before.heard(ComputerReach.Evidence.of(error, hasNetwork), at)
            val now = if (change != null && notice.post(change)) reach.told(change) else reach
            if (now != before) prefs.edit(commit = true) { putString(NAME, Json.encodeToString(now)) }
            if (change != null) {
                reportedChange = change
                reportedDownMs = if (change == ComputerReach.Change.Back) {
                    before.silentSince?.let { (at - it).coerceAtLeast(0L) }
                } else {
                    null
                }
            }
            before.silentSince == null && now.silentSince != null
        }
        reportedChange?.let { onReachChange(it, reportedDownMs) }
        return firstSilence
    }

    /** Nothing watches any more, with sync off or Nearby devices taken back: a "back" weeks later would come from nowhere. */
    fun forget() = synchronized(prefs) {
        prefs.edit(commit = true) { remove(NAME) }
        notice.clear()
    }

    companion object {
        const val NAME = "computerReach"
    }
}
