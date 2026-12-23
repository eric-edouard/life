package com.ericedouard.life.thread

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.ericedouard.life.answers.Answers
import com.ericedouard.life.connector.AskResult
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.connector.MainSessionLine
import com.ericedouard.life.connector.ThreadPage
import com.ericedouard.life.connector.askLife
import com.ericedouard.life.connector.readLifeConversation
import java.util.UUID
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.launch

/**
 * His one thread with Life: what the screen holds, read and asked. Everything belongs to one pairing: once the phone is
 * paired again the thread and what was under way are dropped, and an answer to a call of the earlier pairing is ignored.
 * His answers to its cards are `answers`', which hears here whether Life can be reached. `read` hears each page read,
 * with its pairing.
 */
class ThreadModel(
    private val api: () -> LifeAPI?,
    val answers: Answers,
    private val scope: CoroutineScope,
    private val read: (String, ThreadPage) -> Unit = { _, _ -> },
) {
    var page by mutableStateOf<ThreadPage?>(null)
        private set
    var problem by mutableStateOf<String?>(null)
        private set
    var asking by mutableStateOf<Asking?>(null)
        private set

    /** The pairing what is held belongs to. */
    private var pairingId: String? = null
    private var askGeneration = 0L

    /** His words on their way: Life's latest line about them, or why they did not go. */
    data class Asking(val words: String, val key: String, val line: String, val failure: String? = null)

    /** The connector of the pairing held now; another pairing than the last drops everything of the last. */
    private fun current(): LifeAPI? {
        val api = api()
        if (api?.pairingId != pairingId) {
            pairingId = api?.pairingId
            page = null
            problem = null
            asking = null
        }
        return api
    }

    /** Whether `api`'s pairing is still the one held: an answer for another is dropped. */
    private fun holds(api: LifeAPI) = current()?.pairingId == api.pairingId

    suspend fun refresh() {
        val api = current() ?: return
        try {
            val newest = api.readLifeConversation()
            if (holds(api)) {
                page = newest
                problem = null
                answers.reached()
                read(api.pairingId, newest)
            }
        } catch (e: LifeError) {
            if (holds(api)) {
                problem = e.reason
                if (e is LifeError.Unreachable) answers.lost()
            }
        }
    }

    fun ask(words: String) {
        val api = current() ?: return
        // His words again after a failure are the same ask: the same key.
        val key = asking?.takeIf { it.words == words }?.key ?: UUID.randomUUID().toString()
        val generation = ++askGeneration
        asking = Asking(words, key, "Sending…")
        scope.launch {
            val lines = Channel<MainSessionLine>(Channel.UNLIMITED)
            val progress = launch {
                for (line in lines) {
                    if (holds(api) && askGeneration == generation) asking = asking?.copy(line = lineOf(line))
                }
            }
            val failure = try {
                val result = api.askLife(words, key) { lines.trySend(it) }
                (result as? AskResult.Error)?.what
            } catch (e: LifeError) {
                e.reason
            } finally {
                lines.close()
                progress.cancel()
            }
            progress.join()
            if (!holds(api) || askGeneration != generation) return@launch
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
}
