package com.ericedouard.life.blocks

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.unit.dp
import com.ericedouard.life.App
import com.ericedouard.life.cards.cardPage
import com.ericedouard.life.evidence.Evidence
import com.ericedouard.life.evidence.EvidencePage
import com.ericedouard.life.pageOf
import com.ericedouard.life.sealedpage.SealedVisualView
import com.ericedouard.life.shell.LinkAction
import com.ericedouard.life.ui.LocalOpenLink
import com.ericedouard.life.ui.MarkdownWords
import com.ericedouard.life.ui.Panel

/** Provided by `MainActivity` so `blocks/` can render inline thread request lists without importing `thread/`. */
val LocalItemsBlock = staticCompositionLocalOf<@Composable (App, List<String>) -> Unit> {
    error("MainActivity provides LocalItemsBlock")
}

/** The ref of a link to a record, which has no page of its own but Life's words for it; null for any other link. */
internal fun recordOf(link: String): String? {
    if (!link.startsWith("life:", ignoreCase = true) || link.startsWith("life://", ignoreCase = true)) return null
    return LinkAction.decoded(link.substring("life:".length)).takeIf { pageOf(it) is EvidencePage }
}

/** Shared in-place link unfolding for both Markdown answers and sealed visuals (`sealed-pages.md`). */
@Composable
private fun WithInPlaceLinks(
    app: App,
    stateKey: String,
    content: @Composable (openHere: (String) -> Unit) -> Unit,
) {
    val open = LocalOpenLink.current
    var shown by rememberSaveable(stateKey) { mutableStateOf<String?>(null) }
    val openHere = remember<(String) -> Unit>(app, open, stateKey) {
        { link ->
            val record = recordOf(link)
            when {
                record == null -> open(link)
                // A card goes by many kinds of ref.
                app.thread.page?.card(record) != null -> app.pages.open(app.cardPage(record))
                else -> shown = record.takeIf { it != shown }
            }
        }
    }
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        content(openHere)
        shown?.let { record -> key(record) { Panel { Evidence(app, record) } } }
    }
}

/** Words of an answer. A record they link to opens right under them, and closes at a second tap (the iPhone's `LinkUnfold`);
 * every other link opens as anywhere, those inside the record too. */
@Composable
internal fun AnswerWords(app: App, markdown: String) = WithInPlaceLinks(app, markdown) { openHere ->
    val standaloneUrl = remember(markdown) { LinkHost.standaloneWebLink(markdown) }
    if (standaloneUrl != null) {
        LinkCard(standaloneUrl)
    } else {
        CompositionLocalProvider(LocalOpenLink provides openHere) { MarkdownWords(markdown, isAnswer = true) }
    }
}

/** Sealed visual block sharing `AnswerWords`' in-place record opening (`sealed-pages.md`, A094 & A177). */
@Composable
fun SealedVisualBlock(app: App, visual: LifeBlock.Visual) = WithInPlaceLinks(app, visual.html) { openHere ->
    SealedVisualView(
        html = visual.html,
        expectedDigest = visual.digest,
        allowedRefs = visual.refs,
        proxy = app.store.sealedProxy,
        heights = app.store.visualHeights,
        onOpenRef = { bareRef -> openHere("life:$bareRef") },
        fallback = {
            CompositionLocalProvider(LocalOpenLink provides openHere) {
                MarkdownWords(visual.fallback, isAnswer = true)
            }
        },
    )
}

/** Cards and matters Life lists, in its order, each once. */
@Composable
internal fun ItemsBlock(app: App, refs: List<String>) = LocalItemsBlock.current(app, refs)
