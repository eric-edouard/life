package com.ericedouard.life.pendant

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

/** A reboot or an update of the app ends the service: it starts again. */
class BootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action == Intent.ACTION_BOOT_COMPLETED || intent.action == Intent.ACTION_MY_PACKAGE_REPLACED) {
            SyncService.start(context)
            UploadWorker.start(context, now = false)
        }
    }
}
