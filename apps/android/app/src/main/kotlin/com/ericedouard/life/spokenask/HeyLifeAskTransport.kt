package com.ericedouard.life.spokenask

import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.pendant.attempt
import com.ericedouard.life.thread.AskCode
import com.ericedouard.life.thread.AskRequest
import com.ericedouard.life.thread.AskResult
import com.ericedouard.life.thread.AskedFrom
import com.ericedouard.life.thread.MainSessionAct
import com.ericedouard.life.thread.MainSessionLine
import com.ericedouard.life.thread.askLife
import java.time.Instant
import java.util.UUID
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.contentOrNull

/**
 * Bridges verified "Hey Life" spoken asks, cancellations, and stops onto `ask_life`.
 */
internal class HeyLifeAskTransport(
    private val scope: CoroutineScope,
    private val api: () -> LifeAPI?,
    private val readScreenInFront: () -> AskedFrom? = { null },
    private val onLiveVoiceAct: () -> Unit = {},
) {
    /** What stood in front of him as he said the wake of the ask heard now, kept for its words however late they go. In
     * memory alone: an ask the app no longer remembers names no screen, never the one in front by then. */
    private var heard: Pair<String, AskedFrom?>? = null

    fun heard(askId: String) {
        heard = askId to readScreenInFront()
    }

    suspend fun sendVerified(
        send: HeyLifeVerifiedSend,
        onProgress: (HeyLifeSendOutcome) -> Unit,
    ): HeyLifeSendOutcome {
        val activeApi = api() ?: return HeyLifeSendOutcome.Held("Waiting for a connection")
        val answerKey = UUID.nameUUIDFromBytes(
            "hey-life-ask:${send.askId}:${send.speechStartMs}".toByteArray(Charsets.UTF_8),
        ).toString()
        var currentEntry: Int? = null
        val raw = try {
            activeApi.askLife(
                AskRequest(
                    words = send.text,
                    wroteAt = Instant.ofEpochMilli(send.wroteAtMs),
                    wakeStart = Instant.ofEpochMilli(send.wakeStartMs),
                    speechStart = Instant.ofEpochMilli(send.speechStartMs),
                    screen = heard?.takeIf { it.first == send.askId }?.second,
                    closed = if (send.isClosed) true else null,
                    isPartlyUnconfirmed = if (send.isPartlyUnconfirmed) true else null,
                ),
                answerKey = answerKey,
                onLine = { line ->
                    when (line) {
                        is MainSessionLine.Thinking -> {
                            line.entry?.let {
                                currentEntry = it
                                scope.launch(Dispatchers.Main.immediate) { onProgress(HeyLifeSendOutcome.Answering(it)) }
                            }
                        }
                        is MainSessionLine.Step -> {
                            currentEntry?.let { entry ->
                                val step = listOf(line.verb, line.what).filter { it.isNotBlank() }.joinToString(" ")
                                scope.launch(Dispatchers.Main.immediate) {
                                    onProgress(HeyLifeSendOutcome.Answering(entry, step.ifEmpty { null }))
                                }
                            }
                        }
                        else -> Unit
                    }
                },
            )
        } catch (e: LifeError) {
            return HeyLifeSendOutcome.Held(e.message ?: "Waiting for a connection")
        }
        return when (val result = AskResult.parse(raw)) {
            is AskResult.Reply -> {
                if (result.acts.any { it is MainSessionAct.LiveVoice }) {
                    scope.launch(Dispatchers.Main.immediate) { onLiveVoiceAct() }
                }
                HeyLifeSendOutcome.Answered(result.entry, result.text.lineSequence().firstOrNull()?.take(120))
            }
            is AskResult.Error -> if (result.entry != null) {
                HeyLifeSendOutcome.EntryEnded(result.entry, result.what, canContinue = result.code == AskCode.INTERRUPTED)
            } else {
                HeyLifeSendOutcome.Held(result.what)
            }
            AskResult.Working -> HeyLifeSendOutcome.Accepted
        }
    }

    suspend fun cancelTurn(wakeStartMs: Long, wroteAtMs: Long, cancelReason: String? = null): Boolean {
        val activeApi = api() ?: return false
        return attempt {
            activeApi.askLife(
                AskRequest(
                    stop = true,
                    cancelReason = cancelReason,
                    wakeStart = Instant.ofEpochMilli(wakeStartMs),
                    wroteAt = Instant.ofEpochMilli(wroteAtMs),
                ),
            )
        }.isSuccess
    }

    suspend fun stopTurn(wakeStartMs: Long): Pair<Boolean, String?> {
        val activeApi = api() ?: return (false to "Not paired.")
        val raw = attempt {
            activeApi.askLife(AskRequest(stop = true, wakeStart = Instant.ofEpochMilli(wakeStartMs)))
        }.getOrNull() ?: return (false to "Couldn’t stop right now.")
        val obj = runCatching { LifeAPI.json.decodeFromString<JsonObject>(raw) }.getOrNull()
        val done = (obj?.get("done") as? JsonPrimitive)?.booleanOrNull == true
        val why = (obj?.get("why") as? JsonPrimitive)?.contentOrNull
        return done to if (done) null else (why ?: "Couldn’t stop right now.")
    }
}
