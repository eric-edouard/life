package com.ericedouard.life.thread

import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.ericedouard.life.App
import com.ericedouard.life.cards.CardPage
import com.ericedouard.life.connector.AskedFrom
import com.ericedouard.life.onboarding.INTERVIEW_TAB
import com.ericedouard.life.onboarding.Interview
import com.ericedouard.life.pairing.Half
import com.ericedouard.life.pairing.PairingStatus
import com.ericedouard.life.settings.SettingsPage
import com.ericedouard.life.shell.PageFrame
import com.ericedouard.life.shell.ScrollingColumn
import com.ericedouard.life.shell.Tab
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.ui.QuietNote

/** The Life tab: his thread, or the way to pair. */
@Composable
fun ThreadRoute(app: App) {
    val pairing by app.store.pairing.status.collectAsStateWithLifecycle()
    if (pairing.life == null) {
        PageFrame(app, "Life", isRoot = true) { padding ->
            ScrollingColumn(padding) {
                val isUnread = Half.Life in pairing.unread
                QuietNote(if (isUnread) PairingStatus.UNREAD else "Pair this phone with Life to see your thread.")
                Pill(if (isUnread) "Pair again" else "Pair with Life", primary = !isUnread) { app.pages.open(SettingsPage) }
            }
        }
        return
    }
    val thread = app.thread
    // Only on a thread Life itself says is empty: a page not read yet proves nothing.
    val isInterviewing = !app.setup.record.isInterviewDone && thread.pagesRead > 0 && thread.page?.items?.isEmpty() == true && thread.asking == null
    val field = @Composable {
        if (isInterviewing) AskField(app, AskedFrom(tab = INTERVIEW_TAB), sent = app.setup::finishInterview)
        else AskField(app, AskedFrom(tab = Tab.Life.name))
    }
    PageFrame(app, "Life", isRoot = true, field = field) { padding ->
        ThreadScreen(
            app.thread, padding, entryToShow = app.entryToShow, wasShown = { isThere ->
                app.entryToShow = null
                if (!isThere) app.toasts.say("That’s further back than this phone shows.")
            },
            openCard = { app.pages.open(CardPage(it)) }, tryAgain = app::refresh,
            interview = if (isInterviewing) ({ Interview(later = app.setup::finishInterview) }) else null,
        )
    }
}
