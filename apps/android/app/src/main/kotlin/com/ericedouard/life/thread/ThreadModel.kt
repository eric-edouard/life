package com.ericedouard.life.thread

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.ericedouard.life.ReadCache
import com.ericedouard.life.answers.Answers
import com.ericedouard.life.connector.AskResult
import com.ericedouard.life.connector.AskedFrom
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.connector.MainSessionLine
import com.ericedouard.life.connector.ThreadPage
import com.ericedouard.life.connector.askLife
import com.ericedouard.life.connector.parseThread
import com.ericedouard.life.connector.readLifeConversationText
import java.util.UUID
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/**
 * His one thread with Life: what the screen holds, read and asked. Everything belongs to one pairing: once the phone is
 * paired again the thread and what was under way are dropped, and an answer to a call of the earlier pairing is ignored.
 * His answers to its cards are `answers`', which hears here whether Life can be reached.
 * `reads` holds the last page read, shown until Life answers again; `read` hears each page Life answers with, never a
 * kept one, with its pairing.
 *
 * One read that failed says nothing yet when a page stands: it is tried again a second later.
 */
class ThreadModel(
    private val api: () -> LifeAPI?,
    val answers: Answers,
    private val scope: CoroutineScope,
    private val reads: ReadCache? = null,
    private val hasNetwork: () -> Boolean = { true },
    private val read: suspend (String, ThreadPage) -> Unit = { _, _ -> },
) {
    var page by mutableStateOf<ThreadPage?>(null)
        private set
    var problem by mutableStateOf<String?>(null)
        private set
    var asking by mutableStateOf<Asking?>(null)
        private set
    /** How many pages Life has answered with: a page kept from before is none. */
    var pagesRead by mutableStateOf(0)
        private set
    /** The key of the last ask Life answered. */
    var answered by mutableStateOf<String?>(null)
        private set
    private var failuresInARow by mutableStateOf(0)
    private var missedSince by mutableStateOf<Long?>(null)

    /** Since when Life cannot be reached (epoch milliseconds); null until a second read in a row failed, and once it
     * answers, with a page or a refusal. A 502 or a dropped answer in between is no sign it is back. */
    val outOfReachSince: Long? get() = missedSince.takeIf { failuresInARow > 1 }

    /** Out of reach because this phone has no network, not because the computer does not answer. As the last read, or the
     * network lost, had it: a network that is back says nothing until Life answers, or does not. */
    var isOffline by mutableStateOf(false)
        private set

    /** Why the page on screen is not the newest, when that is not Life out of reach. */
    val staleBecause: String? get() = problem.takeIf { page != null && failuresInARow > 1 && missedSince == null }

    /** The pairing what is held belongs to. */
    private var pairingId: String? = null
    private var askGeneration = 0L

    /** His words on their way: Life's latest line about them, or why they did not go. */
    data class Asking(
        val words: String, val key: String, val line: String, val failure: String? = null, val from: AskedFrom? = null,
        /** Life's first words of the answer have come. */
        val hasBegun: Boolean = false,
    )

    /** The connector of the pairing held now; another pairing than the last drops everything of the last. */
    private fun current(): LifeAPI? {
        val api = api()
        if (api?.pairingId != pairingId) {
            pairingId = api?.pairingId
            page = null
            problem = null
            asking = null
            failuresInARow = 0
            missedSince = null
            isOffline = false
            answered = null
        }
        return api
    }

    /** Whether `api`'s pairing is still the one held: an answer for another is dropped. */
    private fun holds(api: LifeAPI) = current()?.pairingId == api.pairingId

    /** Reads the thread again; false when it could not. What was read last stays on screen, on a failure too. */
    suspend fun refresh(): Boolean {
        val api = current() ?: return true
        if (page == null && reads != null) {
            val kept = withContext(Dispatchers.IO) {
                // A damaged file is no page.
                reads.read(api.pairingId, KEPT)?.let { runCatching { LifeAPI.parseThread(it) }.getOrNull() }
            }
            if (kept != null && holds(api) && page == null) page = kept
        }
        try {
            val text = api.readLifeConversationText()
            val newest = withContext(Dispatchers.Default) { LifeAPI.parseThread(text) }
            if (holds(api)) {
                page = newest
                pagesRead++
                problem = null
                failuresInARow = 0
                missedSince = null
                isOffline = false
                answers.reached()
                read(api.pairingId, newest)
                withContext(Dispatchers.IO) { reads?.write(api.pairingId, KEPT, text) }
            }
            return true
        } catch (e: LifeError) {
            if (holds(api)) {
                problem = e.reason
                failuresInARow++
                // On every failure: a proxy's 502 while the computer is down came over a network this phone has again.
                isOffline = !hasNetwork()
                when (e) {
                    is LifeError.Unreachable -> {
                        missedSince = missedSince ?: System.currentTimeMillis()
                        // From the first miss: no send is offered on a doubt.
                        answers.lost()
                    }
                    is LifeError.Refused, LifeError.UnknownPhone -> missedSince = null
                    else -> {}
                }
            }
            return false
        }
    }

    /** This phone lost its network: out of reach now, with no read to wait for. */
    fun lostNetwork() {
        if (current() == null) return
        missedSince = missedSince ?: System.currentTimeMillis()
        failuresInARow = maxOf(failuresInARow, 2)
        isOffline = true
        answers.lost()
    }

    /** His words to Life, asked from a screen of the app. */
    fun ask(words: String, from: AskedFrom? = null) {
        val api = current() ?: return
        // His words again after a failure are the same ask: the same key.
        val key = asking?.takeIf { it.words == words && it.from?.open == from?.open }?.key ?: UUID.randomUUID().toString()
        val generation = ++askGeneration
        asking = Asking(words, key, "Sending…", from = from)
        scope.launch {
            val lines = Channel<MainSessionLine>(Channel.UNLIMITED)
            val progress = launch {
                for (line in lines) {
                    if (holds(api) && askGeneration == generation) asking = asking?.let { it.copy(line = lineOf(line), hasBegun = it.hasBegun || line is MainSessionLine.Words) }
                }
            }
            var isAnswered = false
            val failure = try {
                val result = api.askLife(words, key, from) { lines.trySend(it) }
                isAnswered = result is AskResult.Reply
                (result as? AskResult.Error)?.what
            } catch (e: LifeError) {
                e.reason
            } finally {
                lines.close()
                progress.cancel()
            }
            progress.join()
            if (!holds(api) || askGeneration != generation) return@launch
            if (isAnswered) answered = key
            asking = if (failure == null) null else asking?.copy(failure = failure)
            refresh()
        }
    }

    private fun lineOf(line: MainSessionLine) = when (line) {
        is MainSessionLine.Status -> if (line.state == "queued") "Waiting for your last ask…" else "Life has it…"
        MainSessionLine.Thinking -> "Thinking…"
        is MainSessionLine.Step -> "${line.verb} ${line.what}…"
        is MainSessionLine.Words -> (asking?.line?.takeIf { !it.endsWith("…") } ?: "") + line.text
    }
    private companion object {
        /** The last page read, among what is kept (`ReadCache`). */
        const val KEPT = "thread"
    }
}
