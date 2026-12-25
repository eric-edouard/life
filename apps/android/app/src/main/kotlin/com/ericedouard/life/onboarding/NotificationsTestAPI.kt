package com.ericedouard.life.onboarding

import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.failingAsLifeError
import kotlinx.coroutines.delay
import kotlinx.serialization.Serializable

@Serializable
private data class NotificationsTestResponse(val sent: Boolean = false)

/**
 * Triggers one real test notification (`POST /notifications-test`, `prove-notifications-route.ts`) right after
 * notifications permission is allowed in setup. Returns whether the push service accepted it.
 */
suspend fun LifeAPI.sendTestNotification(): Boolean {
    val reply = exchange("/notifications-test", body = "{}")
    if (reply.code !in 200..299) return false
    return runCatching { failingAsLifeError { LifeAPI.json.decodeFromString<NotificationsTestResponse>(reply.text).sent } }
        .getOrDefault(false)
}

/** Pure runner for `LifeStore+FirstNotification.swift`: waits briefly for the push token to reach the computer, then sends once. */
internal suspend fun runFirstNotification(
    isTokenSent: () -> Boolean,
    isReachable: () -> Boolean,
    send: suspend () -> Boolean,
    waitOnce: suspend () -> Unit = { delay(1_000L) },
    maxTries: Int = 10,
): Boolean {
    for (attempt in 0 until maxTries) {
        if (isTokenSent()) break
        waitOnce()
    }
    if (!isTokenSent() || !isReachable()) return false
    return runCatching { send() }.getOrDefault(false)
}

/** Fires one real notification after setup grants permission, without blocking the screen or nagging on failure. */
suspend fun showFirstNotification(
    currentPairingId: () -> String?,
    isTokenSentToCurrent: () -> Boolean,
    api: () -> LifeAPI?,
    isReachable: () -> Boolean,
) {
    val pairingId = currentPairingId() ?: return
    runFirstNotification(
        isTokenSent = { currentPairingId() == pairingId && isTokenSentToCurrent() },
        isReachable = isReachable,
        send = {
            val activeApi = api()?.takeIf { it.pairingId == pairingId } ?: return@runFirstNotification false
            activeApi.sendTestNotification()
        },
    )
}
