package com.ericedouard.life.blocks

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.ericedouard.life.App
import com.ericedouard.life.answers.AnswerRequest
import com.ericedouard.life.answers.RequestThreadItem
import com.ericedouard.life.answers.isDiscarded
import com.ericedouard.life.answers.isRedoing
import com.ericedouard.life.cards.CardRow
import com.ericedouard.life.cards.cardPage
import com.ericedouard.life.cards.copyCardTitle
import com.ericedouard.life.cards.hisClock
import com.ericedouard.life.cards.rowLongPressLaterEffect
import com.ericedouard.life.evidence.Evidence
import com.ericedouard.life.evidence.EvidencePage
import com.ericedouard.life.matters.MatterRow
import com.ericedouard.life.matters.Matters
import com.ericedouard.life.pageOf
import com.ericedouard.life.sealedpage.SealedVisualView
import com.ericedouard.life.shell.LinkAction
import com.ericedouard.life.thread.GroupedThreadRequestRow
import com.ericedouard.life.thread.RequestSettles
import com.ericedouard.life.thread.ThreadRequestPresentation
import com.ericedouard.life.thread.ThreadRequestVolume
import com.ericedouard.life.thread.isDrawnInline
import com.ericedouard.life.ui.LocalOpenLink
import com.ericedouard.life.ui.MarkdownWords
import com.ericedouard.life.ui.Panel
import com.ericedouard.life.ui.QuietNote
import com.ericedouard.life.voice.VoicesPage
import com.ericedouard.life.voice.VoicesRow
import com.ericedouard.life.voice.openVoiceRefs
import java.time.Instant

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

/** Cards and matters Life lists, in its order, each once: inline-safe requests render through [GroupedThreadRequestRow]
 * planned by [ThreadRequestVolume.plan], matching iOS `CardList.swift` and `ThreadScreen.kt`. */
@Composable
internal fun ItemsBlock(app: App, refs: List<String>) {
    val page = app.thread.page
    val context = LocalContext.current
    val clock = hisClock()
    val gone by app.discards.gone.collectAsStateWithLifecycle()
    val queued by app.store.answers.queued.collectAsStateWithLifecycle()
    val states by app.store.answers.states.collectAsStateWithLifecycle()
    val savingRefs by app.store.answers.savingRefs.collectAsStateWithLifecycle()
    val queuedRefs = remember(queued) { queued.mapTo(mutableSetOf()) { it.request.ref } }
    val voiceCount = openVoiceRefs(page?.cards.orEmpty(), queuedRefs).size
    // Fold individual VOICE card refs into the single "voices" row (matching iOS `CardRow.swift:25`).
    val folded = refs.map { ref ->
        val card = page?.card(ref)
        if (card?.card?.group == com.ericedouard.life.answers.RequestForOwnerGroup.VOICE) "voices" else ref
    }
    val listed = folded.distinct().filter {
        (it == "voices" && voiceCount > 0) || page?.card(it) != null || Matters.hasPage(it)
    }
    LaunchedEffect(listed, page) {
        for (ref in listed) if (ref != "voices" && page?.card(ref) == null && app.matters[ref] == null) app.matters.read(ref)
    }
    if (listed.isEmpty()) return QuietNote("What Life lists here isn’t on this phone.")

    val nowInstant = remember(listed, queuedRefs) { Instant.now() }
    val volumeByRef = remember(listed, page, queuedRefs, gone) {
        val items = mutableListOf<ThreadRequestVolume.Item>()
        var otherRows = 0
        for (ref in listed) {
            val liveRef = page?.let { RequestThreadItem.latestRef(ref, it::card) } ?: ref
            val card = page?.card(liveRef) ?: page?.card(ref)
            if (card != null) {
                val presentation = ThreadRequestPresentation.evaluate(
                    ask = card,
                    latestRef = liveRef,
                    isWithdrawn = card.closed?.withdrawn != null,
                    isQueued = card.ref in queuedRefs,
                    isDiscarded = card.isDiscarded(gone),
                )
                items += ThreadRequestVolume.Item(ask = card, presentation = presentation)
            } else {
                otherRows += 1
            }
        }
        ThreadRequestVolume.plan(items = items, otherRowsCount = otherRows, isIndependentRun = false)
            .associateBy { it.ref }
    }
    // Primary cream verb pill applies only when exactly one open request is present (excluding settled cards and matters).
    val openCount = listed.count { ref ->
        ref == "voices" || (page?.card(RequestThreadItem.latestRef(ref, page::card)) ?: page?.card(ref))?.isAnswerable == true
    }
    val isSoloOpen = openCount == 1
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        for (ref in listed) {
            if (ref == "voices") {
                VoicesRow(voiceCount, isSoloOpen = isSoloOpen) { app.pages.open(VoicesPage()) }
                continue
            }
            // An ending check goes by its matter's ref: held, it is the card.
            val liveRef = page?.let { RequestThreadItem.latestRef(ref, it::card) } ?: ref
            val card = page?.card(liveRef) ?: page?.card(ref)
            if (card != null) {
                val planned = volumeByRef[card.ref]
                val isBusy = states[card.ref]?.isRunning == true ||
                    card.ref in queuedRefs ||
                    card.ref in savingRefs ||
                    card.card?.wroteSince != null ||
                    card.card?.isRedoing == true
                val later = rowLongPressLaterEffect(card, isQueued = card.ref in queuedRefs, now = nowInstant, clock = clock)
                RequestSettles(card to planned, { (shown, plan) -> shown.isDrawnInline(plan) }) { (shown, plan) ->
                    if (plan != null && shown.isDrawnInline(plan)) {
                        GroupedThreadRequestRow(
                            app = app,
                            ask = shown,
                            presentation = plan.presentation,
                            plannedMode = plan.mode,
                            isBusy = isBusy,
                            laterEffect = later,
                            onDismiss = null,
                            isSoloOpen = isSoloOpen,
                            isSentOnRecord = card.closed?.sent != null,
                        )
                    } else {
                        CardRow(
                            shown,
                            app.store.answers,
                            shown.isDiscarded(gone),
                            laterEffect = later,
                            onLater = if (later != null) ({ app.thread.answers.tell(AnswerRequest.later(shown.ref)) }) else null,
                            onCopyTitle = { title -> copyCardTitle(context, title) { app.toasts.say("Copied") } },
                            verb = if (shown.isAnswerable) ThreadRequestPresentation.verb(shown, ThreadRequestPresentation.Row) else null,
                            isSoloOpen = isSoloOpen,
                        ) { app.pages.open(app.cardPage(ref)) }
                    }
                }
            } else {
                MatterRow(app, ref, app.matters[ref]?.name)
            }
        }
    }
}
