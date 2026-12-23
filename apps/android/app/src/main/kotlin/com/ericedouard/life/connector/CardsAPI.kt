package com.ericedouard.life.connector

import com.ericedouard.life.answers.AnswerRequest

/** His answer to one card, under the key of that one tap: Life's text (`AnswerResult`). `onProgress` hears each step.
 * Only `Answers` calls it: it decides what may leave. */
suspend fun LifeAPI.answerRequestForOwner(request: AnswerRequest, answerKey: String, onProgress: (String) -> Unit): String =
    call("answer_request_for_owner", request.arguments, answerKey, onProgress = onProgress)
