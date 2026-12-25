package com.ericedouard.life.push

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import androidx.core.net.toUri
import com.ericedouard.life.MainActivity
import com.ericedouard.life.R
import com.ericedouard.life.Store
import com.ericedouard.life.heylife.HeyLifeState
import com.ericedouard.life.settings.agents.AgentWork
import com.ericedouard.life.shell.ScreenLink
import com.ericedouard.life.thread.ThreadActionReceiver
import com.ericedouard.life.thread.ThreadActionTap
import com.ericedouard.life.thread.WireEntry

/** Platform sink for the single ongoing live notification (fakeable in pure JVM unit tests). */
interface LiveNotificationSink {
    fun show(snapshot: LiveNotificationSnapshot)
    fun cancel()
}

/**
 * Snapshot rendered by the single ongoing live notification (`C124`–`C131`, `A037`).
 * Privacy: never populated from Google/FCM push fields; always built from local state or paired-computer reads.
 */
data class LiveNotificationSnapshot(
    val pairingId: String,
    val id: String,
    val title: String,
    val body: String,
    /** Short status-bar chip text (<= 7 chars) for Android 16+ promoted Live Updates (`C129`). */
    val shortChip: String,
    /** 0..100 progress for Android 16+ `Notification.ProgressStyle` (`C127`). */
    val progress: Int,
    val isOngoing: Boolean,
    val isStale: Boolean,
    /** Auto-end deadline passed to `setTimeoutAfter` so a notification never hangs forever (`C130`). */
    val timeoutAfterMs: Long,
    /** Deep link opened on tap (`life://open?screen=entry/<id>` when known, else thread, `C131`). */
    val deepLink: String,
    /** Non-null when an active ask can be stopped from the notification (`#5380`). */
    val stopAskKey: String? = null,
) {
    companion object {
        const val STALE_AFTER_MS = 180_000L
        const val STALE_GRACE_MS = 15 * 60_000L
        const val ANSWERED_TIMEOUT_MS = 5 * 60_000L

        /** Maps a `HeyLifeState` (Order V5a) into a live notification snapshot. */
        fun fromAsk(
            pairingId: String,
            ask: HeyLifeState,
            lastUpdatedMs: Long,
            nowMs: Long,
            stopAskKey: String? = null,
        ): LiveNotificationSnapshot {
            val isStale = ask.isBeforeEntry && (nowMs - lastUpdatedMs) >= STALE_AFTER_MS
            val entryId = when (val phase = ask.phase) {
                is HeyLifeState.Phase.Answering -> phase.entry
                is HeyLifeState.Phase.Answered -> phase.entry
                is HeyLifeState.Phase.EntryEnded -> phase.entry
                HeyLifeState.Phase.Listening, HeyLifeState.Phase.Transcribing, is HeyLifeState.Phase.Ended -> null
            }
            val deepLink = entryId?.let { "life://open?screen=entry/$it" } ?: ScreenLink.THREAD_LINK
            if (isStale) {
                return LiveNotificationSnapshot(
                    pairingId = pairingId,
                    id = ask.id,
                    title = "No news yet",
                    body = "Open Life to check your ask.",
                    shortChip = "Stale",
                    progress = 40,
                    isOngoing = false,
                    isStale = true,
                    timeoutAfterMs = STALE_GRACE_MS,
                    deepLink = deepLink,
                    stopAskKey = null,
                )
            }
            return when (val phase = ask.phase) {
                HeyLifeState.Phase.Listening -> LiveNotificationSnapshot(
                    pairingId = pairingId,
                    id = ask.id,
                    title = "Listening",
                    body = ask.words?.takeIf { it.isNotBlank() } ?: "Speak your question.",
                    shortChip = "Listen",
                    progress = 15,
                    isOngoing = true,
                    isStale = false,
                    timeoutAfterMs = STALE_AFTER_MS + STALE_GRACE_MS,
                    deepLink = deepLink,
                    stopAskKey = stopAskKey,
                )
                HeyLifeState.Phase.Transcribing -> LiveNotificationSnapshot(
                    pairingId = pairingId,
                    id = ask.id,
                    title = "Writing it down",
                    body = ask.sent ?: ask.words?.takeIf { it.isNotBlank() } ?: "One moment.",
                    shortChip = "Hearing",
                    progress = 40,
                    isOngoing = true,
                    isStale = false,
                    timeoutAfterMs = STALE_AFTER_MS + STALE_GRACE_MS,
                    deepLink = deepLink,
                    stopAskKey = stopAskKey,
                )
                is HeyLifeState.Phase.Answering -> LiveNotificationSnapshot(
                    pairingId = pairingId,
                    id = ask.id,
                    title = "On it",
                    body = phase.step?.takeIf { it.isNotBlank() } ?: ask.sent ?: "Working on your question.",
                    shortChip = "On it",
                    progress = 65,
                    isOngoing = true,
                    isStale = false,
                    timeoutAfterMs = STALE_AFTER_MS + STALE_GRACE_MS,
                    deepLink = deepLink,
                    stopAskKey = stopAskKey,
                )
                is HeyLifeState.Phase.Answered -> LiveNotificationSnapshot(
                    pairingId = pairingId,
                    id = ask.id,
                    title = "Life answered",
                    body = phase.firstLine?.takeIf { it.isNotBlank() } ?: "Tap to read the answer.",
                    shortChip = "Done",
                    progress = 100,
                    isOngoing = false,
                    isStale = false,
                    timeoutAfterMs = ANSWERED_TIMEOUT_MS,
                    deepLink = deepLink,
                    stopAskKey = null,
                )
                is HeyLifeState.Phase.EntryEnded -> LiveNotificationSnapshot(
                    pairingId = pairingId,
                    id = ask.id,
                    title = "Life stopped",
                    body = phase.line.ifBlank { "Open Life to see what happened." },
                    shortChip = "Ended",
                    progress = 100,
                    isOngoing = false,
                    isStale = false,
                    timeoutAfterMs = ANSWERED_TIMEOUT_MS,
                    deepLink = deepLink,
                    stopAskKey = null,
                )
                is HeyLifeState.Phase.Ended -> LiveNotificationSnapshot(
                    pairingId = pairingId,
                    id = ask.id,
                    title = "Couldn’t finish",
                    body = "Open Life to see what happened.",
                    shortChip = "Ended",
                    progress = 100,
                    isOngoing = false,
                    isStale = false,
                    timeoutAfterMs = ANSWERED_TIMEOUT_MS,
                    deepLink = deepLink,
                    stopAskKey = null,
                )
            }
        }

        /** Maps an unsettled thread `WireEntry` read from the paired computer (`C125`, `C131`). */
        fun fromEntry(pairingId: String, entry: WireEntry, nowMs: Long): LiveNotificationSnapshot {
            val step = entry.progress?.let { "${it.verb} ${it.what}".trim() }?.takeIf { it.isNotEmpty() }
            val updatedMs = entry.progress?.at?.toEpochMilli() ?: entry.at.toEpochMilli()
            val isStale = !entry.isSettled && (nowMs - updatedMs) >= STALE_AFTER_MS
            val deepLink = "life://open?screen=entry/${entry.id}"
            return LiveNotificationSnapshot(
                pairingId = pairingId,
                id = "entry:${entry.id}",
                title = when {
                    entry.error != null -> "Life couldn’t finish"
                    entry.isSettled -> "Life answered"
                    isStale -> "No news yet"
                    else -> "On it"
                },
                body = when {
                    entry.error != null -> entry.error
                    entry.isSettled -> "Tap to read the answer."
                    isStale -> "Open Life to check your ask."
                    else -> step ?: entry.words?.takeIf { it.isNotBlank() } ?: "Working on your question."
                },
                shortChip = when {
                    entry.error != null -> "Ended"
                    entry.isSettled -> "Done"
                    isStale -> "Stale"
                    else -> "On it"
                },
                progress = if (entry.isSettled) 100 else 65,
                isOngoing = !entry.isSettled && !isStale,
                isStale = isStale,
                timeoutAfterMs = if (entry.isSettled) ANSWERED_TIMEOUT_MS else STALE_AFTER_MS + STALE_GRACE_MS,
                deepLink = deepLink,
                stopAskKey = entry.askKey?.takeIf { !entry.isSettled && !isStale && it.isNotBlank() },
            )
        }

        /** Maps active `AgentWork` turns into one ongoing live notification (`C127`). Returns null when idle. */
        fun fromAgentWork(
            pairingId: String,
            work: AgentWork,
            lastUpdatedMs: Long,
            nowMs: Long,
        ): LiveNotificationSnapshot? {
            if (work.running.isEmpty()) return null
            val first = work.running.first()
            val isStale = (nowMs - lastUpdatedMs) >= STALE_AFTER_MS
            val title = if (work.running.size == 1) "Agent working" else "${work.running.size} agents working"
            val body = first.doing?.takeIf { it.isNotBlank() } ?: first.title.ifBlank { "Working in the background." }
            return LiveNotificationSnapshot(
                pairingId = pairingId,
                id = "agents:${first.turn}",
                title = if (isStale) "Agent quiet" else title,
                body = if (isStale) "No updates recently. Open Life to check." else body,
                shortChip = if (isStale) "Stale" else "Agents",
                progress = 50,
                isOngoing = !isStale,
                isStale = isStale,
                timeoutAfterMs = STALE_AFTER_MS + STALE_GRACE_MS,
                deepLink = "life://open?screen=agent-work",
                stopAskKey = null,
            )
        }
    }
}

