package com.ericedouard.life.thread

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.ericedouard.life.connector.AskResult
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.connector.MainSessionLine
import com.ericedouard.life.connector.ThreadPage
import com.ericedouard.life.connector.answerRequestForOwner
import com.ericedouard.life.connector.askLife
import com.ericedouard.life.connector.readLifeConversation
import java.util.UUID
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.launch

/**
 * His one thread with Life: what the screen holds and the three things it does (read, ask, answer). Everything belongs
 * to one pairing: once the phone is paired again the thread and what was under way are dropped, and an answer to a
 * call of the earlier pairing is ignored. A tap's answer key comes from `keys`, made once and kept until Life answers
 * it, so a retry after a dropped call, a rotation or a restart is the same tap, which Life answers once. `read` hears
 * each page read, with its pairing.
 */
class ThreadModel(
    private val api: () -> LifeAPI?,
    private val keys: AnswerKeys,
    private val scope: CoroutineScope,
    private val read: (String, ThreadPage) -> Unit = { _, _ -> },
) {
    var page by mutableStateOf<ThreadPage?>(null)
        private set
    var problem by mutableStateOf<String?>(null)
        private set
    var asking by mutableStateOf<Asking?>(null)
        private set
    val answering = mutableStateMapOf<String, Answering>()

    /** The pairing what is held belongs to. */
    private var pairingId: String? = null
    private var askGeneration = 0L

    /** His words on their way: Life's latest line about them, or why they did not go. */
    data class Asking(val words: String, val key: String, val line: String, val failure: String? = null)

    sealed interface Answering {
        data object Sending : Answering
        data class Failed(val reason: String) : Answering
    }

    /** The connector of the pairing held now; another pairing than the last drops everything of the last. */
    private fun current(): LifeAPI? {
        val api = api()
        if (api?.pairingId != pairingId) {
            pairingId = api?.pairingId
            page = null
            problem = null
            asking = null
            answering.clear()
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
                read(api.pairingId, newest)
            }
        } catch (e: LifeError) {
            if (holds(api)) problem = e.reason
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

    /** His tap on `option` of card `ref`, `cardVersion` the card as the screen drew it when he tapped, never a newer read. */
    fun answer(ref: String, cardVersion: String?, option: String) {
        val api = current() ?: return
        if (answering[ref] == Answering.Sending) return
        // A card that changed is another answer: its key never brings back what became of the last one.
        val tap = "$option/$cardVersion"
        val key = keys.keyOf(api.pairingId, ref, tap)
        answering[ref] = Answering.Sending
        scope.launch {
            val outcome = try {
                val failure = api.answerRequestForOwner(ref, cardVersion, option, key).failure
                keys.forget(api.pairingId, ref, tap)
                failure
            } catch (e: LifeError) {
                // Not answered for sure: its key is kept, so trying again cannot answer twice.
                if (e is LifeError.StreamDropped || e is LifeError.Failed) "May have gone. ${e.reason}" else e.reason
            }
            if (!holds(api)) return@launch
            if (outcome == null) answering.remove(ref) else answering[ref] = Answering.Failed(outcome)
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
