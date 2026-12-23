package com.ericedouard.life.messaging

import androidx.compose.runtime.Composable
import com.ericedouard.life.App
import com.ericedouard.life.shell.PageFrame
import com.ericedouard.life.shell.ScrollingColumn
import com.ericedouard.life.ui.QuietNote

/** The Messaging tab: his chats are not drawn on Android yet, and it says so. */
@Composable
fun MessagingRoute(app: App) = PageFrame(app, "Messaging", isRoot = true) { padding ->
    ScrollingColumn(padding) { QuietNote("Your chats aren’t on Android yet. Messages Life wants to send for you are in the Life tab.") }
}
