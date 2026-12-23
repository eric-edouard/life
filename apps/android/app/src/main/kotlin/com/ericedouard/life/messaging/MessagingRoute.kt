package com.ericedouard.life.messaging

import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.repeatOnLifecycle
import com.ericedouard.life.App
import com.ericedouard.life.shell.Page
import com.ericedouard.life.shell.PageFrame
import com.ericedouard.life.shell.Tab
import kotlinx.coroutines.delay

/** The Messaging tab: his chats from every network. */
@Composable
fun MessagingRoute(app: App) = PageFrame(app, "Messaging", isRoot = true) { padding ->
    ChatListScreen(app, app.chats.list, padding, openArchived = { app.pages.open(ArchivedChatsPage) })
}

/** The chats he archived in Life. */
data object ArchivedChatsPage : Page {
    override val tab get() = Tab.Messaging

    @Composable override fun Content(app: App) {
        KeepRead(app, app.chats.archived, LOOKED_AT_MILLIS)
        PageFrame(app, "Archived") { ChatListScreen(app, app.chats.archived, it) }
    }
}

/** The list read while the app is in front: often while he is on Messaging, now and then elsewhere for the tab's count. */
@Composable
fun KeepChatsUpToDate(app: App, life: String?) {
    val isLookedAt = app.pages.selected == Tab.Messaging
    LaunchedEffect(isLookedAt) { if (!isLookedAt) app.chats.list.keepNewest() }
    if (life != null) KeepRead(app, app.chats.list, if (isLookedAt) LOOKED_AT_MILLIS else COUNTED_MILLIS)
}

/** Read now, then every `millis`; at once when the app comes forward, on another network, and when he changes what a row is. */
@Composable
private fun KeepRead(app: App, list: ChatListModel, millis: Long) {
    val owner = LocalLifecycleOwner.current
    val network by app.store.network.network.collectAsStateWithLifecycle()
    val settings by app.store.settings.phone.collectAsStateWithLifecycle()
    LaunchedEffect(owner, list, network, settings.messagingRows, millis) {
        owner.repeatOnLifecycle(Lifecycle.State.STARTED) {
            while (true) {
                list.refresh()
                delay(millis)
            }
        }
    }
}

private const val LOOKED_AT_MILLIS = 10_000L
private const val COUNTED_MILLIS = 60_000L
