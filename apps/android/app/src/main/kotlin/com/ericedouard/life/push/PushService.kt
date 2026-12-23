package com.ericedouard.life.push

import com.ericedouard.life.Store
import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage
import kotlinx.coroutines.runBlocking

/** Where Google's push service reaches Life. Android keeps the phone awake until each call returns, off the main thread. */
class PushService : FirebaseMessagingService() {
    override fun onMessageReceived(message: RemoteMessage) {
        val push = Push.of(message.data) ?: return
        runBlocking { Store.of(this@PushService).pushWake.came(push) }
    }

    /** Google dropped pushes this phone was too long away for. */
    override fun onDeletedMessages() = NewsWorker.start(this)

    // Google calls this deprecated in favour of its installation ids, which would name this phone the same way.
    @Suppress("OVERRIDE_DEPRECATION")
    override fun onNewToken(token: String) {
        Store.of(this).pushToken.changed()
        PushTokenWorker.start(this)
    }
}
