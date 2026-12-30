package com.ericedouard.life.settings

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.text.input.setTextAndPlaceCursorAtEnd
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import com.ericedouard.life.App
import com.ericedouard.life.thread.AskedFrom
import com.ericedouard.life.shell.PageFrame
import com.ericedouard.life.shell.Tab
import com.ericedouard.life.thread.AskField
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.body

/** Any change, in his words: they go to Life as an ordinary ask with the page he was on, and the answer shows in the
 * thread. Typing also finds settings by any of their names. */
data class SettingsAskPage(val ask: SettingsAsk) : SettingsPlace {
    @Composable override fun Content(app: App) {
        val draft = app.draft(ask.screen)
        PageFrame(
            app, ask.title,
            field = { AskField(app, AskedFrom(open = ask.screen, tab = "settings"), ask.prompt) { app.pages.closeAll(Tab.Life) } },
        ) { padding ->
            SettingsColumn(padding) {
                val view = app.store.settingsModel.view
                val typed = draft.text.trim().toString()
                if (typed.isEmpty()) {
                    ask.lead?.let { Said(it, isLarge = true) }
                    ask.examples.forEach { example ->
                        BasicText(
                            example,
                            Modifier.fillMaxWidth()
                                .clickable(onClickLabel = "Put these words in the field") { draft.setTextAndPlaceCursorAtEnd(example) }
                                .inset.padding(vertical = 14.dp),
                            style = body(Brand.current.ink),
                        )
                    }
                    if (ask.findsSettings) SettingsRow(app, SettingsPath.All, "All settings", "A to Z")
                } else if (ask.findsSettings) {
                    val place = com.ericedouard.life.pendant.pendantPlace(app)
                    val found = remember(view, typed, place) { SettingsFind.matching(typed, view, place) }
                    if (found.isNotEmpty()) Found(app, view, found)
                }
            }
        }
    }
}
