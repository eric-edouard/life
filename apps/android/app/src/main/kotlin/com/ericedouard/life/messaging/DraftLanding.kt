package com.ericedouard.life.messaging

import com.ericedouard.life.answers.RequestForOwner
import com.ericedouard.life.answers.isBrokenSetup
import com.ericedouard.life.connector.LifeError
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.launch

/** Where a draft-ready notification lands: its chat (with the draft at the foot) or the card page. */
sealed interface NotifiedDraft {
    data object Card : NotifiedDraft
    data class Chat(val ref: String, val name: String) : NotifiedDraft

    companion object {
        /** Maps a card to its chat landing when it is a plain chat draft with a known chat ref; else [Card]. */
        fun of(card: RequestForOwner): NotifiedDraft =
            if (card.isBrokenSetup || card.reviewFiles.isNotEmpty()) Card else chatOf(card) ?: Card

        /** The chat its draft goes into; null for a mail, or a chat Life did not name. */
        fun chatOf(card: RequestForOwner): Chat? {
            val draft = card.draft?.takeUnless { it.isMail } ?: return null
            val source = draft.channel ?: return null
            val key = card.networkIdentity?.chat?.takeIf { it.isNotBlank() } ?: return null
            return Chat(ChatRef(source, key).description, draft.to)
        }
    }
}

/**
 * Resolves where a draft-ready notification tap lands (Swift `DraftLanding.swift`): neither kind keeps its chat on
 * disk, so one read resolves it before the page draws. It always ends:
 * - read returns a landing -> `Landed(value)` (or `Gone` when null)
 * - Life out of reach (seam says so, or read itself throws unreachable/offline) -> `OutOfReach(why)`, retries once
 *   on `noteReach()` or when the 15 s timer fires if the seam never changed
 * - read fails while in reach, or 15 s passes with no answer in reach -> `Ended("Couldn’t open that draft: <reason>")`
 * - out of reach on the second attempt ends immediately (retries once only).
 */
class DraftLanding<Landing>(
    private val scope: CoroutineScope,
    private val read: suspend () -> Landing?,
    private val whyOutOfReach: () -> String?,
    private val sleep: suspend (Long) -> Unit = { delay(it) },
) {
    sealed interface State<out T> {
        data object Resolving : State<Nothing>
        data class Landed<T>(val value: T) : State<T>
        data object Gone : State<Nothing>
        data class OutOfReach(val why: String) : State<Nothing>
        data class Ended(val reason: String) : State<Nothing>
    }

    private val current = MutableStateFlow<State<Landing>>(State.Resolving)
    val state: StateFlow<State<Landing>> get() = current

    private var attempt = 0
    private var reading: Job? = null
    private var timer: Job? = null

    init {
        start()
    }

    /** Reach changed: out of reach and reachable now, it reads again, once. */
    fun noteReach() {
        if (current.value !is State.OutOfReach || whyOutOfReach() != null || attempt != 1) return
        current.value = State.Resolving
        start()
    }

    fun cancel() {
        reading?.cancel()
        timer?.cancel()
    }

    private fun start() {
        timer?.cancel()
        attempt += 1
        whyOutOfReach()?.let { why ->
            current.value = outOfReach(why)
            return
        }
        val mine = attempt
        reading = scope.launch {
            val next: State<Landing> = try {
                val found = read()
                if (found != null) State.Landed(found) else State.Gone
            } catch (e: CancellationException) {
                throw e
            } catch (t: Throwable) {
                val err = t as? LifeError
                val isUnreachable = err is LifeError.Unreachable || err is LifeError.UnknownPhone || (err as? LifeError.Failed)?.isGateways == true
                val reason = err?.reason ?: t.message?.takeIf { it.isNotBlank() } ?: "Life didn’t answer."
                val seamWhy = whyOutOfReach()
                when {
                    seamWhy != null -> outOfReach(seamWhy)
                    isUnreachable -> outOfReach(reason)
                    else -> ended(reason)
                }
            }
            settle(mine, next)
        }
        timer = scope.launch {
            sleep(TIMEOUT_MILLIS)
            // Out of reach by the read's own error alone: no seam change may arrive, so the timer retries once.
            if (current.value is State.OutOfReach && mine == attempt) {
                noteReach()
                return@launch
            }
            settle(mine, whyOutOfReach()?.let(::outOfReach) ?: ended("Life did not answer in time."))
        }
    }

    private fun settle(attempt: Int, next: State<Landing>) {
        if (attempt != this.attempt || current.value !is State.Resolving) return
        reading?.cancel()
        if (next !is State.OutOfReach) timer?.cancel()
        current.value = next
    }

    private fun outOfReach(why: String): State<Landing> = if (attempt == 1) State.OutOfReach(why) else ended(why)

    private fun ended(reason: String): State<Landing> = State.Ended("Couldn’t open that draft: $reason")

    companion object {
        const val TIMEOUT_MILLIS = 15_000L
    }
}

/** Where a draft-ready tap goes now; null while resolving or waiting for reach. Gone or ended opens the card page. */
val DraftLanding<NotifiedDraft>.end: NotifiedDraft?
    get() = when (val value = state.value) {
        is DraftLanding.State.Landed -> value.value
        DraftLanding.State.Gone, is DraftLanding.State.Ended -> NotifiedDraft.Card
        DraftLanding.State.Resolving, is DraftLanding.State.OutOfReach -> null
    }
