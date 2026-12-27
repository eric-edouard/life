package com.ericedouard.life.answers

import com.ericedouard.life.messaging.OwnerComposedMessage
import com.ericedouard.life.messaging.OwnerMessageSubmission
import kotlinx.serialization.json.buildJsonObject
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.failingAsLifeError

/** His answer to one card, under the key of that one tap: Life's text (`AnswerResult`). `onProgress` hears each step.
 * Only `Answers` calls it: it decides what may leave. */
suspend fun LifeAPI.answerRequestForOwner(request: AnswerRequest, answerKey: String, onProgress: (String) -> Unit): String =
    call("answer_request_for_owner", request.arguments, answerKey, isFromChat = request.isFromChat, onProgress = onProgress)

/** Extended timeout for typed card submissions carrying file attachments (matches Swift's 300 s wait). */
internal const val SUBMIT_FILES_SILENCE_SECONDS = 300L

internal fun submitSilenceSeconds(card: OwnerComposedMessage): Long? =
    if (!card.draft.files.isNullOrEmpty()) SUBMIT_FILES_SILENCE_SECONDS else null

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
        silenceSeconds = submitSilenceSeconds(card),
    )
    return failingAsLifeError { LifeAPI.json.decodeFromString(text) }
}
