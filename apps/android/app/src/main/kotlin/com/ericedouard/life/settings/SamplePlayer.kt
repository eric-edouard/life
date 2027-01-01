package com.ericedouard.life.settings

import android.media.AudioAttributes
import android.media.MediaDataSource
import android.media.MediaPlayer
import androidx.compose.foundation.layout.size
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.FilledIconButton
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButtonDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import com.ericedouard.life.R
import com.ericedouard.life.ui.Brand
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch

/** Plays one short sample (a voice, a notification sound) at a time. [start] plays the bytes, says when they end (or fail), and returns what stops them. */
internal class SamplePlayer(
    private val scope: CoroutineScope,
    private val failed: String = "Could not play this voice.",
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

    fun toggle(id: String, read: suspend () -> ByteArray) {
        val wasOn = id == loadingId || id == playingId
        stop()
        if (wasOn) return
        problem = null
        loadingId = id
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
                playingId = id
            } catch (_: Exception) {
                // Stopped, or another sample took its place: this one has nothing left to say.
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
        problem = failed
    }
}

/** Hears the sample `name`, or stops it. One on its way spins, and a tap still stops it. */
@Composable
internal fun SamplePlayButton(name: String, isPlaying: Boolean, isLoading: Boolean, tint: Color, tap: () -> Unit) {
    val brand = Brand.current
    FilledIconButton(
        onClick = tap,
        modifier = Modifier.size(44.dp).semantics { contentDescription = if (isPlaying || isLoading) "Stop $name sample" else "Play $name sample" },
        colors = IconButtonDefaults.filledIconButtonColors(
            containerColor = brand.card,
            contentColor = if (isPlaying) tint else brand.ink,
        ),
    ) {
        if (isLoading) {
            CircularProgressIndicator(Modifier.size(16.dp), strokeWidth = 2.dp, color = brand.ink)
        } else {
            Icon(
                painterResource(if (isPlaying) R.drawable.ic_stop else R.drawable.ic_play),
                contentDescription = null,
                modifier = Modifier.size(18.dp),
            )
        }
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
