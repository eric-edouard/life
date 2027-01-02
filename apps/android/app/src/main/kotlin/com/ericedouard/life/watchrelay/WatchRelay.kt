package com.ericedouard.life.watchrelay

import android.content.Context
import android.content.SharedPreferences
import com.ericedouard.life.watch.WatchCard
import com.ericedouard.life.watch.WatchEvent
import com.ericedouard.life.watch.WatchRecordingGlance
import com.ericedouard.life.watch.WatchSnapshot
import com.ericedouard.life.watch.WatchWire
import com.ericedouard.life.answers.CardNotification
import com.ericedouard.life.answers.DraftDestination
import com.ericedouard.life.answers.NetworkName
import com.ericedouard.life.answers.RequestForOwner
import com.ericedouard.life.answers.RequestThreadItem
import com.ericedouard.life.answers.canSend
import com.ericedouard.life.answers.isAdmin
import com.ericedouard.life.answers.isPurchase
import com.ericedouard.life.answers.isRecipientGuessed
import com.ericedouard.life.answers.isRedoing
import com.ericedouard.life.answers.isSignIn
import com.ericedouard.life.home.HomeGlance
import com.ericedouard.life.pendant.BATTERY_FRESH_MILLIS
import com.ericedouard.life.pendant.NearbyAccess
import com.ericedouard.life.pendant.PendantGlance
import com.ericedouard.life.pendant.PendantLink
import com.ericedouard.life.pendant.PendantReading
import com.ericedouard.life.pendant.PendantStatus
import com.ericedouard.life.pendant.RecordingState
import com.ericedouard.life.pendant.SyncService
import com.ericedouard.life.pendant.moment
import com.ericedouard.life.push.hasPlayServices
import com.ericedouard.life.settings.PhoneSettings
import com.ericedouard.life.settings.shouldPublishHomeGlance
import com.ericedouard.life.thread.ThreadPage
import com.google.android.gms.wearable.PutDataMapRequest
import com.google.android.gms.wearable.Wearable
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.launch
import kotlinx.coroutines.tasks.await

/** Transport seam for phone -> watch snapshot delivery (`DataClient` in production, in-memory spy in JVM tests). */
fun interface WatchTransport {
    suspend fun putSnapshot(json: String)
}

/** Real Wearable Data Layer transport; silently no-ops on devices without Google Play Services. */
class DataLayerWatchTransport(private val context: Context) : WatchTransport {
    override suspend fun putSnapshot(json: String) {
        if (!hasPlayServices(context)) return
        val request = PutDataMapRequest.create(WatchWire.SNAPSHOT_PATH).apply {
            dataMap.putString(WatchWire.SNAPSHOT_KEY, json)
        }.asPutDataRequest().setUrgent()
        try {
            Wearable.getDataClient(context).putDataItem(request).await()
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            // No Wear OS companion or Play Services Wearable API unavailable on this phone.
        }
    }
}

/** Pure snapshot builder mapping phone state to sanitized [WatchSnapshot] components. */
object WatchSnapshotBuilder {
    private const val RECORDING_FRESH_MILLIS = 5 * 60_000L
    private const val PENDING_TIMEOUT_MILLIS = 30_000L
    private const val LOW_BATTERY_THRESHOLD = 20

