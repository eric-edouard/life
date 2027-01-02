package com.ericedouard.life

import android.app.Application
import androidx.lifecycle.viewModelScope
import com.ericedouard.life.answers.ActionState
import com.ericedouard.life.answers.AnswerRequest
import com.ericedouard.life.answers.PushLevel
import com.ericedouard.life.answers.isDiscarded
import com.ericedouard.life.cards.CardPage
import com.ericedouard.life.home.HomeGlance
import com.ericedouard.life.home.HomeWidget
import com.ericedouard.life.home.readNextCalendarEvent
import com.ericedouard.life.messaging.ChatNotificationCopy
import com.ericedouard.life.messaging.ChatNotificationPayload
import com.ericedouard.life.messaging.ChatPage
import com.ericedouard.life.pendant.PendantPage
import com.ericedouard.life.push.ForegroundNotificationRouter
import com.ericedouard.life.push.Push
import com.ericedouard.life.push.PushKind
import com.ericedouard.life.settings.SettingsPath
import com.ericedouard.life.settings.hub.SettingsPathPage
import com.ericedouard.life.settings.shouldPublishHomeGlance
import com.ericedouard.life.shell.Tab
import com.ericedouard.life.thread.ThreadPage
import com.ericedouard.life.toasts.Toast
import com.ericedouard.life.watchrelay.WatchSnapshotBuilder
import java.time.Instant
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/** Foreground push/chat routing and home-glance/watch publishing extracted from `App`. */
internal data class HomeCardInputs(
    val pairingId: String,
    val page: ThreadPage,
    val readAt: Long,
    val gone: Map<String, AnswerRequest>,
    val queuedRefs: Set<String>,
    val states: Map<String, ActionState>,
)

internal suspend fun App.handleForegroundPush(router: ForegroundNotificationRouter, push: Push): Boolean =
    withContext(Dispatchers.Main) {
        if (!thread.isInFront) return@withContext false
        val route = when (push.kind) {
            PushKind.COMPUTER_UPDATE -> ForegroundNotificationRouter.Route.HostUpdate
            PushKind.HOST_MOVING -> ForegroundNotificationRouter.Route.HostMove
            PushKind.PENDANT_WAITS -> ForegroundNotificationRouter.Route.Pendant
            else -> return@withContext false
        }
        val top = pages.top.page
        val context = ForegroundNotificationRouter.Context(
            isOnMainThread = pages.isThreadInFront && !setup.isShowing,
            isCardDestinationVisible = top is CardPage,
            isPendantVisible = top is PendantPage,
            isHostUpdatesVisible = top == SettingsPathPage(SettingsPath.Updates),
        )
        if (push.kind == PushKind.COMPUTER_UPDATE) {
            viewModelScope.launch { hostUpdates.refresh() }
        }
        val decision = router.decide(
            event = ForegroundNotificationRouter.Event(
                identifier = push.pushId ?: push.kind.wire,
                title = push.kind.title,
                body = push.kind.body,
                route = route,
                kind = push.kind.wire,
            ),
            context = context,
            now = Instant.now(),
        )
        decision.toast?.let { spec ->
            val action = when (spec.route) {
                ForegroundNotificationRouter.Route.HostUpdate -> Toast.Action("Open") { openSettingsAt("computer/updates") }
                ForegroundNotificationRouter.Route.HostMove -> Toast.Action("Connect") { openHostMoveScanner(autoScan = true) }
                ForegroundNotificationRouter.Route.Pendant -> Toast.Action("Open") { pages.open(PendantPage) }
                else -> null
            }
            toasts.post(Toast(spec.title, detail = spec.detail, action = action), spec.subjectKey)
        }
        true
    }

