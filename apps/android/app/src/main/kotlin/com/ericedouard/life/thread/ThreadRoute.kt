package com.ericedouard.life.thread

import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.ericedouard.life.App
import com.ericedouard.life.connector.AskedFrom
import com.ericedouard.life.onboarding.INTERVIEW_TAB
import com.ericedouard.life.onboarding.Interview
import com.ericedouard.life.pairing.Half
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
                QuietNote(if (isUnread) pairing.unreadWords(Half.Life) else "Pair this phone with Life to see your thread.")
                Pill(if (isUnread) "Pair again" else "Pair with Life", primary = !isUnread) { app.pages.open(SettingsPage) }
            }
        }
        return
    }
    // Only on a thread Life itself says is empty: a page not read yet proves nothing. An ask of his on its way is a line.
    val thread = app.thread
    val isInterviewing = !app.setup.record.isInterviewDone && thread.pagesRead > 0 && thread.page != null && thread.timeline.lines.isEmpty()
    // One field for both, so it keeps its focus as the interview ends.
    val field = @Composable {
        AskField(app, AskedFrom(tab = if (isInterviewing) INTERVIEW_TAB else Tab.Life.name)) { if (isInterviewing) app.setup.finishInterview() }
    }
    PageFrame(app, "Life", isRoot = true, field = field) { padding ->
        if (isInterviewing) ScrollingColumn(padding) { Interview(later = app.setup::finishInterview) } else ThreadScreen(app, padding)
    }
}
