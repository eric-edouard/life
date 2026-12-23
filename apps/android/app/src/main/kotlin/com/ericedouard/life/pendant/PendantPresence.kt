package com.ericedouard.life.pendant

import android.bluetooth.le.ScanFilter
import android.companion.AssociationInfo
import android.companion.AssociationRequest
import android.companion.BluetoothLeDeviceFilter
import android.companion.CompanionDeviceManager
import android.companion.CompanionDeviceService
import android.content.Context
import android.content.IntentSender

/**
 * Android binds this while the pendant he paired is in range or connected, and binds it again when the app's process died: sync
 * starts again if he left it on.
 */
@Suppress("OVERRIDE_DEPRECATION")
class PendantPresence : CompanionDeviceService() {
    override fun onCreate() {
        super.onCreate()
        SyncService.start(this)
    }

    override fun onDeviceAppeared(associationInfo: AssociationInfo) = SyncService.start(this)

    override fun onDeviceDisappeared(associationInfo: AssociationInfo) = Unit

    companion object {
        /** Makes the pendant at `address` this phone's companion: Android asks him once (`ask`), then watches for it.
         * Refused, sync works all the same, without being woken. */
        @Suppress("DEPRECATION")
        fun watch(context: Context, address: String, ask: (IntentSender) -> Unit) {
            val manager = context.getSystemService(CompanionDeviceManager::class.java) ?: return
            val request = AssociationRequest.Builder()
                .addDeviceFilter(
                    BluetoothLeDeviceFilter.Builder()
                        .setScanFilter(ScanFilter.Builder().setDeviceAddress(address).build()).build(),
                )
                .setSingleDevice(true)
                .build()
            manager.associate(
                request, context.mainExecutor,
                object : CompanionDeviceManager.Callback() {
                    override fun onAssociationPending(intentSender: IntentSender) = ask(intentSender)

                    override fun onAssociationCreated(associationInfo: AssociationInfo) {
                        // One pendant per phone: the one before is no longer watched for.
                        manager.myAssociations.filter { it.id != associationInfo.id }.forEach { manager.disassociate(it.id) }
                        runCatching { manager.startObservingDevicePresence(address) }
                    }

                    override fun onFailure(error: CharSequence?) = Unit
                },
            )
        }
    }
}
