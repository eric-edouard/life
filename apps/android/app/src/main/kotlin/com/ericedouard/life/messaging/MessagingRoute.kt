package com.ericedouard.life.messaging

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.text.input.rememberTextFieldState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.saveable.rememberSaveableStateHolder
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.repeatOnLifecycle
import com.ericedouard.life.App
import com.ericedouard.life.settings.PhoneSettings
import com.ericedouard.life.settings.SettingSave
import com.ericedouard.life.shell.Page
import com.ericedouard.life.shell.PageFrame
import com.ericedouard.life.shell.Tab
import com.ericedouard.life.toasts.Toast
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonPrimitive

/** The Messaging tab: his chats from every network and which of them show, or what he searches them for. */
@Composable
fun MessagingRoute(app: App) = PageFrame(app, "Messaging", isRoot = true) { padding ->
    val chats = app.chats
    val words = rememberTextFieldState()
    val lists = rememberSaveableStateHolder()
    val isOutOfReach = app.thread.outOfReachSince != null
    // Asked again once Life answers.
    LaunchedEffect(chats, isOutOfReach) { chats.search.follow(snapshotFlow { words.text.toString() }) }
    Column(Modifier.fillMaxSize().padding(top = padding.calculateTopPadding()), horizontalAlignment = Alignment.CenterHorizontally) {
        // With no network there is nothing to search.
        if (chats.list.newest?.networks?.isEmpty() != true || words.text.isNotEmpty()) ChatSearchField(app, words)
        val under = PaddingValues(bottom = padding.calculateBottomPadding())
        val query = chats.search.query
        // Each keeps its place: the list while he searches, and what he found while he reads a chat.
        if (query.isNotEmpty()) key(query) { ChatSearchResults(app, under) }
        else lists.SaveableStateProvider("list") {
            ChatListScreen(app, chats.list, under, openArchived = { app.pages.open(ArchivedChatsPage) }) {
                val networks = chats.list.newest?.networks.orEmpty()
                // One network is no choice, but for taking off a filter he set when there were more.
                if (networks.size > 1 || chats.sources != null) ChatFilters(networks, chats, showBy = app::showChatsBy)
            }
        }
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
