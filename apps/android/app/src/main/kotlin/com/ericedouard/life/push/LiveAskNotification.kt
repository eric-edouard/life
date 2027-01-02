package com.ericedouard.life.push

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.SharedPreferences
import android.net.Uri
import android.os.Build
import androidx.core.net.toUri
import com.ericedouard.life.MainActivity
import com.ericedouard.life.R
import com.ericedouard.life.Store
import com.ericedouard.life.press.PressWording
import com.ericedouard.life.spokenask.HeyLifeCueRouter
import com.ericedouard.life.spokenask.HeyLifeEnd
import com.ericedouard.life.spokenask.HeyLifeWait
import com.ericedouard.life.spokenask.SpokenAskState
import com.ericedouard.life.settings.agents.AgentWork
import com.ericedouard.life.shell.ScreenLink
import com.ericedouard.life.thread.ThreadActionReceiver
import com.ericedouard.life.thread.ThreadActionTap
import com.ericedouard.life.thread.ThreadNotification
import com.ericedouard.life.thread.WireEntry
import com.ericedouard.life.thread.withPressAnswer
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/** Platform sink for the single ongoing live notification (fakeable in pure JVM unit tests). */
interface LiveNotificationSink {
    fun show(snapshot: LiveNotificationSnapshot)
    fun cancel()
}

/** Persists a bounded set of swiped-away live notification IDs per pairing so dismissals survive restarts. */
interface LiveDismissedStore {
    fun load(pairingId: String): List<String>
    fun save(pairingId: String, ids: List<String>)
    fun clear()
}

class PrefsLiveDismissedStore(private val prefs: SharedPreferences) : LiveDismissedStore {
    override fun load(pairingId: String): List<String> {
        if (prefs.getString(KEY_PAIRING, null) != pairingId) return emptyList()
        return prefs.getStringSet(KEY_IDS, null)?.toList().orEmpty()
    }

    override fun save(pairingId: String, ids: List<String>) {
        prefs.edit()
            .putString(KEY_PAIRING, pairingId)
            .putStringSet(KEY_IDS, ids.takeLast(LiveNotificationController.MAX_DISMISSED).toSet())
            .apply()
    }

    override fun clear() {
        prefs.edit().remove(KEY_PAIRING).remove(KEY_IDS).apply()
    }

    private companion object {
        const val KEY_PAIRING = "live_notif.pairing"
        const val KEY_IDS = "live_notif.dismissed"
    }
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
        const val ERROR_CLIP_LIMIT = 180

