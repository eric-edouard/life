package com.ericedouard.life.messaging

import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.repeatOnLifecycle
import com.ericedouard.life.App
import com.ericedouard.life.answers.NetworkName
import com.ericedouard.life.answers.RequestForOwner
import com.ericedouard.life.cards.CardPage
import com.ericedouard.life.search.SearchField
import com.ericedouard.life.settings.phone.PhoneSettings
import com.ericedouard.life.settings.PairPage
import com.ericedouard.life.settings.SettingSave
import com.ericedouard.life.settings.SettingsOpening
import com.ericedouard.life.settings.SettingsPath
import com.ericedouard.life.settings.openSettings
import com.ericedouard.life.shell.Page
import com.ericedouard.life.shell.PageFrame
import com.ericedouard.life.shell.Tab
import com.ericedouard.life.toasts.Toast
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonPrimitive

/** The Messaging tab: his chats from every network, and which of them show. */
@Composable
fun MessagingRoute(app: App) = PageFrame(app, "Messaging", isRoot = true, field = {
    SearchField(app.store.search, app.dictationHost, app.pages, Tab.Messaging)
}) { padding ->
    val words = app.store.search.chats.text.toString().trim()
    if (words.isNotEmpty()) {
        ChatSearch(app.store::api, app.chats, app.pages, words, padding)
        return@PageFrame
    }
    val chats = app.chats
    ChatListScreen(app, chats.list, padding, openArchived = { app.pages.open(ArchivedChatsPage) }) {
        val networks = chats.list.newest?.networks.orEmpty()
        // One network is no choice, but for taking off a filter he set when there were more.
        if (networks.size > 1 || chats.sources != null) ChatFilters(networks, chats, showBy = app::showChatsBy)
    }
}

/** The chats he archived in Life. */
data object ArchivedChatsPage : Page {
    override val tab get() = Tab.Messaging

    @Composable override fun Content(app: App) {
        KeepRead(app, app.chats.archived, LOOKED_AT_MILLIS)
        PageFrame(app, "Archived") { ChatListScreen(app, app.chats.archived, it) }
    }
}

/** The list kept as Life has it while the app is in front: live on Messaging, now and then elsewhere for the tab's count.
 * Another choice of rows is read at once. */
@Composable
fun KeepChatsUpToDate(app: App, life: String?) {
    if (life == null) return
    val chats = app.chats
    val isLookedAt = app.pages.selected == Tab.Messaging
    LaunchedEffect(isLookedAt) { if (!isLookedAt) chats.list.keepNewest() }
    if (isLookedAt) InFront(app, life) { chats.follow(app.pages::hasChat) } else KeepRead(app, chats.list, COUNTED_MILLIS)
    val settings by app.store.settings.phone.collectAsStateWithLifecycle()
    LaunchedEffect(settings.messagingRows, app.store.settingsModel.landed) { chats.settingsRead() }
    // Elsewhere the count's read brings it, and coming back does.
    if (isLookedAt) InFront(app, settings.messagingRows, chats.isByPerson, chats.sources) {
        // Not left to the poll, which may be held for most of a minute. The first read is the followers' above.
        while (chats.list.newest != null && !chats.list.isShapeRead && !chats.list.refresh()) delay(Chats.RETRY_MILLIS)
    }
}

@Composable
private fun KeepRead(app: App, list: ChatListModel, millis: Long) = InFront(app, list, millis) {
    while (true) {
        list.refresh()
        delay(millis)
    }
}

/** Runs `then` while the app is in front, again as it comes back, on another network and for other `keys`. */
@Composable
internal fun InFront(app: App, vararg keys: Any?, then: suspend () -> Unit) {
    val owner = LocalLifecycleOwner.current
    val network by app.store.network.network.collectAsStateWithLifecycle()
    LaunchedEffect(owner, network, *keys) { owner.repeatOnLifecycle(Lifecycle.State.STARTED) { then() } }
}

/** `heldSend` from what the app holds now; reads how he signs in again while a sign-in holds it. */
@Composable
internal fun App.heldSendNow(
    channel: String?, networks: List<ListedNetwork>? = chats.list.newest?.networks,
): HeldSend? {
    val held = heldSend(
        isLifeOutOfReach = thread.outOfReachSince != null,
        sendsFromHere = chats.list.newest?.sendsFromHere,
        networks = networks,
        channel = channel,
        integrations = store.settingsModel.integrations,
        signInCard = channel?.let { thread.page?.card("fix:signed-out/$it") }?.takeIf { it.isAnswerable }?.card,
    )
    LaunchedEffect(channel, held?.blocker) {
        if (held?.blocker == SendBlocker.SIGNED_OUT) store.settingsModel.refreshIntegrations()
    }
    return held
}

/** What holds the Send of `card`'s draft; mail has no network here. */
@Composable
internal fun App.heldSendOf(card: RequestForOwner?): HeldSend? = heldSendNow(card?.draft?.takeIf { !it.isMail }?.channel)

/** Opens the page that lifts it. What waits stays as it is, and goes on his next tap on Send. */
internal fun App.openRecovery(recovery: SendRecovery) = when (recovery) {
    SendRecovery.Pair -> pages.open(PairPage)
    is SendRecovery.ShowPin -> pages.open(CardPage(recovery.ref))
    is SendRecovery.Reconnect -> openSettings(
        SettingsOpening(listOf(SettingsPath.ReconnectNetwork(recovery.source, NetworkName.of(recovery.source)))),
    )
}

private const val LOOKED_AT_MILLIS = 10_000L
private const val COUNTED_MILLIS = 60_000L

/** His pick of what a row is, kept in Life; put back, and said, when Life did not take it. */
private fun App.showChatsBy(person: Boolean) {
    store.scope.launch {
        chats.showBy(person) {
            val save = store.settingsModel.save(PhoneSettings.MESSAGING_ROWS, JsonPrimitive(if (person) "person" else "chat"))
            when (save) {
                is SettingSave.Refused -> toasts.post(Toast("How chats show wasn’t saved", detail = save.why, tone = Toast.Tone.Problem))
                is SettingSave.Unknown -> toasts.post(Toast("How chats show may not be saved", detail = save.why, tone = Toast.Tone.Problem))
                SettingSave.Saved, SettingSave.Passed -> {}
            }
            save == SettingSave.Saved
        }
    }
}
