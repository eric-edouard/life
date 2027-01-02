package com.ericedouard.life.connector

import java.net.URLEncoder

/**
 * Resumes work after an expired or restart-cut runtime approval card (`POST /requests/:id/continue`).
 */
suspend fun LifeAPI.continueRuntimeApproval(id: String) {
    val encoded = URLEncoder.encode(id, "UTF-8").replace("+", "%20")
    val reply = exchange("/requests/$encoded/continue", body = "{}")
    if (reply.code !in 200..299) {
        val reason = reply.text.trim().ifEmpty { "Could not continue task (${reply.code})" }
        throw LifeError.Refused(reason)
    }
}
