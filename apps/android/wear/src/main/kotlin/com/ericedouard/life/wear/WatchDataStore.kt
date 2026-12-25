package com.ericedouard.life.wear

import android.content.Context
import android.content.SharedPreferences
import com.ericedouard.life.watch.WatchSnapshot
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow

/**
 * Watch-side persistence for the latest sanitized [WatchSnapshot] pushed by the paired phone.
 * Holds ZERO auth tokens or pairing credentials. Tracks monotonic `lastSequence` even across `cleared = true`
 * wipes so a stale delayed Data Layer delivery from before unpairing can never resurrect erased data.
 */
class WatchSnapshotStore(private val prefs: SharedPreferences) {
    private val lock = Any()
    private var lastAccepted: WatchSnapshot? = loadInitial()
    private val _snapshot = MutableStateFlow(lastAccepted?.takeUnless { it.cleared })

    /** Current displayable snapshot; null before first sync or after an unpair wipe. */
    val snapshot: StateFlow<WatchSnapshot?> = _snapshot.asStateFlow()

    /** Applies a raw JSON snapshot from Wearable Data Layer; returns true when accepted. */
    fun apply(rawJson: String): Boolean {
        val incoming = WatchSnapshot.decode(rawJson) ?: return false
        return synchronized(lock) {
            if (!WatchSnapshot.shouldAccept(incoming, lastAccepted)) return@synchronized false
            lastAccepted = incoming
            if (incoming.cleared) {
                prefs.edit()
                    .remove(KEY_SNAPSHOT)
                    .putLong(KEY_LAST_SEQUENCE, incoming.sequence)
                    .putLong(KEY_LAST_SENT_AT, incoming.sentAtMillis)
                    .apply()
                _snapshot.value = null
            } else {
                prefs.edit()
                    .putString(KEY_SNAPSHOT, rawJson)
                    .putLong(KEY_LAST_SEQUENCE, incoming.sequence)
                    .putLong(KEY_LAST_SENT_AT, incoming.sentAtMillis)
                    .apply()
                _snapshot.value = incoming
            }
            true
        }
    }

    /** Clears displayable snapshot when the Data Layer item itself is deleted. */
    fun wipeLocal() {
        synchronized(lock) {
            val seq = lastAccepted?.sequence ?: prefs.getLong(KEY_LAST_SEQUENCE, 0L)
            val sentAt = lastAccepted?.sentAtMillis ?: prefs.getLong(KEY_LAST_SENT_AT, 0L)
            lastAccepted = if (seq > 0L) WatchSnapshot.cleared(seq, sentAt) else null
            prefs.edit().remove(KEY_SNAPSHOT).apply()
            _snapshot.value = null
        }
    }

    private fun loadInitial(): WatchSnapshot? {
        val raw = prefs.getString(KEY_SNAPSHOT, null)
        if (raw != null) {
            WatchSnapshot.decode(raw)?.let { return it }
        }
        val seq = prefs.getLong(KEY_LAST_SEQUENCE, 0L)
        return if (seq > 0L) WatchSnapshot.cleared(seq, prefs.getLong(KEY_LAST_SENT_AT, 0L)) else null
    }

    companion object {
        private const val PREFS_NAME = "life_watch"
        private const val KEY_SNAPSHOT = "snapshot"
        private const val KEY_LAST_SEQUENCE = "last_sequence"
        private const val KEY_LAST_SENT_AT = "last_sent_at"

        @Volatile private var shared: WatchSnapshotStore? = null

        fun of(context: Context): WatchSnapshotStore = shared ?: synchronized(this) {
            shared ?: WatchSnapshotStore(
                context.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE),
            ).also { shared = it }
        }
    }
}
