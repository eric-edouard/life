package com.ericedouard.life.pendant

import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.ericedouard.life.App
import com.ericedouard.life.shell.Page
import com.ericedouard.life.shell.PageFrame
import com.ericedouard.life.shell.ScrollingColumn

/** The activity's sync switch: it asks for permissions, which only an activity can. */
val LocalSyncSwitch = staticCompositionLocalOf<SyncSwitch> { error("MainActivity provides it") }

data object PendantPage : Page {
    @Composable override fun Content(app: App) {
        val status by app.store.pendant.status.collectAsStateWithLifecycle()
        val pairing by app.store.pairing.status.collectAsStateWithLifecycle()
        val sync = LocalSyncSwitch.current
        PageFrame(app, "Pendant") { padding ->
            ScrollingColumn(padding) { PendantSheet(status, pairing, app.store.pendant, sync, set = {
                // Looking for one, he has one after all.
                if (it && app.setup.record.hasNoPendant) app.sayNoPendant(false)
                sync.set(it)
            }) }
        }
    }
}
