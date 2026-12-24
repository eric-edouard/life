package com.ericedouard.life.answers

import com.ericedouard.life.messaging.OwnerComposedMessage
import com.ericedouard.life.messaging.OwnerMessageSubmission

/** Submits the owner's own typed message card (`submit_request_for_owner` `typed`, with NO answer key). */
fun interface TypedSubmitCall {
    suspend fun submit(card: OwnerComposedMessage, pairingId: String): OwnerMessageSubmission
}

/** Outcome of `Answers`'s typed-card door entries so callers distinguish never-asked from asked-and-answered. */
sealed interface ChatAnswerEnd {
    data object OutOfReach : ChatAnswerEnd
    data class NotAsked(val reason: String) : ChatAnswerEnd
    data class Answered(val ref: String, val state: ActionState) : ChatAnswerEnd
}
