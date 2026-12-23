package com.ericedouard.life.pendant

import android.bluetooth.le.ScanFilter
import android.companion.AssociationInfo
import android.companion.AssociationRequest
import android.companion.BluetoothLeDeviceFilter
import android.companion.CompanionDeviceManager
import android.companion.CompanionDeviceService
import android.companion.DevicePresenceEvent
import android.companion.ObservingDevicePresenceRequest
import android.content.Context
import android.content.IntentSender
import android.os.Build
import android.os.ParcelUuid

/**
 * Android binds this while the pendant he paired is in range or connected, and binds it again when the app's process died: sync
 * starts again if he left it on.
 */
class PendantPresence : CompanionDeviceService() {
    override fun onCreate() {
        super.onCreate()
        SyncService.start(this)
    }

    /** From Android 16. */
    override fun onDevicePresenceEvent(event: DevicePresenceEvent) {
        if (isHere(event.event)) SyncService.start(this)
    }

    /** Before Android 16. */
    @Deprecated("Android 16 calls onDevicePresenceEvent")
    override fun onDeviceAppeared(associationInfo: AssociationInfo) = SyncService.start(this)

    @Deprecated("Android 16 calls onDevicePresenceEvent")
    override fun onDeviceDisappeared(associationInfo: AssociationInfo) = Unit

    companion object {
        internal fun isHere(event: Int) =
            event == DevicePresenceEvent.EVENT_BLE_APPEARED || event == DevicePresenceEvent.EVENT_BT_CONNECTED

        /** Android writes an association's address in lower case. */
        internal fun isChosen(associated: String?, address: String) = associated.equals(address, ignoreCase = true)

        /**
         * Makes the pendant at `address` this phone's companion: Android asks him once (`ask`), then watches for it.
         * Refused, or another picked, sync works all the same, without being woken.
         *
         * Android's prompt looks for any Omi, by the service it advertises, and what he picks is checked: a filter by
         * address takes it for a public one (`ScanFilter.Builder.setDeviceAddress`), and an Omi's is random.
         */
        fun watch(context: Context, address: String, ask: (IntentSender) -> Unit) {
            val manager = context.getSystemService(CompanionDeviceManager::class.java) ?: return
            val request = AssociationRequest.Builder()
                .addDeviceFilter(
                    BluetoothLeDeviceFilter.Builder()
                        .setScanFilter(ScanFilter.Builder().setServiceUuid(ParcelUuid(OmiGatt.audioService)).build()).build(),
                )
                .build()
            manager.associate(
                request, context.mainExecutor,
                object : CompanionDeviceManager.Callback() {
                    override fun onAssociationPending(intentSender: IntentSender) = ask(intentSender)

                    override fun onAssociationCreated(associationInfo: AssociationInfo) {
                        if (!isChosen(associationInfo.deviceMacAddress?.toString(), address)) return manager.disassociate(associationInfo.id)
                        // One pendant per phone: the one before is no longer watched for.
                        manager.myAssociations.filter { it.id != associationInfo.id }.forEach { manager.disassociate(it.id) }
                        runCatching { observe(manager, associationInfo.id, address) }
                    }

                    override fun onFailure(error: CharSequence?) = Unit
                },
            )
        }

        private fun observe(manager: CompanionDeviceManager, id: Int, address: String) {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.BAKLAVA) {
                manager.startObservingDevicePresence(ObservingDevicePresenceRequest.Builder().setAssociationId(id).build())
            } else {
                @Suppress("DEPRECATION")
                manager.startObservingDevicePresence(address)
            }
        }
    }
}