internal suspend fun App.handleForegroundChat(
    router: ForegroundNotificationRouter,
    push: Push,
    payload: ChatNotificationPayload,
): Boolean = withContext(Dispatchers.Main) {
    if (!thread.isInFront) return@withContext false
    val top = pages.top
    val chatPage = top.page as? ChatPage
    val isSameChat = chatPage != null && (
        chatPage.target.chat == payload.chatRef ||
            (payload.person != null && chatPage.target.person == payload.person)
        )
    val context = ForegroundNotificationRouter.Context(
        isOnMainThread = pages.isThreadInFront && !setup.isShowing,
        isChatDestinationVisible = isSameChat,
        isMessagingListVisible = top.tab == Tab.Messaging && top.page == null && !setup.isShowing,
        visibleChatRef = chatPage?.target?.chat,
    )
    val decision = router.decide(
        event = ForegroundNotificationRouter.Event(
            identifier = payload.pushId,
            title = ChatNotificationCopy.title(payload),
            subtitle = ChatNotificationCopy.summaryBody(payload),
            route = ForegroundNotificationRouter.Route.ChatMessage(
                pushId = payload.pushId,
                chatRef = payload.chatRef,
                newestMessageId = payload.newestKey,
            ),
            kind = PushKind.CHAT_MESSAGE.wire,
            isQuiet = push.level == PushLevel.PASSIVE || payload.isAlreadyRead,
        ),
        context = context,
        now = Instant.now(),
    )
    decision.toast?.let { spec ->
        val action = Toast.Action("Open") { openRef(payload.chatRef) }
        toasts.post(Toast(spec.title, detail = spec.detail, action = action), spec.subjectKey)
    }
    true
}

internal fun App.publishHomeCards(
    pairingId: String,
    page: ThreadPage,
    readAt: Long,
    gone: Map<String, AnswerRequest>,
    queuedRefs: Set<String>,
    answerStates: Map<String, ActionState>,
) {
    val current = store.pairing.load()?.takeIf { it.pairingId == pairingId } ?: return
    if (!shouldPublishHomeGlance(hidden.showsHiddenInLife)) return
    val cards = HomeGlance.cardsOf(page, readAt, current.endpoint.origin, current.endpoint.clientId) { ask ->
        HomeGlance.isLocallyHandled(ask, ask.isDiscarded(gone), queuedRefs, answerStates)
    }
    WatchSnapshotBuilder.cardsOf(page, readAt, hidden.showsHiddenInLife) { ask ->
        HomeGlance.isLocallyHandled(ask, ask.isDiscarded(gone), queuedRefs, answerStates)
    }?.let { (at, count, items) ->
        store.watchRelay.updateCards(pairingId, at, count, items, hidden.showsHiddenInLife)
    }
    if (store.homeGlance.update(pairingId, current.endpoint.origin, current.endpoint.clientId) { it.copy(cards = cards) }) {
        HomeWidget.refresh(getApplication<Application>())
    }
}

internal fun App.refreshHomeEvent() {
    if (!shouldPublishHomeGlance(hidden.showsHiddenInLife)) return
    val asked = System.currentTimeMillis()
    if (asked - homeEventReadAt < HomeGlance.EVENT_READS_EVERY_MILLIS) return
    homeEventReadAt = asked
    viewModelScope.launch {
        val current = withContext(Dispatchers.IO) { store.pairing.load() } ?: return@launch
        val read = runCatching { store.api()?.takeIf { it.pairingId == current.pairingId }?.readNextCalendarEvent() }.getOrNull() ?: return@launch
        withContext(Dispatchers.IO) {
            if (store.pairing.load()?.pairingId != current.pairingId) return@withContext
            if (!shouldPublishHomeGlance(hidden.showsHiddenInLife)) return@withContext
            val event = HomeGlance.NextEvent(readAt = asked, event = HomeGlance.eventOf(read.event))
            store.watchRelay.updateEvent(current.pairingId, asked, WatchSnapshotBuilder.eventOf(event.event), hidden.showsHiddenInLife)
            if (store.homeGlance.update(current.pairingId, current.endpoint.origin, current.endpoint.clientId) { it.copy(nextEvent = event) }) {
                HomeWidget.refresh(getApplication<Application>())
            }
        }
    }
}