/**
 * Owns the lifecycle of the single ongoing live notification (`C130`):
 * - Ignores snapshots from a different pairing.
 * - Keeps any swiped-away `id` suppressed until a newer `id` arrives.
 * - Marks active notifications stale when updates stop arriving past `STALE_AFTER_MS`.
 * - Cancels and wipes immediately on unpair or re-pair.
 */
class LiveNotificationController(
    private val sink: LiveNotificationSink,
    private val nowMs: () -> Long = System::currentTimeMillis,
) {
    var activePairingId: String? = null
        private set
    var current: LiveNotificationSnapshot? = null
        private set

    private var lastUpdatedMs = 0L
    private val dismissedIds = mutableSetOf<String>()

    fun onPairingChanged(nextPairingId: String?) {
        if (nextPairingId == activePairingId) return
        activePairingId = nextPairingId
        clearState()
    }

    fun publish(snapshot: LiveNotificationSnapshot): Boolean {
        val active = activePairingId ?: return false
        if (snapshot.pairingId != active) return false
        if (snapshot.id in dismissedIds) return false
        current = snapshot
        lastUpdatedMs = nowMs()
        sink.show(snapshot)
        return true
    }

    /** Records a user swipe-away (`deleteIntent`) so the same ask/turn never resurrects on subsequent polls. */
    fun markDismissed(pairingId: String, id: String) {
        if (pairingId != activePairingId) return
        dismissedIds += id
        if (current?.id == id) {
            current = null
            sink.cancel()
        }
    }

    /** Marks the active ongoing notification stale honestly when updates stop arriving past `STALE_AFTER_MS`. */
    fun checkStale(atMs: Long = nowMs()): Boolean {
        val shown = current ?: return false
        if (!shown.isOngoing || shown.isStale) return false
        if (atMs - lastUpdatedMs < LiveNotificationSnapshot.STALE_AFTER_MS) return false
        val stale = shown.copy(
            title = "No news yet",
            body = "Open Life to check your ask.",
            shortChip = "Stale",
            isOngoing = false,
            isStale = true,
            timeoutAfterMs = LiveNotificationSnapshot.STALE_GRACE_MS,
            stopAskKey = null,
        )
        current = stale
        sink.show(stale)
        return true
    }

    fun clear() {
        clearState()
    }

    private fun clearState() {
        current = null
        lastUpdatedMs = 0L
        dismissedIds.clear()
        sink.cancel()
    }
}