        /** Maps a `SpokenAskState` (Order V5a) into a live notification snapshot. */
        fun fromAsk(
            pairingId: String,
            ask: SpokenAskState,
            lastUpdatedMs: Long,
            nowMs: Long,
            stopAskKey: String? = null,
        ): LiveNotificationSnapshot {
            // Waiting for his tap, nothing is under way, so it can be swiped off; `isStale` keeps it from counting as final.
            val needsSend = ask.waitingOn == HeyLifeWait.NeedsSend
            val isActive = (ask.isBeforeEntry && !needsSend) || ask.phase is SpokenAskState.Phase.Answering
            val isStale = isActive && (nowMs - lastUpdatedMs) >= STALE_AFTER_MS
            val entryId = when (val phase = ask.phase) {
                is SpokenAskState.Phase.Answering -> phase.entry
                is SpokenAskState.Phase.Answered -> phase.entry
                is SpokenAskState.Phase.EntryEnded -> phase.entry
                SpokenAskState.Phase.Listening, SpokenAskState.Phase.Transcribing, is SpokenAskState.Phase.Ended -> null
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
                SpokenAskState.Phase.Listening -> LiveNotificationSnapshot(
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
                SpokenAskState.Phase.Transcribing -> LiveNotificationSnapshot(
                    pairingId = pairingId,
                    id = ask.id,
                    title = ask.waitLine ?: ask.waitingOn?.title ?: "Writing it down",
                    body = ask.sent ?: ask.words?.takeIf { it.isNotBlank() } ?: "One moment.",
                    shortChip = ask.waitingOn?.compact ?: "Hearing",
                    progress = 40,
                    isOngoing = !needsSend,
                    isStale = needsSend,
                    timeoutAfterMs = STALE_AFTER_MS + STALE_GRACE_MS,
                    deepLink = deepLink,
                    stopAskKey = stopAskKey.takeIf { !needsSend },
                )
                is SpokenAskState.Phase.Answering -> LiveNotificationSnapshot(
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
                is SpokenAskState.Phase.Answered -> LiveNotificationSnapshot(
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
                is SpokenAskState.Phase.EntryEnded -> {
                    val isCalm = HeyLifeCueRouter.isCalmWakeDismissal(phase.line)
                    LiveNotificationSnapshot(
                        pairingId = pairingId,
                        id = ask.id,
                        title = if (isCalm) "Hey Life" else "Life stopped",
                        body = phase.line.ifBlank { "Open Life to see what happened." },
                        shortChip = "Ended",
                        progress = 100,
                        isOngoing = false,
                        isStale = false,
                        timeoutAfterMs = ANSWERED_TIMEOUT_MS,
                        deepLink = deepLink,
                        stopAskKey = null,
                    )
                }
                is SpokenAskState.Phase.Ended -> {
                    val isSpokenCancel = phase.reason == HeyLifeEnd.SpokenCancelled
                    LiveNotificationSnapshot(
                        pairingId = pairingId,
                        id = ask.id,
                        title = if (isSpokenCancel) "Hey Life" else "Couldn’t finish",
                        body = if (isSpokenCancel) HeyLifeCueRouter.SPOKEN_CANCELLED_LINE else "Open Life to see what happened.",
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
        }

        /** Maps an unsettled or settled thread `WireEntry` read from the paired computer (`C125`, `C131`). */
        fun fromEntry(pairingId: String, entry: WireEntry, nowMs: Long): LiveNotificationSnapshot {
            val step = entry.progress?.let { "${it.verb} ${it.what}".trim() }?.takeIf { it.isNotEmpty() }
            val updatedMs = entry.progress?.at?.toEpochMilli() ?: entry.at.toEpochMilli()
            val isStale = entry.pressId == null && !entry.isSettled && (nowMs - updatedMs) >= STALE_AFTER_MS
            val deepLink = "life://open?screen=entry/${entry.id}"
            val errorText = entry.error?.let { ThreadNotification.clipped(it, ERROR_CLIP_LIMIT) }
            val isCalmDismissal = entry.words.isNullOrBlank() && entry.error?.let(HeyLifeCueRouter::isCalmWakeDismissal) == true
            return LiveNotificationSnapshot(
                pairingId = pairingId,
                id = "entry:${entry.id}",
                title = when {
                    isCalmDismissal -> "Hey Life"
                    entry.error != null -> "Life couldn’t finish"
                    entry.isSettled -> "Life answered"
                    isStale -> "No news yet"
                    entry.pressId != null -> PressWording.PRESSED
                    else -> "On it"
                },
                body = when {
                    errorText != null -> errorText
                    entry.isSettled -> "Tap to read the answer."
                    isStale -> "Open Life to check your ask."
                    entry.pressId != null -> if (entry.isPendantPaused) PressWording.PAUSED_NOTIFICATION else PressWording.WORKING
                    else -> step ?: entry.words?.takeIf { it.isNotBlank() } ?: "Working on your question."
                },
                shortChip = when {
                    entry.error != null -> "Ended"
                    entry.isSettled -> "Done"
                    isStale -> "Stale"
                    entry.pressId != null -> if (entry.isPendantPaused) PressWording.PAUSED_CHIP else PressWording.PRESSED_CHIP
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
 * Thread-safe lifecycle owner for the single ongoing live notification (`C130`):
 * - Ignores snapshots from a different pairing.
 * - Keeps swiped-away IDs suppressed across polls and process restarts (bounded to `MAX_DISMISSED`).
 * - Never re-posts an already-terminal ID so `setTimeoutAfter` isn't reset forever.
 * - Actively schedules a cancellable staleness timer via `scope` when an ongoing notification is shown.
 * - Cancels and wipes immediately on unpair or re-pair.
 */
class LiveNotificationController(
    private val sink: LiveNotificationSink,
    private val nowMs: () -> Long = System::currentTimeMillis,
    private val scope: CoroutineScope? = null,
    private val dismissedStore: LiveDismissedStore? = null,
    private val staleAfterMs: Long = LiveNotificationSnapshot.STALE_AFTER_MS,
) {
    private val lock = Any()
    private var activePairingIdValue: String? = null
    private var currentValue: LiveNotificationSnapshot? = null
    private var lastUpdatedMs = 0L
    private var staleJob: Job? = null
    private val dismissedIds = LinkedHashSet<String>()
    private val terminalIds = LinkedHashSet<String>()

    val activePairingId: String? get() = synchronized(lock) { activePairingIdValue }
    val current: LiveNotificationSnapshot? get() = synchronized(lock) { currentValue }

    fun onPairingChanged(nextPairingId: String?) {
        synchronized(lock) {
            if (nextPairingId == activePairingIdValue) return
            val hadPrevious = activePairingIdValue != null
            activePairingIdValue = nextPairingId
            staleJob?.cancel()
            staleJob = null
            currentValue = null
            lastUpdatedMs = 0L
            terminalIds.clear()
            dismissedIds.clear()
            if (hadPrevious || nextPairingId == null) {
                dismissedStore?.clear()
                sink.cancel()
            } else {
                dismissedIds.addAll(dismissedStore?.load(nextPairingId).orEmpty())
            }
        }
    }

    fun publish(snapshot: LiveNotificationSnapshot): Boolean {
        synchronized(lock) {
            val active = activePairingIdValue ?: return false
            if (snapshot.pairingId != active) return false
            if (snapshot.id in dismissedIds) return false
            val isTerminal = !snapshot.isOngoing && !snapshot.isStale
            if (isTerminal && snapshot.id in terminalIds) return false
            staleJob?.cancel()
            staleJob = null
            currentValue = snapshot
            lastUpdatedMs = nowMs()
            if (isTerminal) {
                terminalIds.remove(snapshot.id)
                terminalIds += snapshot.id
                while (terminalIds.size > MAX_DISMISSED) terminalIds.remove(terminalIds.first())
            }
            sink.show(snapshot)
            if (snapshot.isOngoing && !snapshot.isStale && scope != null) {
                staleJob = scope.launch {
                    delay(staleAfterMs)
                    checkStale()
                }
            }
            return true
        }
    }

    /** Reconciles the live notification against a fresh `read_life_conversation` page (newest unsettled, terminal transition, vanished clear). */
    fun syncEntries(pairingId: String, entries: List<WireEntry>, atMs: Long = nowMs()) {
        val shownId = synchronized(lock) {
            if (activePairingIdValue != pairingId) return
            currentValue?.takeIf { it.id.startsWith("entry:") }
        }
        val shownEntryId = shownId?.id?.removePrefix("entry:")?.toIntOrNull()
        val resolved = entries.map { it.withPressAnswer(entries) }
        val liveEntry = resolved.lastOrNull { !it.isSettled }
            ?: shownEntryId?.let { id -> resolved.firstOrNull { it.id == id && it.isSettled } }
        if (liveEntry != null) {
            publish(LiveNotificationSnapshot.fromEntry(pairingId, liveEntry, atMs))
        } else if (shownId != null && shownId.isOngoing) {
            clearIfShowing(pairingId, shownId.id)
        }
    }

    /** Updates the existing live notification in place when Stop fails (avoids posting a duplicate at id 0). */
    fun showActionFailed(why: String) {
        synchronized(lock) {
            val shown = currentValue ?: return
            val updated = shown.copy(body = ThreadNotification.clipped(why, LiveNotificationSnapshot.ERROR_CLIP_LIMIT))
            currentValue = updated
            sink.show(updated)
        }
    }

    /** Records a user swipe-away (`deleteIntent`) so the same ask/turn never resurrects on subsequent polls or restarts. */
    fun markDismissed(pairingId: String, id: String) {
        synchronized(lock) {
            if (pairingId != activePairingIdValue) return
            dismissedIds.remove(id)
            dismissedIds += id
            while (dismissedIds.size > MAX_DISMISSED) dismissedIds.remove(dismissedIds.first())
            dismissedStore?.save(pairingId, dismissedIds.toList())
            if (currentValue?.id == id) {
                staleJob?.cancel()
                staleJob = null
                currentValue = null
                sink.cancel()
            }
        }
    }

    /** Marks the active ongoing notification stale honestly when updates stop arriving past `staleAfterMs`. */
    fun checkStale(atMs: Long = nowMs()): Boolean {
        synchronized(lock) {
            val shown = currentValue ?: return false
            if (!shown.isOngoing || shown.isStale) return false
            if (atMs - lastUpdatedMs < staleAfterMs) return false
            staleJob?.cancel()
            staleJob = null
            val stale = shown.copy(
                title = "No news yet",
                body = "Open Life to check your ask.",
                shortChip = "Stale",
                isOngoing = false,
                isStale = true,
                timeoutAfterMs = LiveNotificationSnapshot.STALE_GRACE_MS,
                stopAskKey = null,
            )
            currentValue = stale
            sink.show(stale)
            return true
        }
    }

    fun clearIfShowing(pairingId: String, id: String) {
        synchronized(lock) {
            if (activePairingIdValue == pairingId && currentValue?.id == id) {
                staleJob?.cancel()
                staleJob = null
                currentValue = null
                lastUpdatedMs = 0L
                sink.cancel()
            }
        }
    }

    /** Cancels the active notification and stale timer without clearing persisted dismissed/terminal history. */
    fun dismissCurrent() {
        synchronized(lock) {
            staleJob?.cancel()
            staleJob = null
            currentValue = null
            lastUpdatedMs = 0L
            sink.cancel()
        }
    }

    fun clear() {
        synchronized(lock) {
            staleJob?.cancel()
            staleJob = null
            currentValue = null
            lastUpdatedMs = 0L
            dismissedIds.clear()
            terminalIds.clear()
            dismissedStore?.clear()
            sink.cancel()
        }
    }

    companion object {
        const val MAX_DISMISSED = 32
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
