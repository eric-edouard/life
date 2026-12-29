package com.ericedouard.life.settings

import android.media.AudioAttributes
import android.media.MediaDataSource
import android.media.MediaPlayer
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch

/** Plays one voice sample at a time. [start] plays the bytes, says when they end (or fail), and returns what stops them. */
internal class VoiceSamplePlayer(
    private val scope: CoroutineScope,
    private val start: (wav: ByteArray, onEnd: (isFailed: Boolean) -> Unit) -> () -> Unit = ::playWav,
) {
    var loadingId by mutableStateOf<String?>(null)
        private set
    var playingId by mutableStateOf<String?>(null)
        private set
    var problem by mutableStateOf<String?>(null)
        private set
    private var job: Job? = null
    private var release: (() -> Unit)? = null

    /** Moves on at every stop, so what an earlier sample says late touches nothing. */
    private var turn = 0

    fun toggle(voiceId: String, read: suspend () -> ByteArray) {
        val wasOn = voiceId == loadingId || voiceId == playingId
        stop()
        if (wasOn) return
        problem = null
        loadingId = voiceId
        val mine = turn
        job = scope.launch {
            try {
                val wav = read()
                ensureActive()
                val stopThis = start(wav) { isFailed ->
                    if (turn == mine) {
                        if (isFailed) fail() else stop()
                    }
                }
                if (turn != mine) return@launch stopThis()
                release = stopThis
                loadingId = null
                playingId = voiceId
            } catch (_: Exception) {
                // Stopped, or another voice took its place: this one has nothing left to say.
                ensureActive()
                fail()
            }
        }
    }

    fun stop() {
        turn++
        job?.cancel()
        job = null
        release?.invoke()
        release = null
        loadingId = null
        playingId = null
    }

    private fun fail() {
        stop()
        problem = "Could not play this voice."
    }
}

private fun playWav(wav: ByteArray, onEnd: (isFailed: Boolean) -> Unit): () -> Unit {
    val player = MediaPlayer()
    try {
        player.setAudioAttributes(
            AudioAttributes.Builder()
                .setUsage(AudioAttributes.USAGE_MEDIA)
                .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                .build(),
        )
        player.setDataSource(WavInMemory(wav))
        player.setOnCompletionListener { onEnd(false) }
        player.setOnErrorListener { _, _, _ -> onEnd(true); true }
        player.prepare()
        player.start()
    } catch (e: Exception) {
        player.release()
        throw e
    }
    return player::release
}

private class WavInMemory(private val wav: ByteArray) : MediaDataSource() {
    override fun getSize(): Long = wav.size.toLong()

    override fun readAt(position: Long, buffer: ByteArray, offset: Int, size: Int): Int {
        if (position >= wav.size) return -1
        val count = minOf(size, wav.size - position.toInt())
        wav.copyInto(buffer, offset, position.toInt(), position.toInt() + count)
        return count
    }

    override fun close() = Unit
}
