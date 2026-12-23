package com.ericedouard.life.inbox

import androidx.compose.runtime.Composable
import com.ericedouard.life.App
import com.ericedouard.life.cards.CardPage
import com.ericedouard.life.cards.CardRow
import com.ericedouard.life.connector.AskedFrom
import com.ericedouard.life.connector.ThreadPage
import com.ericedouard.life.onboarding.SetupRow
import com.ericedouard.life.shell.PageFrame
import com.ericedouard.life.shell.ScrollingColumn
import com.ericedouard.life.shell.Tab
import com.ericedouard.life.thread.AskField
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.ui.QuietNote
import com.ericedouard.life.ui.SectionHeading
import com.ericedouard.life.update.NewVersion

/** The Inbox tab: the cards Life's opening screen names, in its parts, each opening its page. */
@Composable
fun InboxRoute(app: App) = PageFrame(app, "Inbox", isRoot = true, field = { AskField(app, AskedFrom(tab = Tab.Inbox.name)) }) { padding ->
    ScrollingColumn(padding) {
        SetupRow(app.setup)
        NewVersion(app)
        val page = app.thread.page
        val sections = page?.let(::sectionsOf).orEmpty()
        sections.forEach { (title, cards) ->
            SectionHeading(title)
            cards.forEach { CardRow(it, app.store.answers) { app.pages.open(CardPage(it.ref)) } }
        }
        when {
            page == null -> {
                QuietNote(app.thread.problem ?: "Reading what waits on you…")
                if (app.thread.problem != null) Pill("Try again", primary = false, onClick = app::refresh)
            }
            sections.isEmpty() -> QuietNote("Nothing’s waiting on you.")
        }
    }
}

/** Life's parts with their cards. A row that is no card (a step of a matter) waits for the matters' own pages. */
internal fun sectionsOf(page: ThreadPage) = page.opening?.parts.orEmpty()
    .map { part ->
        val title = when (part.part) {
            "now" -> "Waiting on you"
            "questions" -> "Questions"
            "done" -> "Done, or still on?"
            else -> part.says
        }
        title to part.refs.mapNotNull(page::card).filter { it.isAnswerable }
    }
    .filter { it.second.isNotEmpty() }
