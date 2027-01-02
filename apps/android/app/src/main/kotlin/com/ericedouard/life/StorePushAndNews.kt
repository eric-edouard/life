package com.ericedouard.life

import android.app.KeyguardManager
import android.os.SystemClock
import com.ericedouard.life.answers.PushLevel
import com.ericedouard.life.cards.readAppointment
import com.ericedouard.life.cards.setAppointmentKept
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.messaging.ChatNoticeActions
import com.ericedouard.life.messaging.ReadReceipt
import com.ericedouard.life.connector.ReadTo
import com.ericedouard.life.messaging.changeChatMarks
import com.ericedouard.life.messaging.readChatNotification
import com.ericedouard.life.messaging.sendReadReceipt
import com.ericedouard.life.pendant.SyncService
import com.ericedouard.life.connector.attempt
import com.ericedouard.life.push.AndroidLiveNotificationSink
import com.ericedouard.life.push.LiveNotificationSnapshot
import com.ericedouard.life.push.NewsWorker
import com.ericedouard.life.push.Push
import com.ericedouard.life.push.PushWake
import com.ericedouard.life.connector.PhoneReport
import com.ericedouard.life.thread.LocalRing
import com.ericedouard.life.thread.ReminderRinger
import com.ericedouard.life.thread.RingPairing
import com.ericedouard.life.thread.ThreadActions
import com.ericedouard.life.thread.ThreadPage
import com.ericedouard.life.thread.Told
import com.ericedouard.life.thread.readLifeConversation
import com.ericedouard.life.thread.stopNotified
import com.ericedouard.life.thread.withPressAnswer
import com.ericedouard.life.watchrelay.WatchCommandHandler
import com.ericedouard.life.watchrelay.WatchPendantControl
import com.ericedouard.life.watchrelay.WatchSnapshotBuilder
import java.time.Instant
import java.time.ZoneId
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.TimeoutCancellationException
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonPrimitive
import java.net.SocketTimeoutException

/** Push handling, news notifications, notification action handlers, local ring posting, and watch commands for `Store`. */
internal fun Store.createPushWake(): PushWake = PushWake(
    standIns, cardNotices, { pushToken.isOfPairing() }, { foreground.current?.showInFront() == true },
    { api()?.let { tellNews(it).isSuccess } == true }, { NewsWorker.start(context) }, scope,
    readPush = { push -> api()?.let { tellPushedEntry(it, push) } == true },
    readAppointment = { push -> api()?.let { tellPushedAppointment(it, push) } == true },
    onForegroundPush = { push -> foreground.current?.onForegroundPush(push) == true },
    onHostMoving = { hostMove.markMoving() },
    readChatNotification = { push -> api()?.let { tellPushedChat(it, push) } == true },
    postChatStandIn = { push ->
        push.pushId?.let { chatNotices.postStandIn(it, push.level ?: PushLevel.ACTIVE) }
    },
    removeChatNotifications = { ids -> chatNotices.remove(ids) },
    onTimeout = { push ->
        reportProgress(
            PhoneReport.pushEvent(
                kind = push.kind.telemetryKind,
                outcome = "timeout",
                phoneBuild = phoneBuild,
            ),
        )
    },
)

internal suspend fun Store.doTellNews(api: LifeAPI): Result<ThreadPage> {
    val asked = System.currentTimeMillis()
    val startedAtMs = SystemClock.elapsedRealtime()
    val result = attempt { api.readLifeConversation() }
    val elapsedMs = (SystemClock.elapsedRealtime() - startedAtMs).coerceAtLeast(0L)
    val outcome = when {
        result.isSuccess -> "ok"
        result.exceptionOrNull() is SocketTimeoutException ||
            result.exceptionOrNull() is TimeoutCancellationException -> "timeout"
        else -> "error"
    }
    reportProgress(
        PhoneReport.readLatency(
            surface = "ask_life",
            durationMs = elapsedMs,
            outcome = outcome,
            phoneBuild = phoneBuild,
        ),
    )
    return result.onSuccess { page ->
        fetchSounds(page)
        if (pairing.load()?.pairingId != api.pairingId) return@onSuccess
        presses.follow(page.entries)
        attempt { told.notify(api.pairingId, page) }
        attempt { cardsTold.notify(api.pairingId, page) }
        liveNotifications.syncEntries(api.pairingId, page.entries, asked)
        // What this read did not hold is over. One posted since may be about something newer.
        standIns.take { it.kind.isRead && it.postedAt < asked }
    }
}