/** Android implementation using API 36+ promoted Live Updates when permitted, falling back cleanly on API 33–35. */
class AndroidLiveNotificationSink(private val context: Context) : LiveNotificationSink {
    private val manager = context.getSystemService(NotificationManager::class.java)

    override fun show(snapshot: LiveNotificationSnapshot) {
        manager.createNotificationChannel(
            NotificationChannel(CHANNEL_ID, "Live updates", NotificationManager.IMPORTANCE_LOW).apply {
                setShowBadge(false)
            },
        )
        val openIntent = Intent(Intent.ACTION_VIEW, snapshot.deepLink.toUri(), context, MainActivity::class.java)
            .addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP)
        val dismissUri = Uri.Builder()
            .scheme(DISMISS_SCHEME)
            .authority(DISMISS_HOST)
            .appendPath(snapshot.pairingId)
            .appendPath(snapshot.id)
            .build()
        val deleteIntent = Intent(context, LiveNotificationDismissReceiver::class.java).setData(dismissUri)
        val builder = Notification.Builder(context, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_mark)
            .setContentTitle(snapshot.title)
            .setContentText(snapshot.body)
            .setOnlyAlertOnce(true)
            .setLocalOnly(true)
            .setOngoing(snapshot.isOngoing)
            .setAutoCancel(!snapshot.isOngoing)
            .setVisibility(Notification.VISIBILITY_PRIVATE)
            .setPublicVersion(
                Notification.Builder(context, CHANNEL_ID)
                    .setSmallIcon(R.drawable.ic_mark)
                    .setContentTitle("Life")
                    .build(),
            )
            .setTimeoutAfter(snapshot.timeoutAfterMs.coerceAtLeast(1_000L))
            .setContentIntent(PendingIntent.getActivity(context, 0, openIntent, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT))
            .setDeleteIntent(PendingIntent.getBroadcast(context, 0, deleteIntent, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT))

