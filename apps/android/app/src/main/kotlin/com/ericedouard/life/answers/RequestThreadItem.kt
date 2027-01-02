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
        NEEDS_YOU("needs_you"), LATER("later"), SCHEDULED("scheduled"), UNDER_WAY("under_way"), WAITING_ON_SOMEONE("waiting_on_someone"),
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
        /** When a multi-message send stopped partway: how many went, out of how many, and the short reason. */
        val stopped: AnswerResult.Stopped? = null,
        val undo: Undo? = null,
        val withdrawn: Withdrawn? = null,
        /** What his answer's `adds` option made. */
        val added: AnswerResult.Outcome? = null,
        /** How an approved admin command ended (`RequestThreadItem.Closed.Ran`). */
        val ran: Ran? = null,
        val purchaseResult: PurchaseResult? = null,
        val matter: RequestForOwner.MatterRef? = null,
        val onMatters: List<RequestForOwner.MatterRef> = emptyList(),
        val plugin: RequestForOwner.PluginCard? = null,
        val runtimeApproval: RequestForOwner.RuntimeApproval? = null,
        val continuedAt: String? = null,
    ) {
        @Serializable data class Answer(val at: WireInstant? = null, val note: String? = null, val options: List<String> = emptyList(), val via: String? = null)
        @Serializable data class Rate(val mark: RatingMark? = null)
        @Serializable data class Sent(val at: WireInstant? = null)
        /** `line`: what the other side will see, when it deletes a sent message. */
        @Serializable data class Undo(val line: String? = null)
        @Serializable data class Withdrawn(
            val why: String? = null,
            val replacedBy: String? = null,
            /** His own message in the chat took the draft's place. */
            val ownMessage: OwnMessage? = null,
        )
        /** `isSent` false: it may have gone. `words`: its bubbles, null when Life has none to show. */
        @Serializable data class OwnMessage(val at: WireInstant, val isSent: Boolean, val words: List<String>? = null)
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

    /** His own message that took the place of its draft. */
    val ownMessage: Closed.OwnMessage? get() = closed?.withdrawn?.ownMessage

    /** "You answered Ben", or that his own message may have gone; null when no message of his took its place. */
    val ownMessageLine: String? get() = ownMessage?.let { own ->
        val name = (asked?.head?.name ?: asked?.draft?.to).orEmpty().trim()
        if (!own.isSent) "Your message may have gone" else if (name.isEmpty()) "You answered" else "You answered $name"
    }

    /** "Signed in to example.com for <task>" when Life signed in without asking (`via: "auto"`). */
    val autoSignInLine: String? get() {
        if (closed?.answer?.via != "auto") return null
        val site = (asked ?: card)?.needs?.firstNotNullOfOrNull { it.signInSite } ?: return null
        val task = title.orEmpty().trim()
        return if (task.isEmpty()) "Signed in to $site" else "Signed in to $site for $task"
    }

    /** How it stands once closed, in the words Life's record says over a reply to it (`lineOf`, `reply-about.ts`); null while it is open. */
    val replyLine: String? get() = when {
        closed == null -> null
        closed.sent != null -> "Sent"
        ownMessage != null -> "Answered"
        closed.withdrawn != null || state == State.OUTDATED -> "No longer needed"
        closed.answer == null || asked?.doneSeen?.state == RequestForOwner.DoneSeen.State.SEEN -> "Done"
        closed.options.any { it.discards && it.id in closed.answer.options } -> "Discarded"
        else -> "Answered"
    }

    val title: String? get() = card?.title ?: closed?.title
    val question: String? get() = card?.question ?: closed?.question
    val context: String? get() = card?.context ?: closed?.context
    val draft: Draft? get() = (card ?: asked)?.draft
    val pluginCard: RequestForOwner.PluginCard? get() = card?.plugin ?: asked?.plugin ?: closed?.plugin

    /** The matter this request belongs to, in any state (open, queued, settled, outdated, or draft). */
    val matterRef: RequestForOwner.MatterRef?
        get() = card?.matter ?: asked?.matter ?: closed?.matter
            ?: card?.onMatters?.firstOrNull() ?: asked?.onMatters?.firstOrNull() ?: closed?.onMatters?.firstOrNull()

    val isAnswerable: Boolean get() = state == State.NEEDS_YOU && card != null

    /** True when this closed card is a lapsed or withdrawn runtime approval that has not been continued yet. */
    val canContinueRuntimeApproval: Boolean
        get() = !isAnswerable && state == State.OUTDATED && closed?.answer == null &&
            (asked?.runtimeApproval ?: closed?.runtimeApproval ?: card?.runtimeApproval) != null &&
            (asked?.continuedAt ?: closed?.continuedAt ?: card?.continuedAt) == null

    /** Its words are his to change: open, or approved and still waiting for its time. */
    val takesHandEdit: Boolean get() = isAnswerable || (state == State.SCHEDULED && card != null)

    /** He answered it with its send, and Life never saw it go: said on the card wherever and whenever he looks. Words
     * beside the option go to the asker and send nothing. */
    val isSendUnconfirmed: Boolean get() = closed != null && closed.sent == null && closed.answer?.let { given ->
        given.note.isNullOrBlank() && closed.options.any { it.outgoing && it.id in given.options }
    } == true

    /** What his Undo does, when it has one. */
    val undoLine: String? get() = closed?.undo?.let { it.line.orEmpty() }

    /** Synthesizes the closed parent and open local remainder card between a partial stop and the host's refresh. */
    fun stopped(
        stopped: AnswerResult.Stopped,
        request: AnswerRequest,
        words: List<String>,
        at: Instant,
    ): Pair<RequestThreadItem, RequestThreadItem>? {
        val remRef = stopped.remainder ?: return null
        val openCard = card ?: return null
        val sentCount = stopped.sent.coerceIn(0, words.size)
        val unsent = words.drop(sentCount)
        if (unsent.isEmpty()) return null
        val draftWithWords = openCard.draft?.let { d ->
            d.copy(text = unsent.singleOrNull(), bubbles = unsent.takeIf { it.size > 1 })
        }
        val askedDraft = openCard.draft?.let { d ->
            d.copy(text = words.singleOrNull(), bubbles = words.takeIf { it.size > 1 })
        }
        val askedWithEdits = openCard.copy(draft = askedDraft)
        val closedParent = RequestThreadItem(
            ref = ref,
            at = this.at,
            state = State.SETTLED,
            isOpen = false,
            card = null,
            closed = Closed(
                title = title,
                question = question,
                context = openCard.context,
                options = openCard.options,
                answer = Closed.Answer(at = at, note = request.note, options = request.options),
                stopped = stopped,
                matter = openCard.matter,
                onMatters = openCard.onMatters,
            ),
            asked = askedWithEdits,
        )
        val remCard = askedWithEdits.copy(
            ref = remRef,
            cardVersion = stopped.remainderCardVersion ?: openCard.cardVersion,
            remainderOf = ref,
            draft = draftWithWords,
        )
        val remainder = RequestThreadItem(
            ref = remRef,
            at = at,
            state = State.NEEDS_YOU,
            isOpen = true,
            card = remCard,
        )
        return closedParent to remainder
    }

    companion object {
        /** Null only for an ask with no ref. A missing `isOpen` reads as open, so an ask is never dropped. */
        fun of(o: JsonObject): RequestThreadItem? {
            val request = o["requestForOwner"] as? JsonObject
            val isOpen = o.orNull<Boolean>("isOpen") ?: true
            val card = request?.let { runCatching { wireJson.decodeFromJsonElement<RequestForOwner>(it) }.getOrNull() }
            val closed = request?.takeIf { !isOpen }?.let { runCatching { wireJson.decodeFromJsonElement<Closed>(it) }.getOrNull() }
            // He dealt with it himself: settled like a draft he sent, never out of date.
            val isAnsweredByHim = closed?.withdrawn?.ownMessage?.isSent == true
            return RequestThreadItem(
                o.orNull("ref") ?: return null, o.instantOrNull("at"), if (isAnsweredByHim) State.SETTLED else o.orNull("state") ?: State.UNKNOWN, o.instantOrNull("later"),
                isOpen, card.takeIf { isOpen },
                closed,
                card.takeIf { !isOpen },
                PushLevel.entries.firstOrNull { it.wire == o.orNull<String>("pushLevel") },
            )
        }

        /** The newest card standing in for `ref`: each `replacedBy` or `remainderOf` child, followed while `ask` knows it.
         * One his own message took the place of stands for itself. */
        fun latestRef(
            ref: String,
            ask: (String) -> RequestThreadItem?,
            remainderChild: (String) -> String? = { null },
        ): String {
            val seen = mutableSetOf(ref)
            var current = ref
            while (true) {
                val item = ask(current)?.takeIf { it.ownMessage == null } ?: return current
                val next = item.closed?.withdrawn?.replacedBy ?: item.card?.replacedBy ?: remainderChild(current) ?: return current
                if (!seen.add(next) || ask(next) == null) return current
                current = next
            }
        }
    }
}

