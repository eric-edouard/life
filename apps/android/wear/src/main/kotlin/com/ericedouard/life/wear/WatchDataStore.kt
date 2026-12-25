package com.ericedouard.life.wear

import android.content.Context
import android.content.SharedPreferences
import com.ericedouard.life.watch.FaceNote
import com.ericedouard.life.watch.WatchSnapshot
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow

/**
 * Watch-side persistence for the latest sanitized [WatchSnapshot] pushed by the paired phone and any temporary
 * 1-minute [FaceNote] outcome shown on the watch face complication (C147).
 * Holds ZERO auth tokens or pairing credentials. Tracks monotonic `lastSequence` even across `cleared = true`
 * wipes so a stale delayed Data Layer delivery from before unpairing can never resurrect erased data.
 */
class WatchSnapshotStore(
    private val prefs: SharedPreferences,
    private val onChanged: () -> Unit = {},
) {
    private val lock = Any()
    private var lastAccepted: WatchSnapshot? = loadInitial()
    private val _snapshot = MutableStateFlow(lastAccepted?.takeUnless { it.cleared })
    private val _faceNote = MutableStateFlow(loadInitialFaceNote())

    /** Current displayable snapshot; null before first sync or after an unpair wipe. */
    val snapshot: StateFlow<WatchSnapshot?> = _snapshot.asStateFlow()

    /** Temporary watch-face outcome note (`C147`); auto-expires after `untilMillis`. */
    val faceNote: StateFlow<FaceNote?> = _faceNote.asStateFlow()

    /** Applies a raw JSON snapshot from Wearable Data Layer; returns true when accepted. */
    fun apply(rawJson: String): Boolean {
        val incoming = WatchSnapshot.decode(rawJson) ?: return false
        val accepted = synchronized(lock) {
            if (!WatchSnapshot.shouldAccept(incoming, lastAccepted)) return@synchronized false
            val previous = lastAccepted
            val contentWiped = (previous?.cardsReadAtMillis != null && incoming.cardsReadAtMillis == null) ||
                (previous?.nextEventReadAtMillis != null && incoming.nextEventReadAtMillis == null) ||
                (previous?.workReadAtMillis != null && incoming.workReadAtMillis == null)
            lastAccepted = incoming
            if (incoming.cleared) {
                prefs.edit()
                    .remove(KEY_SNAPSHOT)
                    .remove(KEY_FACE_NOTE)
                    .putLong(KEY_LAST_SEQUENCE, incoming.sequence)
                    .putLong(KEY_LAST_SENT_AT, incoming.sentAtMillis)
                    .apply()
                _snapshot.value = null
                _faceNote.value = null
            } else {
                prefs.edit().apply {
                    putString(KEY_SNAPSHOT, rawJson)
                    putLong(KEY_LAST_SEQUENCE, incoming.sequence)
                    putLong(KEY_LAST_SENT_AT, incoming.sentAtMillis)
                    if (contentWiped) remove(KEY_FACE_NOTE)
                }.apply()
                _snapshot.value = incoming
                if (contentWiped) _faceNote.value = null
            }
            true
        }
        if (accepted) onChanged()
        return accepted
    }

    /** Records a short-lived face action outcome note (default 1 minute) and nudges the complication. */
    fun showFaceNote(
        text: String,
        detail: String? = null,
        durationMillis: Long = FaceNote.DEFAULT_DURATION_MILLIS,
        nowMillis: Long = System.currentTimeMillis(),
    ): FaceNote {
        val note = FaceNote(
            text = text,
            detail = detail,
            untilMillis = nowMillis + durationMillis,
        )
        synchronized(lock) {
            prefs.edit().putString(KEY_FACE_NOTE, note.encode()).apply()
            _faceNote.value = note
        }
        onChanged()
        return note
    }

    /** Clears any active face note immediately and refreshes the complication. */
    fun clearFaceNote() {
        synchronized(lock) {
            prefs.edit().remove(KEY_FACE_NOTE).apply()
            _faceNote.value = null
        }
        onChanged()
    }

    /** Clears displayable snapshot and face note when the Data Layer item itself is deleted. */
    fun wipeLocal() {
        synchronized(lock) {
            val seq = lastAccepted?.sequence ?: prefs.getLong(KEY_LAST_SEQUENCE, 0L)
            val sentAt = lastAccepted?.sentAtMillis ?: prefs.getLong(KEY_LAST_SENT_AT, 0L)
            lastAccepted = if (seq > 0L) WatchSnapshot.cleared(seq, sentAt) else null
            prefs.edit()
                .remove(KEY_SNAPSHOT)
                .remove(KEY_FACE_NOTE)
                .apply()
            _snapshot.value = null
            _faceNote.value = null
        }
        onChanged()
    }

    private fun loadInitial(): WatchSnapshot? {
        val raw = prefs.getString(KEY_SNAPSHOT, null)
        if (raw != null) {
            WatchSnapshot.decode(raw)?.let { return it }
        }
        val seq = prefs.getLong(KEY_LAST_SEQUENCE, 0L)
        return if (seq > 0L) WatchSnapshot.cleared(seq, prefs.getLong(KEY_LAST_SENT_AT, 0L)) else null
    }

    private fun loadInitialFaceNote(): FaceNote? =
        prefs.getString(KEY_FACE_NOTE, null)?.let(FaceNote::decode)

    companion object {
        private const val PREFS_NAME = "life_watch"
        private const val KEY_SNAPSHOT = "snapshot"
        private const val KEY_FACE_NOTE = "face_note"
        private const val KEY_LAST_SEQUENCE = "last_sequence"
        private const val KEY_LAST_SENT_AT = "last_sent_at"

        @Volatile private var shared: WatchSnapshotStore? = null

        fun of(context: Context): WatchSnapshotStore = shared ?: synchronized(this) {
            val app = context.applicationContext
            shared ?: WatchSnapshotStore(
                prefs = app.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE),
                onChanged = { LifeComplicationService.requestUpdate(app) },
            ).also { shared = it }
        }
    }
}
