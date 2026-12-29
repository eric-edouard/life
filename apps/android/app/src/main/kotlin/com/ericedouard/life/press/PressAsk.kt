package com.ericedouard.life.press

import com.ericedouard.life.Pairing
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.pendant.LimitlessStatus
import com.ericedouard.life.pendant.RecordingReport
import com.ericedouard.life.spokenask.HeyLifeAudioWindow
import com.ericedouard.life.spokenask.LivePageEnd
import com.ericedouard.life.spokenask.SpokenAskLiveAudio
import com.ericedouard.life.thread.AskRequest
import com.ericedouard.life.thread.AskedFrom
import com.ericedouard.life.thread.PressAsk
import com.ericedouard.life.thread.PressTurn
import java.io.IOException
import java.time.Instant
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.runInterruptible
import kotlinx.coroutines.selects.select
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.Serializable
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody
import okio.BufferedSink

@Serializable private data class Heard(val turns: List<PressTurn>)

internal data class PressFastMetrics(
    val outcome: String,
    val reason: String? = null,
    val via: String? = null,
    val soundMs: Long = 0,
    val checkMs: Long = 0,
    val sendMs: Long = 0,
) {
    fun toFields(): Map<String, String> = buildMap {
        put("outcome", outcome)
        reason?.let { put("reason", it) }
        via?.let { put("via", it) }
        put("sound_ms", soundMs.coerceAtLeast(0L).toString())
        put("check_ms", checkMs.coerceAtLeast(0L).toString())
        put("send_ms", sendMs.coerceAtLeast(0L).toString())
    }
}

internal data class PressWindowResult(
    val window: HeyLifeAudioWindow?,
    val via: String,
    val reason: String? = null,
)

internal suspend fun SpokenAskLiveAudio.pressWindow(
    at: Long,
    previousAt: Long?,
    pairing: String,
    pressStatus: (suspend () -> LimitlessStatus?)? = null,
): HeyLifeAudioWindow? = pressWindowWithOutcome(at, previousAt, pairing, pressStatus).window

internal suspend fun SpokenAskLiveAudio.pressWindowWithOutcome(
    at: Long,
    previousAt: Long?,
    pairing: String,
    pressStatus: (suspend () -> LimitlessStatus?)? = null,
): PressWindowResult {
    val cutoff = maxOf(at - 30_000, previousAt ?: Long.MIN_VALUE)
    if (hasCoverage(at)) {
        val clip = contiguousWindow(cutoff, at, pairing)
        return if (clip != null) PressWindowResult(clip, "live") else PressWindowResult(null, "none", "quiet_or_gap")
    }
    val outcome = withTimeoutOrNull(2_000) {
        coroutineScope {
            val covered = async {
                awaitCoverage(at)
                null as LivePageEnd?
            }
            val silence = if (pressStatus != null) {
                async {
                    val status = pressStatus()
                    if (status == null || status.recording != RecordingReport.NotRecording) {
                        awaitCancellation()
                    }
                    val newest = status.storage?.newest ?: awaitCancellation()
                    latestPageEnd.first { page ->
                        page != null && page.endsWithStopSession && page.pageIndex + 1 == newest
                    }!!
                }
            } else null
            try {
                select<Pair<Boolean, LivePageEnd?>> {
                    covered.onAwait { false to null }
                    if (silence != null) silence.onAwait { true to it }
                }
            } finally {
                covered.cancel()
                silence?.cancel()
            }
        }
    } ?: return PressWindowResult(null, "none", "no_sound")
    val (isSilence, provedPage) = outcome
    val clip = contiguousWindow(cutoff, at, pairing, allowSilenceEnd = isSilence, provedPage = provedPage)
    return if (clip != null) {
        PressWindowResult(clip, if (isSilence) "silence_proof" else "live")
    } else {
        PressWindowResult(null, "none", if (isSilence) "silence_window_rejected" else "quiet_or_gap")
    }
}

