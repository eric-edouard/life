package com.ericedouard.life.settings

import androidx.compose.runtime.Composable
import com.ericedouard.life.App
import com.ericedouard.life.pairing.PairingRoute
import com.ericedouard.life.shell.Page
import com.ericedouard.life.shell.PageFrame
import com.ericedouard.life.shell.ScrollingColumn
import com.ericedouard.life.shell.Tab
import com.ericedouard.life.update.NewVersion

/** Settings: today, what this phone is paired with. */
data object SettingsPage : Page {
    @Composable override fun Content(app: App) = PageFrame(app, "Settings") { padding ->
        ScrollingColumn(padding) {
            NewVersion(app)
            PairingRoute(app.store.pairing, app.pairing, app::offerPairing, close = { app.pages.closeAll(Tab.Life) })
        }
    }
}
