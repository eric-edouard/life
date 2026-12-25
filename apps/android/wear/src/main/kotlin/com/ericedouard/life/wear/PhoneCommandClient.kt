package com.ericedouard.life.wear

import android.content.Context
import com.ericedouard.life.watch.FaceNote
import com.ericedouard.life.watch.WatchCommand
import com.ericedouard.life.watch.WatchCommandReply
import com.ericedouard.life.watch.WatchWire
import com.google.android.gms.wearable.Wearable
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.tasks.await
import kotlinx.coroutines.withTimeoutOrNull
import java.util.concurrent.ConcurrentHashMap

/** Transport seam for live watch -> phone `MessageClient` commands (never queued). */
fun interface WatchCommandSender {
    suspend fun sendCommand(bytes: ByteArray): Boolean
}

/** Real Wearable `MessageClient` transport: sends immediately to the connected phone node or fails fast. */
class DataLayerCommandSender(private val context: Context) : WatchCommandSender {
    override suspend fun sendCommand(bytes: ByteArray): Boolean = try {
        val nodes = Wearable.getNodeClient(context).connectedNodes.await()
        val target = nodes.firstOrNull { it.isNearby } ?: nodes.firstOrNull() ?: return false
        Wearable.getMessageClient(context).sendMessage(target.id, WatchWire.COMMAND_PATH, bytes).await()
        true
    } catch (e: CancellationException) {
        throw e
    } catch (_: Exception) {
        false
    }
}

/**
 * Live request/reply client for watch -> phone actions (C145 pause/resume & C148 card answers).
 * Invariant: commands are NEVER queued or retried on the watch. Every tap runs in [appScope] so closing a
 * screen or activity mid-flight still captures the reply and writes the 1-minute [FaceNote] (C147).
 */
class PhoneCommandClient(
    private val sender: WatchCommandSender,
    private val store: WatchSnapshotStore,
    private val now: () -> Long = System::currentTimeMillis,
    private val timeoutMillis: Long = DEFAULT_TIMEOUT_MILLIS,
    private val appScope: CoroutineScope = CoroutineScope(SupervisorJob() + Dispatchers.IO),
) {
    private val pending = ConcurrentHashMap<String, CompletableDeferred<WatchCommandReply>>()

    /** Delivers an incoming phone reply from `WatchDataListenerService.onMessageReceived`. */
    fun deliverReply(bytes: ByteArray): Boolean {
        val reply = WatchCommandReply.decode(bytes) ?: return false
        return pending.remove(reply.id)?.complete(reply) == true
    }

    /** Sends [command] live to the phone and awaits its reply. Never queues on disconnect or timeout. */
    suspend fun send(command: WatchCommand, pendingLabel: String): WatchCommandReply =
        appScope.async { execute(command, pendingLabel) }.await()

    private suspend fun execute(command: WatchCommand, pendingLabel: String): WatchCommandReply {
        val deferred = CompletableDeferred<WatchCommandReply>()
        pending[command.id] = deferred
        store.showFaceNote(
            text = pendingLabel,
            durationMillis = FaceNote.SENDING_DURATION_MILLIS,
            nowMillis = now(),
        )
        return try {
            val sent = sender.sendCommand(command.encode())
            if (!sent) {
                val unreachable = WatchCommandReply(
                    id = command.id,
                    ok = false,
                    outcome = "No phone",
                    detail = "Couldn't reach your phone.",
                )
                store.showFaceNote(unreachable.outcome, unreachable.detail, nowMillis = now())
                return unreachable
            }
            val reply = withTimeoutOrNull(timeoutMillis) { deferred.await() }
                ?: WatchCommandReply(
                    id = command.id,
                    ok = false,
                    outcome = "No answer",
                    detail = "Your phone didn't answer in time.",
                )
            store.showFaceNote(reply.outcome, reply.detail, nowMillis = now())
            reply
        } finally {
            pending.remove(command.id, deferred)
        }
    }

    companion object {
        const val DEFAULT_TIMEOUT_MILLIS = 12_000L

        @Volatile private var shared: PhoneCommandClient? = null

        fun of(context: Context): PhoneCommandClient = shared ?: synchronized(this) {
            val app = context.applicationContext
            shared ?: PhoneCommandClient(
                sender = DataLayerCommandSender(app),
                store = WatchSnapshotStore.of(app),
            ).also { shared = it }
        }
    }
}