    fun recordingOf(
        status: PendantStatus,
        hasPendant: Boolean,
        isSyncOn: Boolean,
        access: NearbyAccess,
        settings: PhoneSettings,
        nowMillis: Long,
        clock: (Long) -> String,
    ): WatchRecordingGlance {
        val reading = PendantReading.of(status, hasPendant, isSyncOn, access, settings, nowMillis)
        val glance = PendantGlance.of(reading, status.omi, nowMillis, clock)
        val connected = hasPendant && isSyncOn && (status.link.isUp || status.link == PendantLink.Resting)
        val (mic, pending, failed) = when (val rec = status.recording) {
            RecordingState.Recording -> Triple(WatchRecordingGlance.Microphone.Recording, null, null)
            RecordingState.Paused -> Triple(WatchRecordingGlance.Microphone.Paused, null, null)
            is RecordingState.Asked -> Triple(
                null,
                WatchRecordingGlance.Pending(
                    if (rec.toRecord) WatchRecordingGlance.Request.Resume else WatchRecordingGlance.Request.Pause,
                    nowMillis + PENDING_TIMEOUT_MILLIS,
                ),
                null,
            )
            is RecordingState.Failed -> Triple(
                null,
                null,
                if (rec.toRecord) WatchRecordingGlance.Request.Resume else WatchRecordingGlance.Request.Pause,
            )
            RecordingState.Unknown -> Triple(null, null, null)
        }
        val reportedAt = status.omi.copiedAt ?: nowMillis.takeIf { mic != null }
        val currentUntil = when {
            !connected || mic == null -> null
            mic == WatchRecordingGlance.Microphone.Paused -> Long.MAX_VALUE
            else -> (reportedAt ?: nowMillis) + RECORDING_FRESH_MILLIS
        }
        val battery = status.omi.battery?.takeIf { hasPendant }
        val batteryUntil = battery?.let { status.omi.batteryAt + BATTERY_FRESH_MILLIS }
        return WatchRecordingGlance(
            connected = connected,
            microphone = mic,
            reportedAtMillis = reportedAt,
            currentUntilMillis = currentUntil,
            pending = pending,
            failed = failed,
            battery = battery,
            batteryCurrentUntilMillis = batteryUntil,
            batteryLow = battery != null && battery <= LOW_BATTERY_THRESHOLD && status.omi.isCharging != true,
            statusHeadline = glance.headline,
            statusDetail = glance.detail.ifEmpty { null },
            needsAttention = glance.tone == PendantGlance.Tone.NeedsHim,
        )
    }

    /** True for cards that carry passwords, sign-ins, or owner-verification gates (never show draft text on watch). */
    fun isSensitiveCard(card: RequestForOwner): Boolean =
        card.isSignIn || card.isPurchase || card.isAdmin || card.options.any { it.verifiesOwner || it.unlocksHost || it.signsIn || it.runsAdmin }

    /** True only when the watch shows 100% of a plain chat draft untruncated and Life allows one-tap send. */
    fun canSendOnWatch(card: RequestForOwner): Boolean {
        if (isSensitiveCard(card) || card.isRedoing || card.blockedBy != null) return false
        val draft = card.draft ?: return false
        if (draft.mentions.isNotEmpty()) return false
        if (!CardNotification.isDraftReady(card)) return false
        if (!card.canSend(WatchCommandHandler.WATCH_DRAWN)) return false
        if (CardNotification.answer(CardNotification.SEND, null, card) == null) return false
        val text = draft.bubbleWords.joinToString(" ")
        val cleaned = WatchSnapshot.clean(text, Int.MAX_VALUE)
        return cleaned.isNotEmpty() && cleaned.length <= WatchSnapshot.MAX_DRAFT_CHARS
    }

    /**
     * Summarizes waiting cards safely for the watch. Returns null when Hidden in Life is revealed so hidden items
     * never leak onto the wrist (`shouldPublishHomeGlance`).
     */
    fun cardsOf(
        page: ThreadPage,
        readAtMillis: Long,
        showsHiddenInLife: Boolean,
        isGone: (RequestThreadItem) -> Boolean = { false },
    ): Triple<Long, Int, List<WatchCard>>? {
        if (!shouldPublishHomeGlance(showsHiddenInLife)) return null
        val waiting = page.waiting
            .filterNot(isGone)
            .mapNotNull { it.card }
            .sortedBy { it.deadline?.toEpochMilli() ?: Long.MAX_VALUE }
        val cards = waiting.take(WatchSnapshot.MAX_CARDS).map { card ->
            val sensitive = isSensitiveCard(card)
            val draft = card.draft.takeUnless { sensitive || card.isRedoing }
            val draftText = draft?.bubbleWords?.joinToString(" ")?.trim()?.ifEmpty { null }
            val recipient = draft?.let {
                DraftDestination.shownName(it.to, card.isRecipientGuessed) +
                    it.channel?.let { ch -> " on ${NetworkName.of(ch)}" }.orEmpty()
            }
            WatchSnapshot.card(
                ref = card.ref,
                title = card.title,
                cardVersion = card.cardVersion,
                hasDraft = draft != null,
                recipient = recipient,
                draft = draftText,
                deadlineMillis = card.deadline?.toEpochMilli(),
                isSensitive = sensitive,
                canSend = canSendOnWatch(card),
                canReply = !sensitive && CardNotification.answer(CardNotification.REPLY, "x", card) != null,
                canLater = !sensitive && CardNotification.answer(CardNotification.LATER, null, card) != null,
            )
        }
        return Triple(readAtMillis, waiting.size, cards)
    }

