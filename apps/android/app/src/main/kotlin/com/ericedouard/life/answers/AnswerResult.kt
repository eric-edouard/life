package com.ericedouard.life.answers

import com.ericedouard.life.answers.RequestForOwner.ComputerHandoff
import com.ericedouard.life.answers.RequestForOwner.DoneSeen
import kotlinx.serialization.Serializable
import java.time.Instant

/** What `answer_request_for_owner` returns (`host/answer-result.ts`): the proof that his answer was written, what a send
 * did and whether the asker was told. */
@Serializable data class AnswerResult(
    val ref: String,
    val kind: String,
    /** On a hand edit: the version its new card is sent by. */
    val cardVersion: String? = null,
    val changed: Changed? = null,
    val send: Send? = null,
    /** His Send of a card with a time still ahead: it goes then, and nothing went now. */
    val scheduledFor: WireInstant? = null,
    /** His Send of several messages that stopped partway. */
    val stopped: Stopped? = null,
    val asker: Asker? = null,
    /** A Hand over: the agent service's start. */
    val start: AgentChangeResult? = null,
    val doneSeen: DoneSeen? = null,
    val computerHandoff: ComputerHandoff? = null,
    /** The lines his answer wrote, in order. */
    val done: List<Line>? = null,
) {
    @Serializable(with = SendState.Reader::class)
    enum class SendState(override val wire: String) : WireWord {
        SENT("sent"), PENDING("pending"), NOT_SENT("not_sent"), MAY_HAVE_GONE("may_have_gone"), UNKNOWN("unknown");

        object Reader : WireWordReader<SendState>("SendState", entries, UNKNOWN)
    }

    @Serializable data class Send(
        val state: SendState,
        val at: WireInstant? = null,
        val reason: String? = null,
        /** A `not_sent` may be tried again; one that may have gone never is. */
        val canRetry: Boolean? = null,
        /** The message someone wrote since the card was asked, which refused it. */
        val wrote: Wrote? = null,
        /** A `not_sent` because Google refused this account, the draft's own sender: the one to sign in to again. */
        val googleAddress: String? = null,
        /** A `not_sent` because macOS won't let Life use this app: the one to allow. */
        val automationTarget: AutomationTarget? = null,
        val channel: String? = null,
        val to: String? = null,
    )

    /** The Mac app a refused send goes through, which Life must be allowed to use (Privacy & Security, Automation). */
    @Serializable(with = AutomationTarget.Reader::class)
    enum class AutomationTarget(override val wire: String, /** As macOS lists it under Life. */ val appName: String) : WireWord {
        MESSAGES("messages", "Messages"), MAIL("mail", "Mail"), UNKNOWN("unknown", "the app");

        /** Null for an app this version has no words for: it offers nothing. */
        val known: AutomationTarget? get() = takeIf { it != UNKNOWN }

        object Reader : WireWordReader<AutomationTarget>("AutomationTarget", entries, UNKNOWN)
    }

    @Serializable data class Wrote(val at: WireInstant? = null, val by: String? = null, val text: String? = null)

    @Serializable data class Asker(val name: String? = null, val told: String? = null, val why: String? = null)

    @Serializable(with = ReplyOutcome.Reader::class)
    enum class ReplyOutcome(override val wire: String) : WireWord {
        DISCARDED("discarded"), NO_REPLY_NEEDED("no_reply_needed"), UNKNOWN("unknown");

        object Reader : WireWordReader<ReplyOutcome>("ReplyOutcome", entries, UNKNOWN)
    }

    @Serializable data class Changed(
        val answer: String? = null,
        val state: String? = null,
        val voices: Int? = null,
        val conversations: Int? = null,
        val recordedAs: String? = null,
        val ended: Ended? = null,
        /** The instant, or the day, a Later or a Not yet brings it back. */
        val until: String? = null,
        val outcome: ReplyOutcome? = null,
        /** An `adds` answer's calendar event. */
        val added: Outcome? = null,
    ) {
        /** "Back tomorrow 09:00." or "Life asks again Tue 24 Nov.": Life's own time, which can differ from the one shown
         * before the tap. Without `now`, its whole date. */
        fun askAgainLine(clock: HisClock, now: Instant? = null): String? {
            val (at, isDay) = until?.let(clock::parse) ?: return null
            val isLater = answer == AnswerRequest.LATER
            if (isLater && !isDay && now != null) return clock.back(at, now) + "."
            val `when` = if (isDay) clock.day(at) else if (now == null) clock.moment(at) else clock.nearMoment(at, now)
            return if (isLater) "Back $`when`." else "Life asks again $`when`."
        }
    }

    @Serializable data class Ended(val error: String? = null)

    @Serializable data class Outcome(
        val at: WireInstant? = null, val error: String? = null, val eventId: String? = null, val popupsConfirmed: Boolean? = null,
    )

    @Serializable data class Line(
        val kind: String? = null, val at: WireInstant? = null, val error: String? = null, val eventId: String? = null,
        val mark: RatingMark? = null,
    )

    /** `sent` of `of` messages went: `remainder` is the card of the unsent ones, absent when the next may have gone. */
    @Serializable data class Stopped(
        val sent: Int, val of: Int, val remainder: String? = null, val remainderCardVersion: String? = null, val why: String,
    )

    data class EditedCard(val ref: String, val cardVersion: String)

    /** The card his hand edit made, the one a Send answers next, never the withdrawn one. */
    val editedCard: EditedCard? get() = cardVersion?.takeIf { kind == "edited" }?.let { EditedCard(ref, it) }

    /** Life kept the card open: a look that saw nothing sure, or a step still waiting on his computer. */
    val leavesOpen: Boolean get() = scheduledFor != null || if (doneSeen != null) doneSeen.state != DoneSeen.State.SEEN else computerHandoff != null

    val keepsDraftOpen: Boolean get() = leavesOpen || changed?.answer == AnswerRequest.LATER || changed?.state == "open"

    val isSent: Boolean get() = send?.state == SendState.SENT
}

/** What `change_registered_agent` returns (`host/change-registered-agent.ts`), and a Hand over. */
@Serializable data class AgentChangeResult(
    val action: String,
    val state: State,
    val agent: String? = null,
    val move: String? = null,
    val runtime: String? = null,
    val stages: List<Stage>? = null,
    val failed: Failure? = null,
    val nothingRunning: Boolean? = null,
) {
    @Serializable(with = State.Reader::class)
    enum class State(override val wire: String) : WireWord {
        STARTED("started"), DONE("done"), UNCONFIRMED("unconfirmed"), ASKED("asked"), NOT_STARTED("not_started"), UNKNOWN("unknown");

        object Reader : WireWordReader<State>("AgentChangeResult.State", entries, UNKNOWN)
    }

    @Serializable data class Stage(val stage: String, val at: WireInstant? = null, val session: String? = null, val link: String? = null)
    @Serializable data class Failure(val stage: String, val reason: String)
}
