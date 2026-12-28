package com.ericedouard.life.pluginchat

import androidx.compose.runtime.Composable
import com.ericedouard.life.App
import com.ericedouard.life.shell.Page
import com.ericedouard.life.shell.Tab

/** The single plugin chat page, opened only from the Life chat's session pill. */
data object PluginChatPage : Page {
    override val tab: Tab = Tab.Life
    override val hidesTabs: Boolean = true

    @Composable
    override fun Content(app: App) {
        PluginChatRoute(app)
    }
}
