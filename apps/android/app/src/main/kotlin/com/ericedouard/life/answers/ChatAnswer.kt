package com.ericedouard.life.answers

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonObject

/**
 * Contract for an owner-composed chat message card submitted via `submit_request_for_owner` (`typed` part).
 * Implemented by `messaging.OwnerComposedMessage` so `answers` never depends on `messaging`.
 */
interface TypedMessageCard {
    val hasSeenUpTo: Boolean
    val sameSecond: List<String>?
    val hasFiles: Boolean
    fun withSameSecond(ids: List<String>): TypedMessageCard
    fun toTypedJson(): JsonObject

    companion object {
        const val SEND = "send"
    }
}

/** `submit_request_for_owner`'s answer to a typed card: its ref and `cardVersion`. */
@Serializable data class OwnerMessageSubmission(val ref: String, val cardVersion: String)

/** Submits the owner's own typed message card (`submit_request_for_owner` `typed`, with NO answer key). */
fun interface TypedSubmitCall {
    suspend fun submit(card: TypedMessageCard, pairingId: String): OwnerMessageSubmission
}

/** An answer to one of Life's drafts from a chat page (`ChatAnswer` in `ChatSends.swift`). */
sealed interface ChatAnswer {
    val request: AnswerRequest

    /** An outgoing send answer: checks Life reach AND the draft's own network reach. */
    data class Card(override val request: AnswerRequest) : ChatAnswer

    /** An answer that sends nothing outward (`revise`, `later`, `no-reply`): checks Life reach alone. */
    data class SendsNothing(override val request: AnswerRequest) : ChatAnswer
}

/** Outcome of `Answers`'s chat-send door entries so callers distinguish never-asked from asked-and-answered. */
sealed interface ChatAnswerEnd {
    data object OutOfReach : ChatAnswerEnd
    data class NotAsked(val reason: String) : ChatAnswerEnd
    data class Answered(val ref: String, val state: ActionState) : ChatAnswerEnd

    /** Life took the answer (a quick edit used, never offered again here). */
    val isTaken: Boolean get() = this is Answered && state is ActionState.Succeeded

    /** Life refused it because the draft is no longer the one he saw. */
    val isDraftChanged: Boolean get() = ((this as? Answered)?.state as? ActionState.Failed)?.failure?.isDraftChanged == true

    /** Why a one-tap send didn't go, in plain words; null once it went. */
    val whyNotSent: String?
        get() = when (this) {
            OutOfReach -> "Life or the chat’s app is out of reach"
            is NotAsked -> reason
            is Answered -> when {
                DraftDelivery.of(state) == DraftDelivery.Sent -> null
                state is ActionState.Failed -> state.failure.reason
                else -> "It wasn’t confirmed"
            }
        }
}
