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
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.selects.select
import kotlinx.coroutines.withTimeoutOrNull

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
         * Makes the pendant at `address` this phone's companion: Android asks him once (`ask`), then watches for it. Returns
         * once he answered. Refused, not found, or another picked, sync works all the same, without being woken.
         *
         * Android's prompt looks for any pendant of its `kind`, by the service it advertises, and what he picks is checked: a filter by
         * address takes it for a public one (`ScanFilter.Builder.setDeviceAddress`), and an Omi's is random.
         */
        suspend fun watch(context: Context, kind: PendantKind, address: String, ask: (IntentSender) -> Unit) {
            val manager = context.getSystemService(CompanionDeviceManager::class.java) ?: return
            val request = AssociationRequest.Builder()
                .addDeviceFilter(
                    BluetoothLeDeviceFilter.Builder()
                        .setScanFilter(ScanFilter.Builder().setServiceUuid(ParcelUuid(kind.service)).build()).build(),
                )
                .build()
            val isAsked = CompletableDeferred<Unit>()
            val isOver = CompletableDeferred<Unit>()
            val answers = object : CompanionDeviceManager.Callback() {
                override fun onAssociationPending(intentSender: IntentSender) {
                    isAsked.complete(Unit)
                    // Too late: it connects by now.
                    if (isOver.isCompleted) return
                    // Nor can a screen that is gone ask.
                    if (runCatching { ask(intentSender) }.isFailure) isOver.complete(Unit)
                }

                override fun onAssociationCreated(associationInfo: AssociationInfo) {
                    isOver.complete(Unit)
                    if (!isChosen(associationInfo.deviceMacAddress?.toString(), address)) return manager.disassociate(associationInfo.id)
                    // One pendant per phone: the one before is no longer watched for.
                    manager.myAssociations.filter { it.id != associationInfo.id }.forEach { manager.disassociate(it.id) }
                    runCatching { observe(manager, associationInfo.id, address) }
                }

                override fun onFailure(error: CharSequence?) {
                    isOver.complete(Unit)
                }
            }
            try {
                manager.associate(request, context.mainExecutor, answers)
                withTimeoutOrNull(FOUND_MILLIS) { select<Unit> { isAsked.onAwait {}; isOver.onAwait {} } } ?: return
                withTimeoutOrNull(ANSWERED_MILLIS) { isOver.await() }
            } finally {
                isOver.complete(Unit)
            }
        }

        /** The pendant he let go of is no longer watched for. */
        fun forget(context: Context) {
            val manager = context.getSystemService(CompanionDeviceManager::class.java) ?: return
            manager.myAssociations.forEach { manager.disassociate(it.id) }
        }

        private const val FOUND_MILLIS = 8_000L
        private const val ANSWERED_MILLIS = 60_000L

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
