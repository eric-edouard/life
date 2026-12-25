package com.ericedouard.life.push

import com.ericedouard.life.Store
import com.ericedouard.life.settings.phone.PhoneReport
import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage
import kotlinx.coroutines.runBlocking

/** Where Google's push service reaches Life. Android keeps the phone awake until each call returns, off the main thread. */
class PushService : FirebaseMessagingService() {
    override fun onMessageReceived(message: RemoteMessage) {
        val push = Push.of(message.data) ?: return
        val store = Store.of(this@PushService)
        store.reportProgress(
            PhoneReport.pushEvent(push.kind.telemetryKind, "received", phoneBuild = store.phoneBuild),
        )
        runBlocking { store.pushWake.came(push) }
    }

    /** Google dropped pushes this phone was too long away for. */
    override fun onDeletedMessages() {
        val store = Store.of(this)
        store.reportProgress(PhoneReport.pushEvent("news", "deleted", phoneBuild = store.phoneBuild))
        NewsWorker.start(this)
    }

    // Google calls this deprecated in favour of its installation ids, which would name this phone the same way.
    @Suppress("OVERRIDE_DEPRECATION")
    override fun onNewToken(token: String) {
        Store.of(this).pushToken.changed()
        PushTokenWorker.start(this)
    }
}
