package com.ericedouard.life.thread

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.net.Uri
import com.ericedouard.life.Store
import com.ericedouard.life.cards.isUnlockedSoon
import com.ericedouard.life.cards.runAwake
import kotlinx.coroutines.delay

/**
 * A button tapped on a thread or appointment notification (C113 Stop, C114 Remove). Never acts while locked, and never
 * acts for another pairing.
 */
data class ThreadActionTap(val pairingId: String, val kind: Kind, val id: String, val tag: String) {
    enum class Kind(val wire: String) {
        STOP("stop"),
        REMOVE_APPOINTMENT("remove-appointment");

        companion object {
            fun of(wire: String): Kind? = entries.firstOrNull { it.wire == wire }
        }
    }

    val uri: Uri
        get() = Uri.Builder().scheme("life-thread").authority("action")
            .appendPath(pairingId).appendPath(kind.wire).appendPath(id).appendPath(tag).build()

    companion object {
        fun of(uri: Uri): ThreadActionTap? {
            val parts = uri.pathSegments
            if (uri.scheme != "life-thread" || parts.size != 4) return null
            val kind = Kind.of(parts[1]) ?: return null
            return ThreadActionTap(parts[0], kind, parts[2], parts[3])
        }
    }
}

/** Runs `ThreadActionTap` with pairing isolation, lock-screen refusal, and single-flight deduplication. */
class ThreadActions(
    private val pairing: () -> String?,
    private val isLocked: () -> Boolean,
    private val stopRun: suspend (askKey: String) -> Boolean,
    private val removeAppointment: suspend (appointmentId: String) -> Boolean,
    private val dismiss: (tag: String) -> Unit,
    private val failed: (tag: String, why: String) -> Unit,
    private val pause: suspend (Long) -> Unit = { delay(it) },
) {
    private val busy = mutableSetOf<String>()

    suspend fun handle(tap: ThreadActionTap) {
        if (pairing() != tap.pairingId) return
        val flight = "${tap.kind.wire}:${tap.id}"
        if (!busy.add(flight)) return
        try {
            if (!isUnlockedSoon(isLocked, pause)) {
                if (pairing() == tap.pairingId) failed(tap.tag, "Unlock your phone, then open Life to do that.")
                return
            }
            if (pairing() != tap.pairingId) return
            val ok = when (tap.kind) {
                ThreadActionTap.Kind.STOP -> stopRun(tap.id)
                ThreadActionTap.Kind.REMOVE_APPOINTMENT -> removeAppointment(tap.id)
            }
            if (pairing() != tap.pairingId) return
            if (ok) dismiss(tap.tag) else failed(tap.tag, "Couldn’t finish that. Open Life to try again.")
        } finally {
            busy -= flight
        }
    }
}

/** Android-only (non-exported) receiver for Stop on a running ask and Remove on an added appointment. */
class ThreadActionReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val tap = intent.data?.let(ThreadActionTap::of) ?: return
        val store = Store.of(context)
        runAwake(context, store.scope) {
            store.threadActions.handle(tap)
        }
    }
}