internal suspend fun Store.doTellPushedEntry(api: LifeAPI, push: Push): Boolean {
    val pushId = push.pushId ?: return false
    val page = attempt { api.readLifeConversation(pushId = pushId) }.getOrNull() ?: return false
    fetchSounds(page)
    if (pairing.load()?.pairingId != api.pairingId || page.entries.isEmpty()) return false
    val matched = page.matchedEntryId?.let { id -> page.entries.firstOrNull { it.id == id } } ?: page.entries.last()
    presses.follow(page.entries)
    liveNotifications.publish(LiveNotificationSnapshot.fromEntry(api.pairingId, matched.withPressAnswer(page.entries), System.currentTimeMillis()))
    return attempt { told.notifyPush(api.pairingId, push.kind.wire, page, alerts = push.level != PushLevel.PASSIVE) }.getOrDefault(false)
}

private suspend fun Store.fetchSounds(page: ThreadPage) =
    sounds.fetch(page.cards.map { it.card?.sound } + page.entries.flatMap { listOf(it.sound, it.reminder?.sound) })

internal suspend fun Store.doTellPushedAppointment(api: LifeAPI, push: Push): Boolean {
    val pushId = push.pushId ?: return false
    val appointment = attempt { api.readAppointment(pushId = pushId) }.getOrNull() ?: return false
    if (pairing.load()?.pairingId != api.pairingId) return false
    standIns.postAppointment(push, appointment)
    return true
}

internal suspend fun Store.doTellPushedChat(api: LifeAPI, push: Push): Boolean {
    val pushId = push.pushId ?: return false
    val payload = attempt { api.readChatNotification(pushId = pushId) }.getOrElse { error ->
        if (error is LifeError.Refused) {
            chatNotices.remove(setOf(pushId))
            return true
        }
        return false
    }
    sounds.fetch(listOf(payload.sound))
    if (pairing.load()?.pairingId != api.pairingId) return false
    if (foreground.current?.onForegroundChat(push, payload) == true) return true
    chatNotices.post(payload, level = push.level ?: PushLevel.ACTIVE)
    return true
}

internal fun Store.createChatNoticeActions(): ChatNoticeActions = ChatNoticeActions(
    pairing = { pairing.load()?.pairingId },
    isLocked = { context.getSystemService(KeyguardManager::class.java).isDeviceLocked },
    notices = chatNotices,
    sendReply = { card -> answers.askAndSendTyped(card, isReachable = { network.isThere }) },
    markRead = { chatRef, newest ->
        val activeApi = api() ?: return@ChatNoticeActions false
        val markedInLife = attempt {
            activeApi.changeChatMarks(
                listOf(ReadTo(chatRef.description, newest?.description)),
                "markedUnread",
                JsonPrimitive(false),
            )
        }.isSuccess
        if (markedInLife && newest != null) {
            attempt { activeApi.sendReadReceipt(ReadReceipt(chatRef.description, newest.description)) }
        }
        markedInLife
    },
    setMutedUntil = { chatRef, until ->
        val activeApi = api() ?: return@ChatNoticeActions false
        attempt {
            activeApi.changeChatMarks(
                listOf(ReadTo(chatRef, null)),
                "mutedUntil",
                until?.let(::JsonPrimitive) ?: JsonNull,
            )
        }.isSuccess
    },
    clock = chatNotices::clock,
)