/** Confirmed bubbles and stop reason gathered by walking a remainder card's `remainderOf` ancestors. */
data class RemainderChain(val sentBubbles: List<String>, val why: String?) {
    /** `"2 of 4 sent. Lena wrote since."` for the remaining unsent bubbles. */
    fun stopLine(remaining: Int): String? {
        if (sentBubbles.isEmpty()) return null
        val total = sentBubbles.size + remaining
        val cleanWhy = why?.trim().orEmpty()
        if (cleanWhy.isEmpty()) return "${sentBubbles.size} of $total sent."
        val end = if (cleanWhy.last() in ".!?") cleanWhy else "$cleanWhy."
        return "${sentBubbles.size} of $total sent. $end"
    }

    companion object {
        /** Walks `remainderOf` backward from `item` (cycle- and missing-link-guarded). Returns null when `item` is not
         * a remainder or has no closed ancestor in `ask`. */
        fun of(item: RequestThreadItem, ask: (String) -> RequestThreadItem?): RemainderChain? {
            val firstParent = (item.card ?: item.asked)?.remainderOf ?: return null
            val seen = mutableSetOf(item.ref)
            var cursor: String? = firstParent
            val segments = mutableListOf<List<String>>()
            var immediateWhy: String? = null
            while (cursor != null && seen.add(cursor)) {
                val parent = ask(cursor) ?: break
                val words = (parent.asked ?: parent.card)?.draft?.bubbleWords.orEmpty()
                val stopped = parent.closed?.stopped
                if (stopped != null) {
                    if (immediateWhy == null) immediateWhy = stopped.why
                    val taken = stopped.sent.coerceIn(0, words.size)
                    if (taken > 0) segments += words.take(taken)
                }
                cursor = (parent.asked ?: parent.card)?.remainderOf
            }
            val prior = segments.asReversed().flatten()
            if (prior.isEmpty() && immediateWhy == null) return null
            return RemainderChain(prior, immediateWhy)
        }
    }
}
