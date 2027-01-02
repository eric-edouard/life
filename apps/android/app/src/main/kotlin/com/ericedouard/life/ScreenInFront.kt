package com.ericedouard.life

import com.ericedouard.life.cards.CardPage
import com.ericedouard.life.matters.MatterPage
import com.ericedouard.life.messaging.ChatPage
import com.ericedouard.life.people.PersonPage
import com.ericedouard.life.shell.Tab
import com.ericedouard.life.shell.TabbedPages
import com.ericedouard.life.connector.AskedFrom
import com.ericedouard.life.thread.THREAD_TAB

/** The page on `top` as his spoken ask names it: by its ref (a card by the one that replaced it, `latestCard`, as its page
 * shows), or the thread's own rows; null with none he looks at. */
internal fun screenInFrontOf(
    top: TabbedPages.Shown,
    isInFront: Boolean,
    latestCard: (String) -> String,
    rowsInView: () -> List<String>,
): AskedFrom? {
    if (!isInFront) return null
    return when (val page = top.page) {
        null -> if (top.tab == Tab.Life) AskedFrom(tab = THREAD_TAB, visible = rowsInView().takeLast(20).ifEmpty { null }) else null
        is CardPage -> latestCard(page.ref).let { AskedFrom(open = it, visible = listOf(it)) }
        is MatterPage -> AskedFrom(open = page.id)
        is PersonPage -> AskedFrom(open = page.ref)
        is ChatPage -> (page.target.chat ?: page.target.person)?.let { AskedFrom(open = it) }
        else -> null
    }
}
