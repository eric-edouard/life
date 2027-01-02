package com.ericedouard.life

import android.graphics.Bitmap
import com.ericedouard.life.answers.Party
import com.ericedouard.life.connector.AskedFrom
import com.ericedouard.life.messaging.ChatNotificationPayload
import com.ericedouard.life.push.Push

/**
 * Live-app hooks attached while `App` is running and detached atomically on `App.onCleared()`.
 * Replaces individual `@Volatile` callback properties on `Store` so foreground state never leaks or half-detaches.
 */
internal interface ForegroundHooks {
    fun faceBitmap(party: Party): Bitmap? = null
    fun chatPictureBitmap(id: String): Bitmap? = null
    fun onLiveVoiceRefreshThread() {}
    fun onBeforeLiveVoiceStart() {}
    fun showsHiddenInLife(): Boolean = false
    fun hiddenEpoch(): Long = 0L
    fun isUpdatingComputer(): Boolean = false
    fun readScreenInFront(): AskedFrom? = null
    suspend fun stopInThread(askKey: String): Boolean? = null
    suspend fun showInFront(): Boolean = false
    suspend fun showUnlock() {}
    suspend fun onForegroundPush(push: Push): Boolean = false
    suspend fun onForegroundChat(push: Push, payload: ChatNotificationPayload): Boolean = false
}

/** Process-scoped holder of the active `App`'s [ForegroundHooks]. */
internal class ForegroundBridge {
    @Volatile private var active: ForegroundHooks? = null

    val current: ForegroundHooks? get() = active

    fun attach(hooks: ForegroundHooks) {
        active = hooks
    }

    fun detach(hooks: ForegroundHooks) {
        if (active === hooks) active = null
    }
}
