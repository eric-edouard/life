package com.ericedouard.life.voice

import java.nio.charset.StandardCharsets
import java.util.UUID
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/** A padded capture-time range in epoch milliseconds (`startMs` inclusive, `endMs` exclusive). */
data class QuietSpan(val startMs: Long, val endMs: Long) {
    val durationMs: Long get() = endMs - startMs
}

/** Both microphone and playback reserve ahead. If the clock goes back we cannot tell where in
 * the previous reservation it jumped, so keep that whole reservation and cover the earlier clock too. */
internal class QuietWindow(start: Long) {
    private var earliest = start
    private var last = start
    private var reservedUntil = start

    @Synchronized fun span(now: Long, finalized: Boolean): QuietSpan {
        earliest = minOf(earliest, now)
        if (now < last) reservedUntil = maxOf(reservedUntil, last + PlaybackQuiet.RESERVE_MS)
        last = now
        val after = if (finalized) PlaybackQuiet.PADDING_MS else PlaybackQuiet.RESERVE_MS
        return QuietSpan(earliest - PlaybackQuiet.PADDING_MS, maxOf(reservedUntil, now + after))
    }
}

/** One audio output route as seen by the phone; `bluetoothClass` is Android's `BluetoothClass.Device` value when known. */
data class OutputPort(val kind: Kind, val bluetoothClass: Int? = null, val name: String = "") {
    enum class Kind {
        SPEAKER, AIRPLAY, HDMI, LINE_OUT, CAR_AUDIO, BLUETOOTH_A2DP, BLUETOOTH_LE, HEADPHONES, HEADSET, EARPIECE, OTHER,
    }
}

/**
 * While this app plays a recording out loud, the Pendant hears it: the span becomes a quiet range (source `playback`),
 * so it is never sent to transcription again. Ported from the iPhone's `PlaybackQuiet.swift`: pausing, stopping,
 * finishing, or switching to headphones closes the span; out loud again opens a new one. Padded for the room's echo.
 */
class PlaybackQuiet {
    enum class Change { Opened, Extended, Closed }

    data class Update(val change: Change, val span: QuietSpan)

    var openedAt: Long? = null
        private set
    private var storedAt: Long? = null
    private lateinit var window: QuietWindow

    /** Follows the player at `atMs`; returns the padded span to store when it opens, every `REFRESH_MS` while open, and when it closes. */
    fun update(outLoud: Boolean, isPlaying: Boolean, isSpeaking: Boolean, atMs: Long): Update? {
        val active = isSpeaking || (outLoud && isPlaying)
        val start = openedAt
        return when {
            start == null && !active -> null
            start == null && active -> {
                openedAt = atMs
                storedAt = atMs
                window = QuietWindow(atMs)
                Update(Change.Opened, window.span(atMs, finalized = false))
            }
            start != null && active -> {
                val last = storedAt ?: return null
                if (atMs >= last && atMs - last < REFRESH_MS) return null
                storedAt = atMs
                Update(Change.Extended, window.span(atMs, finalized = false))
            }
            start != null && !active -> {
                openedAt = null
                storedAt = null
                Update(Change.Closed, window.span(atMs, finalized = true))
            }
            else -> null
        }
    }

    /** Drops an open span without closing it (e.g. pairing ended). */
    fun reset() {
        openedAt = null
        storedAt = null
    }

    companion object {
        const val PADDING_MS = 2_000L
        /** Renew halfway through the reservation, leaving time for the write to finish. */
        const val REFRESH_MS = 15_000L
        /** A crash leaves at most this much of the room muted. */
        const val RESERVE_MS = 30_000L
        /** The server keeps a quiet range of at most 11 minutes: longer spans go as 10-minute pieces. */
        const val PIECE_MS = 600_000L

        /** Android `BluetoothClass.Device` constants for head-worn audio. */
        const val BT_WEARABLE_HEADSET = 0x0404
        const val BT_HEADPHONES = 0x0418

        /** Stop before the saved end, leaving the same padding as a normal close. */
        fun speechMillisRemaining(untilMs: Long, atMs: Long): Long = (untilMs - atMs) - PADDING_MS

        /**
         * The span safe to post to the append-only voice server (`POST /quiet-ranges`, `ON CONFLICT DO NOTHING`):
         * never includes the future 30 s reservation, so stopping after 3 s never mutes 25 s of real conversation.
         */
        fun serverSpan(update: Update, atMs: Long): QuietSpan =
            QuietSpan(update.span.startMs, minOf(update.span.endMs, atMs + PADDING_MS))

        /**
         * Whether any output plays into the room. Built-in speaker, AirPlay, HDMI, line out, car audio = out loud;
         * wired headphones, headset, earpiece = quiet; Bluetooth A2DP/LE checks device class when known, and treats
         * unknown class or missing permission as **out loud** so room audio is never transcribed by mistake.
         */
        fun isOutLoud(outputs: List<OutputPort>): Boolean = outputs.any { output ->
            when (output.kind) {
                OutputPort.Kind.SPEAKER, OutputPort.Kind.AIRPLAY, OutputPort.Kind.HDMI,
                OutputPort.Kind.LINE_OUT, OutputPort.Kind.CAR_AUDIO -> true
                OutputPort.Kind.BLUETOOTH_A2DP, OutputPort.Kind.BLUETOOTH_LE -> when (output.bluetoothClass) {
                    BT_HEADPHONES, BT_WEARABLE_HEADSET -> false
                    else -> true
                }
                OutputPort.Kind.HEADPHONES, OutputPort.Kind.HEADSET, OutputPort.Kind.EARPIECE, OutputPort.Kind.OTHER -> false
            }
        }

        /** Splits `span` into sequential pieces of at most `PIECE_MS` (10 minutes). */
        fun pieces(span: QuietSpan): Sequence<QuietSpan> = sequence {
            var at = span.startMs
            while (at < span.endMs) {
                val next = minOf(at + PIECE_MS, span.endMs)
                yield(QuietSpan(at, next))
                at = next
            }
        }

        /** Deterministic UUID for a quiet range piece so retries are always idempotent on `POST /quiet-ranges`. */
        fun pieceId(scopeId: String, piece: QuietSpan): String =
            UUID.nameUUIDFromBytes("$scopeId:${piece.startMs}:${piece.endMs}".toByteArray(StandardCharsets.UTF_8)).toString()
    }
}

/**
 * Stops the active phrase or out-loud playback before its last confirmed quiet reservation expires.
 * Ported from the iPhone's `SpeechDeadline`: an expired reservation cannot be revived by a late renewal.
 */
class SpeechDeadline(
    private val scope: CoroutineScope,
    private val nowMs: () -> Long = System::currentTimeMillis,
    private val sleepMs: suspend (Long) -> Unit = { delay(it) },
) {
    private var untilMs: Long? = null
    private var job: Job? = null

    val canSpeak: Boolean get() = untilMs?.let { nowMs() < it } == true

    /** Called only after persistence succeeds. An expired initial or active reservation cannot be revived by a late renewal. */
    fun saved(untilMs: Long, stop: () -> Unit) {
        val now = nowMs()
        val previous = this.untilMs
        if (now >= untilMs || (previous != null && now >= previous)) {
            this.untilMs = previous ?: untilMs
            stop()
            return
        }
        this.untilMs = untilMs
        job?.cancel()
        val wait = untilMs - now
        job = scope.launch {
            sleepMs(wait)
            stop()
        }
    }

    fun cancel() {
        job?.cancel()
        job = null
        untilMs = null
    }
}
