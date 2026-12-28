package com.ericedouard.life.press

import com.ericedouard.life.Pairing
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.spokenask.HeyLifeAudioWindow
import com.ericedouard.life.spokenask.SpokenAskLiveAudio
import com.ericedouard.life.thread.PressAsk
import com.ericedouard.life.thread.PressTurn
import com.ericedouard.life.thread.AskRequest
import com.ericedouard.life.thread.AskedFrom
import java.time.Instant
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.runInterruptible
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.Serializable
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody
import okio.BufferedSink
import java.io.IOException
import kotlinx.coroutines.runBlocking

@Serializable private data class Heard(val turns: List<PressTurn>)

internal suspend fun SpokenAskLiveAudio.pressWindow(at: Long, previousAt: Long?, pairing: String): HeyLifeAudioWindow? {
    withTimeoutOrNull(2_000) { awaitCoverage(at) } ?: return null
    return contiguousWindow(maxOf(at - 30_000, previousAt ?: Long.MIN_VALUE), at, pairing)
}

/** One attempt. The ordinary recording queue already owns the same press on every failure. */
internal suspend fun AcceptedPress.ask(
    audio: SpokenAskLiveAudio,
    pairing: String,
    screen: AskedFrom?,
    stillRecording: () -> Boolean,
    hear: suspend (HeyLifeAudioWindow) -> List<PressTurn>,
    send: suspend (AskRequest, String) -> Unit,
) {
    try {
        val epoch = audio.epoch
        if (!stillRecording()) return
        val clip = audio.pressWindow(press.at, previousAt, pairing) ?: return
        suspend fun allowed() = audio.maySend(clip, pairing) && stillRecording() && epoch == audio.epoch
        if (!allowed()) return
        val turns = withTimeoutOrNull(12_000) { hear(clip) } ?: return
        if (turns.size > 128 || turns.sumOf { it.text.length } > 8_000 ||
            turns.any { it.who !in setOf("owner", "other", "unsure") || it.text.isBlank() } || !allowed()
        ) return
        val input = PressAsk(press.id, Instant.ofEpochMilli(press.at).toString(), turns)
        send(AskRequest(press = input, screen = screen), press.id)
    } catch (e: CancellationException) {
        throw e
    } catch (_: Exception) {
        // Includes an unreadable quiet outbox. Never substitute an empty transcript.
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
