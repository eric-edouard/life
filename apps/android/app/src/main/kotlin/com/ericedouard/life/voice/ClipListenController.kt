package com.ericedouard.life.voice

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.ericedouard.life.connector.LifeError

/**
 * Coordinates clip downloads and playback starts so tapping clip B immediately stops/supersedes clip A (even while A
 * is awaiting quiet confirmation or still downloading) before B's download begins.
 */
class ClipListenController(private val player: PlaybackStore) {
    var loading by mutableStateOf<String?>(null)
        private set

    var problem by mutableStateOf<Pair<String, String>?>(null)
        private set

    private var attemptId = 0L

    /** Cancels any active or pending playback matching `ids` (page dispose / clip list replacement). */
    fun cancelAll(ids: Collection<String>) {
        attemptId++
        loading = null
        player.stopAnyOf(ids)
    }

    /** Stops a specific clip (e.g. when the owner answers Yes/No on it). */
    fun stopClip(id: String) {
        attemptId++
        if (loading == id) loading = null
        player.stopIf(id)
    }

    /** Handles a Play/Stop tap on `clipId`; cancels any previous pending or playing clip BEFORE `download()` starts. */
    suspend fun toggle(clipId: String, download: suspend () -> ByteArray) {
        problem = null
        if ((player.playingID == clipId && player.isPlaying) || player.pendingID == clipId) {
            attemptId++
            loading = null
            player.stopIf(clipId)
            return
        }
        val mine = ++attemptId
        loading = clipId
        // Cancel the previous clip (including any pending quiet confirmation) immediately, BEFORE downloading the new one.
        player.stop()
        val why = try {
            val sound = download()
            if (attemptId != mine || loading != clipId) return
            if (player.playBytes(clipId, sound)) null else "This phone can’t play it now."
        } catch (e: LifeError) {
            e.reason
        }
        if (attemptId != mine || loading != clipId) return
        loading = null
        problem = why?.let { clipId to it }
    }
}