    fun eventOf(event: HomeGlance.Event?): WatchEvent? =
        event?.let { WatchEvent(title = WatchSnapshot.clean(it.title, WatchSnapshot.MAX_TITLE_CHARS), startsAtMillis = it.startsAt, place = it.place) }
}

/**
 * Phone-side Wear OS relay (`WatchRelay.swift` counterpart): maintains the latest sanitized [WatchSnapshot], stamps
 * monotonic sequence numbers across pairings, deduplicates unchanged updates, and pushes an explicit `cleared = true`
 * wipe on unpair/re-pair (`Store.left()`).
 */
class WatchRelay(
    private val prefs: SharedPreferences,
    private val transport: WatchTransport,
    private val scope: CoroutineScope,
    private val currentPairingId: () -> String? = { null },
    private val now: () -> Long = System::currentTimeMillis,
    ioDispatcher: CoroutineDispatcher = Dispatchers.IO,
) {
    private val lock = Any()
    /** Serializes every DataClient write in strict FIFO order so an older update can never land after `clear()`. */
    private val outbound = Channel<String>(Channel.UNLIMITED)
    private var lastSequence: Long = prefs.getLong(SEQUENCE_KEY, 0L)
    private var lastSent: WatchSnapshot? = null
    private var lastSentAt: Long = 0L

    private var recording: WatchRecordingGlance? = null
    private var cardsReadAt: Long? = null
    private var waitingCount: Int = 0
    private var cards: List<WatchCard> = emptyList()
    private var nextEventReadAt: Long? = null
    private var nextEvent: WatchEvent? = null
    private var workReadAt: Long? = null
    private var working: List<String> = emptyList()

    init {
        scope.launch(ioDispatcher) {
            for (payload in outbound) {
                transport.putSnapshot(payload)
            }
        }
    }

    /** Updates pendant status/recording glance (or null when no pendant is paired) and pushes if paired and changed. */
    fun updateRecording(glance: WatchRecordingGlance?) {
        synchronized(lock) {
            if (currentPairingId() == null) return
            recording = glance
            buildAndStampIfChanged()?.let(::enqueueLocked)
        }
    }

    /** Updates waiting cards for `pairingId`; ignored if pairing changed or Hidden in Life is revealed. */
    fun updateCards(
        pairingId: String,
        readAtMillis: Long,
        count: Int,
        items: List<WatchCard>,
        showsHiddenInLife: Boolean,
    ) {
        if (!shouldPublishHomeGlance(showsHiddenInLife)) return
        synchronized(lock) {
            if (currentPairingId() != pairingId) return
            cardsReadAt = readAtMillis
            waitingCount = count
            cards = items.take(WatchSnapshot.MAX_CARDS)
            buildAndStampIfChanged()?.let(::enqueueLocked)
        }
    }

    /** Updates next calendar event for `pairingId`. */
    fun updateEvent(pairingId: String, readAtMillis: Long, event: WatchEvent?, showsHiddenInLife: Boolean) {
        if (!shouldPublishHomeGlance(showsHiddenInLife)) return
        synchronized(lock) {
            if (currentPairingId() != pairingId) return
            nextEventReadAt = readAtMillis
            nextEvent = event
            buildAndStampIfChanged()?.let(::enqueueLocked)
        }
    }

    /** Updates active agent work lines for `pairingId`. */
    fun updateWork(pairingId: String, readAtMillis: Long, doing: List<String>, showsHiddenInLife: Boolean) {
        if (!shouldPublishHomeGlance(showsHiddenInLife)) return
        synchronized(lock) {
            if (currentPairingId() != pairingId) return
            workReadAt = readAtMillis
            working = doing.take(WatchSnapshot.MAX_WORK_LINES).map { WatchSnapshot.clean(it, WatchSnapshot.MAX_TITLE_CHARS) }
            buildAndStampIfChanged()?.let(::enqueueLocked)
        }
    }

    /** Clears cards/events/work (e.g. when Hidden in Life toggles) without dropping pendant status. */
    fun clearContent() {
        synchronized(lock) {
            cardsReadAt = null
            waitingCount = 0
            cards = emptyList()
            nextEventReadAt = null
            nextEvent = null
            workReadAt = null
            working = emptyList()
            if (currentPairingId() != null) buildAndStampIfChanged()?.let(::enqueueLocked)
        }
    }

    /** Unpaired or switched pairings: wipes ALL watch data via an explicit higher-sequence `cleared = true` snapshot. */
    fun clear() {
        synchronized(lock) {
            recording = null
            cardsReadAt = null
            waitingCount = 0
            cards = emptyList()
            nextEventReadAt = null
            nextEvent = null
            workReadAt = null
            working = emptyList()
            val timestamp = now()
            val seq = nextSequenceLocked(timestamp)
            WatchSnapshot.cleared(sequence = seq, sentAtMillis = timestamp).also {
                lastSent = it
                lastSentAt = timestamp
                enqueueLocked(it)
            }
        }
    }

    private fun buildAndStampIfChanged(): WatchSnapshot? {
        val timestamp = now()
        val candidate = WatchSnapshot(
            sequence = 0L,
            sentAtMillis = timestamp,
            cleared = false,
            recording = recording,
            cardsReadAtMillis = cardsReadAt,
            waitingCount = waitingCount,
            cards = cards,
            nextEventReadAtMillis = nextEventReadAt,
            nextEvent = nextEvent,
            workReadAtMillis = workReadAt,
            working = working,
        )
        val previous = lastSent
        if (!candidate.hasContentChangeFrom(previous)) return null
        // Throttle sound-only updates to once per minute (matching WatchRelay.swift).
        val prevRec = previous?.recording
        val curRec = candidate.recording
        if (previous != null && !previous.cleared && prevRec != null && curRec != null &&
            candidate.cards == previous.cards && candidate.waitingCount == previous.waitingCount &&
            candidate.nextEvent == previous.nextEvent && candidate.working == previous.working &&
            curRec.changeFrom(prevRec) == WatchRecordingGlance.Change.Sound &&
            timestamp - lastSentAt < WatchRecordingGlance.SOUND_STEP_MILLIS
        ) return null

        val seq = nextSequenceLocked(timestamp)
        return candidate.copy(sequence = seq).also {
            lastSent = it
            lastSentAt = timestamp
        }
    }

    private fun nextSequenceLocked(timestamp: Long): Long {
        val next = maxOf(lastSequence + 1L, timestamp.coerceAtLeast(1L))
        lastSequence = next
        prefs.edit().putLong(SEQUENCE_KEY, next).apply()
        return next
    }

    /** Enqueues inside `lock` so FIFO delivery order strictly matches monotonic sequence assignment. */
    private fun enqueueLocked(snapshot: WatchSnapshot) {
        outbound.trySend(snapshot.encode())
    }

    companion object {
        /** Deliberately NOT in `PairingStore.OF_PAIRING` so unpair wipes always carry a strictly higher sequence. */
        internal const val SEQUENCE_KEY = "watch.sequence"

        /** Helper for `Store`: maps live Android pendant flows into [WatchRecordingGlance]. */
        fun recordingForContext(
            context: Context,
            status: PendantStatus,
            hasPendant: Boolean,
            isSyncOn: Boolean,
            settings: PhoneSettings,
            nowMillis: Long = System.currentTimeMillis(),
        ): WatchRecordingGlance {
            val isAllowed = SyncService.mayRun(isSyncOn = true) {
                context.checkSelfPermission(it) == android.content.pm.PackageManager.PERMISSION_GRANTED
            }
            return WatchSnapshotBuilder.recordingOf(
                status = status,
                hasPendant = hasPendant,
                isSyncOn = isSyncOn,
                access = if (isAllowed) NearbyAccess.Allowed else NearbyAccess.NotAsked,
                settings = settings,
                nowMillis = nowMillis,
                clock = { moment(context, it) },
            )
        }
    }
}
