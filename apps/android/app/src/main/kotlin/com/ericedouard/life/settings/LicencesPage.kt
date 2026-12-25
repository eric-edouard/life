package com.ericedouard.life.settings

import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.platform.LocalResources
import com.ericedouard.life.App
import com.ericedouard.life.R
import com.ericedouard.life.shell.Page
import com.ericedouard.life.shell.PageFrame
import com.ericedouard.life.shell.ScrollingColumn
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.small

/** What others made that this app carries for the Omi's update, and on which terms (`NOTICE`). */
data object LicencesPage : Page {
    @Composable override fun Content(app: App) = PageFrame(app, "Licences") { padding ->
        val resources = LocalResources.current
        val words = remember { resources.openRawResource(R.raw.licences).use { it.readBytes() }.decodeToString() }
        ScrollingColumn(padding) { BasicText(words, style = small(Brand.current.ink)) }
    }
}
