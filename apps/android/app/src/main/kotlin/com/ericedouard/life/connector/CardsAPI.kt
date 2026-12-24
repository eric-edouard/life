package com.ericedouard.life.connector

import com.ericedouard.life.answers.AnswerRequest
import com.ericedouard.life.messaging.OwnerComposedMessage
import com.ericedouard.life.messaging.OwnerMessageSubmission
import kotlinx.serialization.json.buildJsonObject

/** His answer to one card, under the key of that one tap: Life's text (`AnswerResult`). `onProgress` hears each step.
 * Only `Answers` calls it: it decides what may leave. */
suspend fun LifeAPI.answerRequestForOwner(request: AnswerRequest, answerKey: String, onProgress: (String) -> Unit): String =
    call("answer_request_for_owner", request.arguments, answerKey, onProgress = onProgress)

/**
 * Submits the owner's own typed chat message (`submit_request_for_owner` `typed` part).
 * Intentionally carries **no `answerKey`**: a lost ask leaves a card nobody answers, and it lapses safely.
 * Only `Answers` calls it.
 */
suspend fun LifeAPI.submitTypedMessage(card: OwnerComposedMessage): OwnerMessageSubmission {
    val text = call(
        tool = "submit_request_for_owner",
        arguments = buildJsonObject { put("typed", card.toTypedJson()) },
        answerKey = null,
        isChange = true,
    )
    return failingAsLifeError { LifeAPI.json.decodeFromString(text) }
}
