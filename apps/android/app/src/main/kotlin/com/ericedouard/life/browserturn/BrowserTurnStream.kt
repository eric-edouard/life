package com.ericedouard.life.browserturn

import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.LifeError
import java.net.URLEncoder
import kotlinx.coroutines.Job
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.serialization.SerializationException
import okio.BufferedSource

/**
 * A handed-over page as his computer streams it (`GET /browser-turn/stream`, `BrowserTurnStream.swift`): its state when
 * it changes, its pictures while it moves. What he does still goes by `POST /browser-turn`, which alone says how the
 * turn ended.
 */
internal object BrowserTurnStream {
    sealed interface Heard {
        /** The page with no picture: that comes as a frame. */
        data class State(val view: BrowserTurnView) : Heard

        /** One JPEG. */
        class Frame(val jpeg: ByteArray) : Heard

        /** The stream is over, not always the turn: another device of his may have opened the page. */
        data class Ended(val answer: BrowserTurnAnswer) : Heard
    }

    /** Frames until the stream ends: a length (4 bytes, big endian), a kind and a content. A later Life's kind is skipped. */
    fun readFrames(source: BufferedSource, hear: (Heard) -> Unit) {
        while (!source.exhausted()) {
            val length = source.readInt()
            if (length !in 1..LONGEST) throw LifeError.Failed("Not a frame of the page.")
            val kind = source.readByte().toInt()
            heard(kind, source.readByteArray(length - 1L))?.let(hear)
        }
    }

    private fun heard(kind: Int, content: ByteArray): Heard? = try {
        when (kind) {
            1 -> Heard.State(LifeAPI.json.decodeFromString(content.decodeToString()))
            2 -> Heard.Frame(content)
            5 -> Heard.Ended(LifeAPI.json.decodeFromString(content.decodeToString()))
            else -> null
        }
    } catch (_: SerializationException) {
        throw LifeError.Failed("Not a frame of the page.")
    }

    /** Past any picture of a page: no frame of Life's. */
    private const val LONGEST = 8 * 1024 * 1024
}

/** A handed-over page as it moves, over the Mac link alone as its looks are; [hear] runs on an IO thread. */
internal suspend fun LifeAPI.streamBrowserTurn(
    ref: String,
    cardVersion: String,
    viewport: BrowserTurnViewport?,
    hear: (BrowserTurnStream.Heard) -> Unit,
) {
    fun words(value: String) = URLEncoder.encode(value, "UTF-8")
    val room = viewport?.let { "&width=${it.width}&height=${it.height}" }.orEmpty()
    watch("/browser-turn/stream?ref=${words(ref)}&cardVersion=${words(cardVersion)}$room", PAGE_IDLE_SECONDS, PAGE_LINK_ONLY) { answer ->
        if (answer.code != 200) throw LifeError.Failed("Life answered ${answer.code}.", answer.code)
        BrowserTurnStream.readFrames(answer.body.source(), hear)
    }
}

/**
 * Keeps one page's stream open beside its looks. A drop opens it again, quietly: the looks carry the page meanwhile. A
 * computer that doesn't stream, or ended the stream, is not asked again until the page is next followed.
 */
internal class BrowserTurnLive(private val againMs: Long = 2_000L) {
    /** The stream carries the page now: the looks only check on it. */
    var isLive = false
        private set

    /** How much was heard so far, for a look to know whether the page moved on while it was away. */
    var heardCount = 0
        private set

    private var reading: Job? = null

    /** The latest [run]: an earlier one still letting go changes nothing. */
    private var round = 0

    /** Streams until the caller leaves, the stream says it is over, or his computer can't stream. [quiet]: it no longer carries the page. */
    suspend fun run(
        open: suspend ((BrowserTurnStream.Heard) -> Unit) -> Unit,
        quiet: () -> Unit,
        hear: (BrowserTurnStream.Heard) -> Unit,
    ) {
        round += 1
        val mine = round
        var silent = 0
        try {
            while (true) {
                val before = heardCount
                val isWorthAgain = connect(open, hear)
                isLive = false
                quiet()
                if (!isWorthAgain) return
                silent = if (heardCount == before) (silent + 1).coerceAtMost(MOST_WAITS) else 1
                delay(againMs * silent)
            }
        } finally {
            if (mine == round) isLive = false
        }
    }

    /** A look found no way to his computer: what is open is dead, whatever it says. */
    fun drop() {
        isLive = false
        reading?.cancel()
    }

    /** Whether to open it again once it is over. */
    private suspend fun connect(
        open: suspend ((BrowserTurnStream.Heard) -> Unit) -> Unit,
        hear: (BrowserTurnStream.Heard) -> Unit,
    ): Boolean = coroutineScope {
        val heard = Channel<BrowserTurnStream.Heard>(Channel.UNLIMITED)
        var failure: LifeError? = null
        val job = launch {
            try {
                open { heard.trySend(it) }
            } catch (e: LifeError) {
                failure = e
            } finally {
                heard.close()
            }
        }
        reading = job
        for (one in heard) {
            if (job.isCancelled) break
            heardCount += 1
            if (one is BrowserTurnStream.Heard.Ended) {
                isLive = false
                job.cancel()
                hear(one)
                return@coroutineScope false
            }
            isLive = true
            hear(one)
        }
        job.join()
        failure?.isPassing ?: true
    }

    private val LifeError.isPassing: Boolean
        get() = this is LifeError.Unreachable || this is LifeError.StreamDropped || this is LifeError.TimedOut ||
            this is LifeError.Failed && isGateways

    private companion object {
        const val MOST_WAITS = 15
    }
}

/** A page at rest sends nothing. A look goes out every few seconds beside it and notices a dead connection first. */
private const val PAGE_IDLE_SECONDS = 300L
private const val PAGE_LINK_ONLY = "Your computer shows this page only to a phone paired by its QR code."
