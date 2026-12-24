package com.ericedouard.life.messaging

import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import com.ericedouard.life.App
import com.ericedouard.life.connector.ChatTarget
import com.ericedouard.life.connector.target
import com.ericedouard.life.shell.Page
import com.ericedouard.life.shell.PageFrame
import com.ericedouard.life.shell.Tab
import com.ericedouard.life.shell.TabbedPages
import kotlinx.coroutines.delay

/** A chat, or a person's chats as one, at the newest or `around` a message. `name`: its row's, shown until it is read. */
data class ChatPage(val target: ChatTarget, val name: String?, val around: String? = null) : Page {
    override val tab get() = Tab.Messaging
    override val hidesTabs get() = true

    @Composable override fun Content(app: App) {
        val model = remember(target) { app.chats.page(target) }
        val row = app.chats.run { list.rows + archived.rows }.firstOrNull { it.target == target }
        var hasOpened by rememberSaveable { mutableStateOf(false) }
        InFront(app, model) {
            if (!hasOpened || !model.isOpen) model.open(around)
            hasOpened = true
            // Not left to the poll, which may be held for most of a minute.
            while (model.problem != null) {
                delay(Chats.RETRY_MILLIS)
                model.refresh()
            }
        }
        DisposableEffect(model) {
            // Another tab, or a page over it, hides it without closing it.
            onDispose { if (!app.pages.hasChat(target)) model.close() }
        }
        val chat = model.chat
        var isInfoOpen by rememberSaveable { mutableStateOf(false) }
        PageFrame(
            app, chat?.name ?: name ?: row?.name ?: "Chat", under = chat?.let { typingLine(app.chats.typingIn(it.chats), it.isGroup) ?: it.subline },
            about = chat?.let { "Chat info" to { isInfoOpen = true } },
            field = { ChatComposer(app, model, row) },
        ) { padding -> ChatPageScreen(app, model, around, hasOpened, row, padding) }
        if (isInfoOpen && chat != null) ChatInfo(app, model, chat) { isInfoOpen = false }
    }
}

/** Whether a page of this chat is open, on top or not. */
internal fun TabbedPages.hasChat(target: ChatTarget): Boolean = Tab.entries.any { tab -> stack(tab).any { (it.page as? ChatPage)?.target == target } }