        if (Build.VERSION.SDK_INT >= 36 && manager.canPostPromotedNotifications()) {
            builder.setRequestPromotedOngoing(snapshot.isOngoing)
            builder.setShortCriticalText(snapshot.shortChip.take(7))
            builder.setStyle(
                Notification.ProgressStyle()
                    .setProgress(snapshot.progress.coerceIn(0, 100))
                    .addProgressSegment(Notification.ProgressStyle.Segment(100)),
            )
        } else {
            builder.setStyle(Notification.BigTextStyle().bigText(snapshot.body))
        }

        val stopKey = snapshot.stopAskKey
        if (snapshot.isOngoing && !stopKey.isNullOrBlank()) {
            val tap = ThreadActionTap(snapshot.pairingId, ThreadActionTap.Kind.STOP, stopKey, TAG)
            val stopIntent = Intent(context, ThreadActionReceiver::class.java).setData(tap.uri)
            builder.addAction(
                Notification.Action.Builder(
                    null,
                    "Stop",
                    PendingIntent.getBroadcast(context, 0, stopIntent, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT),
                ).setAuthenticationRequired(true).build(),
            )
        }
        manager.notify(TAG, NOTIFICATION_ID, builder.build())
    }

    override fun cancel() {
        manager.cancel(TAG, NOTIFICATION_ID)
    }

    companion object {
        const val CHANNEL_ID = "live-updates"
        const val TAG = "live-ask"
        const val NOTIFICATION_ID = 4201
        const val DISMISS_SCHEME = "life-live"
        const val DISMISS_HOST = "dismiss"
    }
}

/** Non-exported receiver recording a swipe-away on the live notification so it stays dismissed (`C130`). */
class LiveNotificationDismissReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val uri = intent.data ?: return
        if (uri.scheme != AndroidLiveNotificationSink.DISMISS_SCHEME) return
        val parts = uri.pathSegments
        if (parts.size != 2) return
        Store.of(context).liveNotifications.markDismissed(pairingId = parts[0], id = parts[1])
    }
}
