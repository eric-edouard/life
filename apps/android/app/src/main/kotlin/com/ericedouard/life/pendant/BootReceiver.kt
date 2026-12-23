package com.ericedouard.life.pendant

import android.Manifest
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import com.ericedouard.life.Store

/** After a reboot or an update of the app (either ends the service), sync starts again only if the owner left it on
 * and Nearby devices is still granted. */
class BootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val isRestart = intent.action == Intent.ACTION_BOOT_COMPLETED || intent.action == Intent.ACTION_MY_PACKAGE_REPLACED
        if (!isRestart || !Store.of(context).pendant.isSyncOn) return
        val granted = listOf(Manifest.permission.BLUETOOTH_SCAN, Manifest.permission.BLUETOOTH_CONNECT)
            .all { context.checkSelfPermission(it) == PackageManager.PERMISSION_GRANTED }
        if (granted) context.startForegroundService(Intent(context, SyncService::class.java))
    }
}