internal fun Store.createThreadActions(): ThreadActions = ThreadActions(
    pairing = { pairing.load()?.pairingId },
    isLocked = { context.getSystemService(KeyguardManager::class.java).isDeviceLocked },
    stopRun = { askKey ->
        val api = api() ?: return@ThreadActions false
        foreground.current?.stopInThread(askKey) ?: api.stopNotified(askRecords, askKey, Instant.now())
    },
    removeAppointment = { appointmentId ->
        val api = api() ?: return@ThreadActions false
        attempt { api.setAppointmentKept(appointmentId, isOn = false) }.isSuccess
    },
    dismiss = { tag ->
        if (tag == AndroidLiveNotificationSink.TAG) {
            liveNotifications.dismissCurrent()
        } else {
            notices.remove(tag)
            standIns.take { it.pushId != null && tag.endsWith("/${it.pushId}") }
        }
    },
    failed = { tag, why ->
        if (tag == AndroidLiveNotificationSink.TAG) {
            liveNotifications.showActionFailed(why)
        } else {
            notices.actionFailed(tag, why)
        }
        android.util.Log.d("LifeThreadActions", why)
    },
)

internal fun Store.createWatchCommands(): WatchCommandHandler = WatchCommandHandler(
    pairing = { pairing.load()?.pairingId },
    pendant = object : WatchPendantControl {
        override val hasPendant get() = pendant.chosen.value != null
        override val kind get() = pendant.kind
        override val isSyncOn get() = pendant.isSyncOn
        override val isAllowed get() = SyncService.maySyncPendant(context)
        override val status get() = pendant.status
        override fun askRecording(toRecord: Boolean) {
            pendant.recordingAsked.trySend(toRecord)
        }
    },
    answers = answers,
    readConversation = { (api() ?: throw LifeError.NotPaired).readLifeConversation() },
    clock = cardNotices::clock,
    onCardSettled = {
        val activeId = pairing.load()?.pairingId ?: return@WatchCommandHandler
        if (foreground.current?.showsHiddenInLife() == true) return@WatchCommandHandler
        scope.launch(Dispatchers.IO) {
            val page = attempt { (api() ?: throw LifeError.NotPaired).readLifeConversation() }.getOrNull() ?: return@launch
            val hidden = foreground.current?.showsHiddenInLife() == true
            if (hidden) return@launch
            val now = System.currentTimeMillis()
            WatchSnapshotBuilder.cardsOf(page, now, hidden)?.let { (readAt, count, items) ->
                watchRelay.updateCards(activeId, readAt, count, items, hidden)
            }
        }
    },
)

internal fun Store.doPostLocalRing(ring: LocalRing, note: String? = null) {
    val body = listOfNotNull(ring.body.ifBlank { null }, note).joinToString("\n")
    notices.post(
        Told.News(
            tag = Told.tagOf(ring.reminderId),
            text = body,
            title = ring.title,
            reminder = ring.toReminder(),
            isAlarm = ring.isAlarm,
        ),
        alerts = true,
    )
}

internal fun Store.doPostLockedBootRingsIfDue(pairingId: String, now: Instant, zone: ZoneId) {
    val creds = pairing.load()?.takeIf { it.pairingId == pairingId } ?: return
    val ringPairing = RingPairing(creds.pairingId, creds.endpoint.origin, creds.endpoint.clientId)
    for (planned in reminderRingerStore.plan) {
        val local = LocalRing.of(planned, ringPairing, now, zone) ?: continue
        val oneShot = local.oneShotInstant(zone) ?: continue
        if (reminderRingerStore.held[local.identifier]?.isSounding == true) continue
        if (!oneShot.isAfter(now) && reminderRinger.onRingFired(local, pairingId, now, zone)) {
            postLocalRing(local, note = ReminderRinger.LOCKED_BOOT_NOTICE)
        }
    }
}
