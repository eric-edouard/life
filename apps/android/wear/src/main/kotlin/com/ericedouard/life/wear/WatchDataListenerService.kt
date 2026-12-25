package com.ericedouard.life.wear

import android.content.Context
import android.net.Uri
import com.ericedouard.life.watch.WatchWire
import com.google.android.gms.wearable.DataClient
import com.google.android.gms.wearable.DataEvent
import com.google.android.gms.wearable.DataEventBuffer
import com.google.android.gms.wearable.DataMapItem
import com.google.android.gms.wearable.MessageEvent
import com.google.android.gms.wearable.PutDataRequest
import com.google.android.gms.wearable.Wearable
import com.google.android.gms.wearable.WearableListenerService
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.tasks.await

/**
 * Receives phone-pushed snapshots (`WatchWire.SNAPSHOT_PATH`) and live command replies
 * (`WatchWire.REPLY_PATH`) over the Wearable Data Layer even while the watch UI is closed.
 */
class WatchDataListenerService : WearableListenerService() {
    override fun onDataChanged(dataEvents: DataEventBuffer) {
        val store = WatchSnapshotStore.of(applicationContext)
        for (event in dataEvents) {
            if (event.dataItem.uri.path != WatchWire.SNAPSHOT_PATH) continue
            when (event.type) {
                DataEvent.TYPE_CHANGED -> {
                    val raw = DataMapItem.fromDataItem(event.dataItem).dataMap.getString(WatchWire.SNAPSHOT_KEY)
                    if (raw != null) store.apply(raw)
                }
                DataEvent.TYPE_DELETED -> store.wipeLocal()
            }
        }
    }

    override fun onMessageReceived(messageEvent: MessageEvent) {
        if (messageEvent.path == WatchWire.REPLY_PATH) {
            PhoneCommandClient.of(applicationContext).deliverReply(messageEvent.data)
        }
    }

    companion object {
        /** Best-effort pull of the latest Data Layer snapshot when the watch UI opens or resumes. */
        suspend fun syncLatest(context: Context) {
            val store = WatchSnapshotStore.of(context)
            val uri = Uri.Builder()
                .scheme(PutDataRequest.WEAR_URI_SCHEME)
                .authority("*")
                .path(WatchWire.SNAPSHOT_PATH)
                .build()
            try {
                val items = Wearable.getDataClient(context).getDataItems(uri, DataClient.FILTER_PREFIX).await()
                try {
                    for (item in items) {
                        val raw = DataMapItem.fromDataItem(item).dataMap.getString(WatchWire.SNAPSHOT_KEY)
                        if (raw != null) store.apply(raw)
                    }
                } finally {
                    items.release()
                }
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                // Wearable DataClient unavailable (e.g. standalone emulator without paired companion).
            }
        }
    }
}
