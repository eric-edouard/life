package com.ericedouard.life.screen

import android.media.MediaCodec
import android.media.MediaFormat
import android.os.Handler
import android.os.HandlerThread
import android.view.Surface
import com.ericedouard.life.connector.ComputerScreen
import com.ericedouard.life.connector.ComputerScreen.Heard
import java.io.IOException
import java.nio.ByteBuffer

/** Which pictures can be drawn: once one is lost, only a whole one starts it again (the iPhone's `PictureOrder`). */
class PictureOrder {
    /** `AskWhole` is said once: those between are skipped until a whole one comes. */
    enum class Step { Draw, Skip, AskWhole }

    private var needsWhole = false

    /** `wasFlushed`: the decoder just lost what a partial picture builds on. */
    fun step(isKey: Boolean, wasFlushed: Boolean): Step = when {
        isKey -> Step.Draw.also { needsWhole = false }
        needsWhole -> Step.Skip
        !wasFlushed -> Step.Draw
        else -> Step.AskWhole.also { needsWhole = true }
    }

    /** A picture was not drawn. */
    fun lost() { needsWhole = true }
}

private val START = byteArrayOf(0, 0, 0, 1)

/** A picture as `MediaCodec` takes it: before each of its units, a start code in place of its length. Null: cut short. */
internal fun startCoded(units: ByteArray): ByteArray? {
    val coded = units.copyOf()
    val lengths = ByteBuffer.wrap(units)
    var at = 0
    while (at < units.size) {
        if (units.size - at < 4) return null
        val length = lengths.getInt(at)
        if (length <= 0 || length > units.size - at - 4) return null
        START.copyInto(coded, at)
        at += 4 + length
    }
    return coded
}

/** The computer's pictures, decoded as they come and drawn at once on `surface`. Used from the main thread; Android's
 * decoder works on a thread of its own. `failed`: this phone cannot decode them. */
class ScreenDecoder(private val askWhole: () -> Unit, private val failed: () -> Unit) {
    private val thread = HandlerThread("computer-screen").apply { start() }
    private val handler = Handler(thread.looper)
    private var surface: Surface? = null
    private var screen: ComputerScreen.Screen? = null
    private var sets: List<ByteArray> = emptyList()
    private var order = PictureOrder()
    private var run: Run? = null
    /** Runs in a row that ended with nothing drawn. */
    private var failures = 0

    /** False when it needs a whole picture, said once: those between are dropped until it comes. */
    fun draw(heard: Heard): Boolean {
        when (heard) {
            is Heard.Shown -> {
                // Another display, or another size: nothing of the last one is built on.
                stop()
                screen = heard.screen
                sets = emptyList()
                order = PictureOrder()
            }
            is Heard.Format -> if (run == null || !isSame(heard.sets)) {
                stop()
                sets = heard.sets
                start()
            }
            is Heard.Picture -> return draw(heard)
            else -> Unit
        }
        return true
    }

    private fun isSame(other: List<ByteArray>) = sets.size == other.size && sets.zip(other).all { (one, another) -> one.contentEquals(another) }

    private fun draw(picture: Heard.Picture): Boolean {
        val isBroken = run?.isBroken == true
        if (isBroken) {
            failures = if (run?.hasDrawn == true) 1 else failures + 1
            stop()
            if (failures < TRIES) start() else failed()
        }
        // Nowhere to draw it yet: once there is, a whole one is asked for.
        val run = run ?: return true.also { order.lost() }
        return when (order.step(picture.isKey, wasFlushed = isBroken)) {
            PictureOrder.Step.Skip -> true
            PictureOrder.Step.AskWhole -> false
            PictureOrder.Step.Draw -> {
                val coded = startCoded(picture.data)
                if (coded == null) order.lost() else run.give(coded, picture.isKey)
                coded != null
            }
        }
    }

    /** Where the pictures go from now on. */
    fun drawOn(surface: Surface) {
        stop()
        this.surface = surface
        start()
        if (run == null) return
        order.lost()
        askWhole()
    }

    /** What it drew on is going: `freed` runs once nothing draws on it any more. */
    fun leave(freed: () -> Unit) {
        surface = null
        stop()
        if (!handler.post(freed)) freed()
    }

    fun close() {
        stop()
        thread.quitSafely()
    }

    private fun start() {
        val (surface, screen) = (surface ?: return) to (screen ?: return)
        if (sets.isEmpty()) return
        run = try {
            Run(surface, screen, sets)
        } catch (_: IOException) {
            null
        } catch (_: IllegalStateException) {
            null
        } catch (_: IllegalArgumentException) {
            null
        }
        if (run == null) failed()
    }

    private fun stop() {
        run?.stop()
        run = null
    }

    /** One decoder, from its format to its end. */
    private inner class Run(surface: Surface, screen: ComputerScreen.Screen, sets: List<ByteArray>) : MediaCodec.Callback() {
        @Volatile var isBroken = false
            private set
        @Volatile var hasDrawn = false
            private set
        // Only on the decoder's thread.
        private val free = ArrayDeque<Int>()
        private val waiting = ArrayDeque<Pair<ByteArray, Boolean>>()
        private var isOver = false
        private val codec = MediaCodec.createDecoderByType(MediaFormat.MIMETYPE_VIDEO_HEVC)

        init {
            val format = MediaFormat.createVideoFormat(MediaFormat.MIMETYPE_VIDEO_HEVC, screen.width, screen.height).apply {
                setByteBuffer("csd-0", ByteBuffer.wrap(sets.fold(ByteArray(0)) { all, set -> all + START + set }))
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
            handler.post {
                waiting += picture to isKey
                feed()
            }
        }

        fun stop() {
            handler.post {
                isOver = true
                codec.release()
            }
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
                codec.queueInputBuffer(index, 0, picture.size, System.nanoTime() / 1000, if (isKey) MediaCodec.BUFFER_FLAG_KEY_FRAME else 0)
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
        /** The server's cap on one frame. */
        const val MOST_BYTES = 4 * 1024 * 1024
        const val TRIES = 3
    }
}
