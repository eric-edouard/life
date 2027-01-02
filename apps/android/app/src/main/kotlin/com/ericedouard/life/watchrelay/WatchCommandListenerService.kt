package com.ericedouard.life.watchrelay

import android.os.PowerManager
import com.ericedouard.life.Store
import com.ericedouard.life.watch.WatchCommand
import com.ericedouard.life.watch.WatchCommandReply
import com.ericedouard.life.watch.WatchWire
import com.google.android.gms.wearable.MessageEvent
import com.google.android.gms.wearable.Wearable
import com.google.android.gms.wearable.WearableListenerService
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.tasks.await

/**
 * Receives live Wear OS `MessageClient` commands (`WatchWire.COMMAND_PATH`), runs them on the application-scoped
 * `Store.scope` under a bounded `PARTIAL_WAKE_LOCK` (so Android tearing down the bound service mid-flight never
 * cancels an in-flight send or pendant confirmation), and replies immediately on `WatchWire.REPLY_PATH`.
 */
class WatchCommandListenerService : WearableListenerService() {
    override fun onMessageReceived(messageEvent: MessageEvent) {
        if (messageEvent.path != WatchWire.COMMAND_PATH) return
        val command = WatchCommand.decode(messageEvent.data) ?: return
        val sourceNodeId = messageEvent.sourceNodeId
        val appContext = applicationContext
        val store = Store.of(appContext)
        val awake = appContext.getSystemService(PowerManager::class.java)
            ?.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, WAKE_LOCK_TAG)
            ?.apply {
                setReferenceCounted(false)
                acquire(AWAKE_MILLIS)
            }
        val job = store.scope.launch(Dispatchers.IO) {
            val reply = try {
                store.watchCommands.handle(command)
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                WatchCommandReply(
                    id = command.id,
                    ok = false,
                    outcome = "Not done",
                    detail = "Open Life on your phone.",
                )
            }
            try {
                Wearable.getMessageClient(appContext)
                    .sendMessage(sourceNodeId, WatchWire.REPLY_PATH, reply.encode())
                    .await()
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                // Watch went out of range before reply delivered; watch times out cleanly on its own.
            }
        }
        job.invokeOnCompletion {
            runCatching { if (awake?.isHeld == true) awake.release() }
        }
    }

    companion object {
        private const val WAKE_LOCK_TAG = "life:watch_cmd"
        private const val AWAKE_MILLIS = 30_000L
    }
}
