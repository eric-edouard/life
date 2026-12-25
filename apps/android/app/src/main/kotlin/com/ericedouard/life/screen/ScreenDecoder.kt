package com.ericedouard.life.screen

import android.media.MediaCodec
import android.media.MediaFormat
import android.os.Handler
import android.os.HandlerThread
import android.view.Surface
import com.ericedouard.life.screen.ComputerScreen.Heard
import java.io.IOException
import java.nio.ByteBuffer

/** Which pictures can be drawn: once one is lost, only a whole (key) picture starts it again (`PictureOrder` on iOS). */
class PictureOrder {
    /** `AskWhole` is returned once: delta pictures between are skipped until a keyframe arrives. */
    enum class Step { Draw, Skip, AskWhole }

    private var needsWhole = false

    /** `wasFlushed`: the decoder just lost what a delta picture builds on. */
    fun step(isKey: Boolean, wasFlushed: Boolean): Step = when {
        isKey -> Step.Draw.also { needsWhole = false }
        needsWhole -> Step.Skip
        !wasFlushed -> Step.Draw
        else -> Step.AskWhole.also { needsWhole = true }
    }

    /** A picture could not be drawn: wait for a keyframe. */
    fun lost() {
        needsWhole = true
    }
}

private val START_CODE = byteArrayOf(0, 0, 0, 1)

/**
 * Converts 4-byte big-endian length-prefixed HEVC NAL units (AVCC/HVCC framing from macOS/Windows) into Annex-B
 * `00 00 00 01` start codes for Android `MediaCodec`. Returns null on truncated or invalid lengths.
 */
internal fun startCoded(units: ByteArray): ByteArray? {
    if (units.isEmpty()) return null
    val coded = units.copyOf()
    val lengths = ByteBuffer.wrap(units)
    var at = 0
    while (at < units.size) {
        if (units.size - at < 4) return null
        val length = lengths.getInt(at)
        if (length <= 0 || length > units.size - at - 4) return null
        START_CODE.copyInto(coded, at)
        at += 4 + length
    }
    return coded
}

/** Joins HEVC parameter sets (VPS/SPS/PPS) with Annex-B start codes for `MediaFormat`'s `csd-0` buffer. */
internal fun parameterSetBuffer(sets: List<ByteArray>): ByteArray {
    val total = sets.sumOf { START_CODE.size + it.size }
    val out = ByteArray(total)
    var offset = 0
    for (set in sets) {
        START_CODE.copyInto(out, offset)
        offset += START_CODE.size
        set.copyInto(out, offset)
        offset += set.size
    }
    return out
}

/**
 * Hardware HEVC decoder drawing directly onto a `Surface` on its own `HandlerThread`.
 * Reconfigures on every new display or format change, and never writes frames to disk or logs.
 */
class ScreenDecoder(private val askWhole: () -> Unit, private val failed: () -> Unit) {
    private val thread = HandlerThread("computer-screen").apply { start() }
    private val handler = Handler(thread.looper)
    private var surface: Surface? = null
    private var screen: ComputerScreen.Screen? = null
    private var sets: List<ByteArray> = emptyList()
    private var order = PictureOrder()
    private var run: Run? = null
    /** Consecutive decoder runs that ended without drawing a single picture. */
    private var failures = 0

    /** Serializes every codec create/configure/start/release call on [handler] so surfaces are never raced. */
    fun draw(heard: Heard): Boolean {
        handler.post {
            when (heard) {
                is Heard.Shown -> {
                    stopLocked()
                    screen = heard.screen
                    sets = emptyList()
                    order = PictureOrder()
                }
                is Heard.Format -> if (run == null || !isSame(heard.sets)) {
                    stopLocked()
                    sets = heard.sets
                    startLocked()
                }
                is Heard.Picture -> drawPictureLocked(heard)
                else -> Unit
            }
        }
        return true
    }

    private fun isSame(other: List<ByteArray>): Boolean =
        sets.size == other.size && sets.zip(other).all { (a, b) -> a.contentEquals(b) }

    private fun drawPictureLocked(picture: Heard.Picture) {
        val isBroken = run?.isBroken == true
        if (isBroken) {
            failures = if (run?.hasDrawn == true) 1 else failures + 1
            stopLocked()
            if (failures < TRIES) startLocked() else failed()
        }
        val active = run ?: run {
            order.lost()
            return
        }
        when (order.step(picture.isKey, wasFlushed = isBroken)) {
            PictureOrder.Step.Skip -> Unit
            PictureOrder.Step.AskWhole -> askWhole()
            PictureOrder.Step.Draw -> {
                val coded = startCoded(picture.data)
                if (coded == null) order.lost() else active.give(coded, picture.isKey)
            }
        }
    }