/** One attempt. The ordinary recording queue already owns the same press on every failure. */
internal suspend fun AcceptedPress.ask(
    audio: SpokenAskLiveAudio,
    pairing: String,
    screen: AskedFrom?,
    stillRecording: () -> Boolean,
    hear: suspend (HeyLifeAudioWindow) -> List<PressTurn>,
    send: suspend (AskRequest, String) -> Unit,
    pressStatus: (suspend () -> LimitlessStatus?)? = null,
    clockMs: () -> Long = System::currentTimeMillis,
): PressFastMetrics {
    var soundMs = 0L
    var checkMs = 0L
    var sendMs = 0L
    try {
        val epoch = audio.epoch
        if (!stillRecording()) return PressFastMetrics("fallback", reason = "recording_off")
        val soundStart = clockMs()
        val windowResult = audio.pressWindowWithOutcome(press.at, previousAt, pairing, pressStatus)
        soundMs = (clockMs() - soundStart).coerceAtLeast(0L)
        val clip = windowResult.window
            ?: return PressFastMetrics("fallback", reason = windowResult.reason ?: "no_sound", soundMs = soundMs)
        suspend fun allowed() = audio.maySend(clip, pairing) && stillRecording() && epoch == audio.epoch
        if (!allowed()) return PressFastMetrics("fallback", reason = "quiet", via = windowResult.via, soundMs = soundMs)
        val checkStart = clockMs()
        val turns = withTimeoutOrNull(12_000) { hear(clip) }
        checkMs = (clockMs() - checkStart).coerceAtLeast(0L)
        if (turns == null) {
            return PressFastMetrics("fallback", reason = "hear_timeout", via = windowResult.via, soundMs = soundMs, checkMs = checkMs)
        }
        if (turns.size > 128 || turns.sumOf { it.text.length } > 8_000 ||
            turns.any { it.who !in setOf("owner", "other", "unsure") || it.text.isBlank() } || !allowed()
        ) {
            return PressFastMetrics("fallback", reason = "invalid_turns", via = windowResult.via, soundMs = soundMs, checkMs = checkMs)
        }
        val input = PressAsk(press.id, Instant.ofEpochMilli(press.at).toString(), turns)
        val sendStart = clockMs()
        send(AskRequest(press = input, screen = screen), press.id)
        sendMs = (clockMs() - sendStart).coerceAtLeast(0L)
        return PressFastMetrics("sent", via = windowResult.via, soundMs = soundMs, checkMs = checkMs, sendMs = sendMs)
    } catch (e: CancellationException) {
        throw e
    } catch (_: Exception) {
        // Includes an unreadable quiet outbox. Never substitute an empty transcript.
        val reason = if (checkMs > 0L && sendMs == 0L) "send_failed" else "hear_failed"
        return PressFastMetrics("fallback", reason = reason, soundMs = soundMs, checkMs = checkMs, sendMs = sendMs)
    }
}

internal suspend fun hearPress(
    pairing: Pairing,
    http: OkHttpClient,
    clip: HeyLifeAudioWindow,
    allowed: suspend () -> Boolean,
): List<PressTurn> {
    val url = pairing.server.toHttpUrl().newBuilder().addPathSegments("dictation/press")
        .addQueryParameter("from", Instant.ofEpochMilli(clip.fromMs).toString())
        .addQueryParameter("to", Instant.ofEpochMilli(clip.toMs).toString()).build()
    // Obtaining a grant or connecting may take seconds. Check again where bytes actually leave.
    val body = object : RequestBody() {
        override fun contentType() = "audio/ogg".toMediaType()
        override fun contentLength() = clip.ogg.size.toLong()
        override fun isOneShot() = true
        override fun writeTo(sink: BufferedSink) {
            if (!runBlocking { allowed() }) throw IOException("Press audio unavailable")
            sink.write(clip.ogg)
        }
    }
    val request = Request.Builder().url(url).post(body).build()
    val client = http.newBuilder().callTimeout(12, TimeUnit.SECONDS).retryOnConnectionFailure(false).build()
    return runInterruptible {
        client.newCall(request).execute().use {
            check(it.isSuccessful)
            LifeAPI.json.decodeFromString<Heard>(it.body.string()).turns
        }
    }
}
