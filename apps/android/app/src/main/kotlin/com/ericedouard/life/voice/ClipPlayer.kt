package com.ericedouard.life.voice

import android.content.Context
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.media.MediaDataSource
import android.media.MediaPlayer
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import java.io.IOException

/** Plays one short clip at a time, over whatever else plays: that pauses meanwhile. Nothing is written to disk. */
class ClipPlayer(context: Context) {
    private val audio = context.getSystemService(AudioManager::class.java)
    private val speech = AudioAttributes.Builder()
        .setUsage(AudioAttributes.USAGE_MEDIA).setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build()
    private val focus = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT).setAudioAttributes(speech)
        .setOnAudioFocusChangeListener { if (it < 0) stop() }.build()
    private var player: MediaPlayer? = null

    /** The clip being heard. */
    var playing by mutableStateOf<String?>(null)
        private set

    /** False when this phone can't play it now, as in a call. */
    fun play(id: String, wav: ByteArray): Boolean {
        stop()
        if (audio.requestAudioFocus(focus) != AudioManager.AUDIOFOCUS_REQUEST_GRANTED) return false
        val next = MediaPlayer()
        player = next
        return try {
            next.setAudioAttributes(speech)
            next.setDataSource(Sound(wav))
            next.setOnCompletionListener { stop() }
            next.prepare()
            next.start()
            playing = id
            true
        } catch (_: IOException) {
            stop()
            false
        }
    }

    fun stop() {
        playing = null
        player?.release()
        player = null
        audio.abandonAudioFocusRequest(focus)
    }

    private class Sound(private val bytes: ByteArray) : MediaDataSource() {
        override fun getSize() = bytes.size.toLong()
        override fun readAt(position: Long, buffer: ByteArray, offset: Int, size: Int): Int {
            if (position >= bytes.size) return -1
            val length = minOf(size, bytes.size - position.toInt())
            bytes.copyInto(buffer, offset, position.toInt(), position.toInt() + length)
            return length
        }
        override fun close() {}
    }
}