    /** Attaches a new rendering surface after releasing any prior codec on the same thread, then asks for a keyframe. */
    fun drawOn(surface: Surface) {
        handler.post {
            stopLocked()
            this.surface = surface
            startLocked()
            if (run == null) return@post
            order.lost()
            askWhole()
        }
    }

    /** Detaches the surface cleanly; `freed` runs on the decoder thread strictly after `codec.release()`. */
    fun leave(freed: () -> Unit) {
        val posted = handler.post {
            surface = null
            stopLocked()
            freed()
        }
        if (!posted) freed()
    }

    /** Stops decoding, releases any active codec, and quits the background thread after release completes. */
    fun close() {
        val posted = handler.post {
            surface = null
            stopLocked()
            thread.quitSafely()
        }
        if (!posted) thread.quitSafely()
    }

    private fun startLocked() {
        val activeSurface = surface ?: return
        val activeScreen = screen ?: return
        if (sets.isEmpty()) return
        run = try {
            Run(activeSurface, activeScreen, sets)
        } catch (_: IOException) {
            null
        } catch (_: IllegalStateException) {
            null
        } catch (_: IllegalArgumentException) {
            null
        }
        if (run == null) failed()
    }

    private fun stopLocked() {
        run?.stopNow()
        run = null
    }

    private inner class Run(surface: Surface, screen: ComputerScreen.Screen, sets: List<ByteArray>) : MediaCodec.Callback() {
        @Volatile var isBroken = false
            private set
        @Volatile var hasDrawn = false
            private set
        private val free = ArrayDeque<Int>()
        private val waiting = ArrayDeque<Pair<ByteArray, Boolean>>()
        private var isOver = false
        private val codec = MediaCodec.createDecoderByType(MediaFormat.MIMETYPE_VIDEO_HEVC)

        init {
            val format = MediaFormat.createVideoFormat(MediaFormat.MIMETYPE_VIDEO_HEVC, screen.width, screen.height).apply {
                setByteBuffer("csd-0", ByteBuffer.wrap(parameterSetBuffer(sets)))
                setInteger(MediaFormat.KEY_MAX_INPUT_SIZE, MOST_BYTES)
                setInteger(MediaFormat.KEY_PRIORITY, 0)
                setInteger(MediaFormat.KEY_LOW_LATENCY, 1)
            }
            try {
                codec.setCallback(this, handler)
                codec.configure(format, surface, null, 0)
                codec.start()
            } catch (e: Exception) {
                codec.release()
                throw e
            }
        }

        fun give(picture: ByteArray, isKey: Boolean) {
            waiting += picture to isKey
            feed()
        }

        fun stopNow() {
            isOver = true
            waiting.clear()
            free.clear()
            runCatching { codec.release() }
        }

        private fun feed() = working {
            while (free.isNotEmpty() && waiting.isNotEmpty()) {
                val (picture, isKey) = waiting.removeFirst()
                val index = free.removeFirst()
                val buffer = codec.getInputBuffer(index)
                if (buffer == null || buffer.capacity() < picture.size) {
                    isBroken = true
                    return@working
                }
                buffer.clear()
                buffer.put(picture)
                codec.queueInputBuffer(
                    index,
                    0,
                    picture.size,
                    System.nanoTime() / 1000,
                    if (isKey) MediaCodec.BUFFER_FLAG_KEY_FRAME else 0,
                )
            }
        }

        private fun working(work: () -> Unit) {
            if (isOver || isBroken) return
            try {
                work()
            } catch (_: IllegalStateException) {
                isBroken = true
            }
        }

        override fun onInputBufferAvailable(codec: MediaCodec, index: Int) {
            free += index
            feed()
        }

        override fun onOutputBufferAvailable(codec: MediaCodec, index: Int, info: MediaCodec.BufferInfo) = working {
            codec.releaseOutputBuffer(index, true)
            hasDrawn = true
        }

        override fun onError(codec: MediaCodec, e: MediaCodec.CodecException) {
            isBroken = true
        }

        override fun onOutputFormatChanged(codec: MediaCodec, format: MediaFormat) = Unit
    }

    private companion object {
        const val MOST_BYTES = 4 * 1024 * 1024
        const val TRIES = 3
    }
}
