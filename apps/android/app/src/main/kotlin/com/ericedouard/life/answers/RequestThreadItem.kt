package com.ericedouard.life.answers

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.decodeFromJsonElement
import java.time.Instant

/** How loud Life lets a card notify (`host/owner-requests/owner-request-push.ts`); `NONE`: decided, and quiet for good.
 * No level is no decision in that read, as is a word this app does not know. */
enum class PushLevel(val wire: String) { NONE("none"), PASSIVE("passive"), ACTIVE("active"), TIME_SENSITIVE("time-sensitive") }

/** An ask in the thread (`host/life-thread.ts`): an open card, or one closed that his Undo may still reach. Life works
 * out its state; the phone adds only an answer it holds for later (`AnswerQueue`). */
data class RequestThreadItem(
    val ref: String,
    val at: Instant? = null,
    val state: State = State.UNKNOWN,
    /** Until when his Later holds it. */
    val later: Instant? = null,
    val isOpen: Boolean = true,
    /** The open card; null when this app cannot read it, and then nothing here answers it. */
    val card: RequestForOwner? = null,
    val closed: Closed? = null,
    /** A closed card as he was asked it, when Life still gives it whole. */
    val asked: RequestForOwner? = null,
    /** How loud its notification may be; null: not decided in this read. */
    val pushLevel: PushLevel? = null,
) {
    @Serializable(with = State.Reader::class)
    enum class State(override val wire: String) : WireWord {
        NEEDS_YOU("needs_you"), LATER("later"), UNDER_WAY("under_way"), WAITING_ON_SOMEONE("waiting_on_someone"),
        SETTLED("settled"), OUTDATED("outdated"), UNKNOWN("unknown");

        object Reader : WireWordReader<State>("ThreadRequestState", entries, UNKNOWN)
    }

    /** A closed card: what it was, and what his Undo does. */
    @Serializable data class Closed(
        val title: String? = null,
        val question: String? = null,
        val context: String? = null,
        val options: List<RequestForOwner.Option> = emptyList(),
        val answer: Answer? = null,
        /** "How am I doing?": present when Life asked, `mark` once he said. */
        val rate: Rate? = null,
        val sent: Sent? = null,
        val undo: Undo? = null,
        val withdrawn: Withdrawn? = null,
        /** What his answer's `adds` option made. */
        val added: AnswerResult.Outcome? = null,
        /** How an approved admin command ended (`RequestThreadItem.Closed.Ran`). */
        val ran: Ran? = null,
        val matter: RequestForOwner.MatterRef? = null,
        val onMatters: List<RequestForOwner.MatterRef> = emptyList(),
    ) {
        @Serializable data class Answer(val at: WireInstant? = null, val note: String? = null, val options: List<String> = emptyList())
        @Serializable data class Rate(val mark: RatingMark? = null)
        @Serializable data class Sent(val at: WireInstant? = null)
        /** `line`: what the other side will see, when it deletes a sent message. */
        @Serializable data class Undo(val line: String? = null)
        @Serializable data class Withdrawn(val why: String? = null, val replacedBy: String? = null)
        @Serializable data class Ran(
            val result: Result = Result.UNKNOWN,
            val lastLine: String? = null,
            val error: String? = null,
        ) {
            @Serializable(with = Result.Reader::class)
            enum class Result(override val wire: String) : WireWord {
                DONE("done"), FAILED("failed"), NOTHING("nothing"), UNKNOWN("unknown");

                object Reader : WireWordReader<Result>("Closed.Ran.Result", entries, UNKNOWN)
            }
        }
    }

    val title: String? get() = card?.title ?: closed?.title
    val question: String? get() = card?.question ?: closed?.question
    val context: String? get() = card?.context ?: closed?.context
    val draft: Draft? get() = (card ?: asked)?.draft

    /** The matter this request belongs to, in any state (open, queued, settled, outdated, or draft). */
    val matterRef: RequestForOwner.MatterRef?
        get() = card?.matter ?: asked?.matter ?: closed?.matter
            ?: card?.onMatters?.firstOrNull() ?: asked?.onMatters?.firstOrNull() ?: closed?.onMatters?.firstOrNull()

    val isAnswerable: Boolean get() = state == State.NEEDS_YOU && card != null

    /** He answered it with its send, and Life never saw it go: said on the card wherever and whenever he looks. Words
     * beside the option go to the asker and send nothing. */
    val isSendUnconfirmed: Boolean get() = closed != null && closed.sent == null && closed.answer?.let { given ->
        given.note.isNullOrBlank() && closed.options.any { it.outgoing && it.id in given.options }
    } == true

    /** What his Undo does, when it has one. */
    val undoLine: String? get() = closed?.undo?.let { it.line.orEmpty() }

    companion object {
        /** Null only for an ask with no ref. A missing `isOpen` reads as open, so an ask is never dropped. */
        fun of(o: JsonObject): RequestThreadItem? {
            val request = o["requestForOwner"] as? JsonObject
            val isOpen = o.orNull<Boolean>("isOpen") ?: true
            val card = request?.let { runCatching { wireJson.decodeFromJsonElement<RequestForOwner>(it) }.getOrNull() }
            return RequestThreadItem(
                o.orNull("ref") ?: return null, o.instantOrNull("at"), o.orNull("state") ?: State.UNKNOWN, o.instantOrNull("later"),
                isOpen, card.takeIf { isOpen },
                request?.takeIf { !isOpen }?.let { runCatching { wireJson.decodeFromJsonElement<Closed>(it) }.getOrNull() },
                card.takeIf { !isOpen },
                PushLevel.entries.firstOrNull { it.wire == o.orNull<String>("pushLevel") },
            )
        }

        /** The newest card standing in for `ref`: each one that replaced it, followed while `ask` knows it. */
        fun latestRef(ref: String, ask: (String) -> RequestThreadItem?): String {
            val seen = mutableSetOf(ref)
            var current = ref
            while (true) {
                val next = ask(current)?.closed?.withdrawn?.replacedBy ?: return current
                if (!seen.add(next) || ask(next) == null) return current
                current = next
            }
        }
    }
}
